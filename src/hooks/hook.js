// Hook runtime: what Claude Code runs on each hook event (`centaur hook <Event>`).
//
// Four jobs, in order of how much they may interfere with the session:
//   observe   append one telemetry line (always; never blocks, never fails the session)
//   inform    hand the session what the human left for it: pinned intent, directives, and at the end of
//             a turn the prompt they queued for it (D35)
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
// With no tower running the hooks record telemetry and still remind a session of its own first
// prompt — after a resume or a compaction and every N prompts, read from the session's transcript
// line by line up to a byte cap, and found again next time where it was found (findNorthStar).
// Directives and the gate do nothing then: nobody is there to send the one or to answer the other.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { State, isSafeId, DEFAULT_CONFIG, appendOwnFile } from '../store/state.js';
import { centaurHome } from '../store/paths.js';
import { normalize } from '../core/normalize.js';
import { gateCheck, isGatedTool } from '../core/gate.js';
import { endsOnQuestion } from '../core/release.js';
import { answerKindOf, answerCard, answerOutput, inputHash } from '../core/answer.js';
import { wakeIdsIn } from '../core/wake.js';
import { northStarOf, reinjected, watchHead } from '../core/northstar.js';
import { sequenceFor, allowListed } from './signals.js';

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
/**
 * How far into a transcript the hook looks for the session's first request when no tower answers: a byte cap, inside
 * the 10 s the hook is given (parsing runs at about 9 ms a megabyte). The measured long session's first work prompt
 * sat 10.5 MB in.
 */
export const NORTH_STAR_BUDGET = 32 * 1024 * 1024;
const CHUNK_BYTES = 256 * 1024;
const AGAIN_CHUNK_BYTES = 16 * 1024;  // reading the remembered line again: most prompts are short
const MAX_LINE_BYTES = 1024 * 1024;   // a longer line (a big tool output) is skipped unparsed, by scanning to its newline
const NEWLINE = 0x0a;
const NONBLOCK = fs.constants.O_NONBLOCK ?? 0;

// The words an Interrupt input may carry (hooks.md "Interrupt", document grade); anything else is kept as null.
const INTERRUPT_SOURCES = new Set(['user', 'session', 'system']);
const INTERRUPT_REASONS = new Set(['stop', 'permission_denied', 'rewind', 'other']);
const INTERRUPT_VIAS = new Set(['terminal', 'client']);
const oneOf = (value, words) => (typeof value === 'string' && words.has(value) ? value : null);
/** The SessionStart sources that are a new process for the session (hooks.md, document grade): not a compaction. */
const NEW_PROCESS = new Set(['startup', 'resume', 'clear']);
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

/**
 * The answer that ends the turn at this event (hooks.md, document grade; D85). A tool call is denied as well, since
 * `continue: false` does not stop the call itself; a permission check denies with `interrupt` (it reads no `continue`);
 * a tool batch's end and a Stop end the turn (at a Stop, `continue: false` comes before any hook's block). In a
 * subagent the same answer stops that subagent only.
 * @param {'PreToolUse'|'PermissionRequest'|'PostToolBatch'|'Stop'} event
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

/** The name a transcript's place is remembered under: a hash of its path, not the path. */
const fileKey = (file) => crypto.createHash('sha1').update(String(file)).digest('hex').slice(0, 16);

/** A regular file opened to read, or null: anything else at that name is not waited on (a FIFO would hang the hook). */
function openRegular(file) {
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | NONBLOCK); } catch { return null; }
  try { if (fs.fstatSync(fd).isFile()) return fd; } catch { /* not readable as a file */ }
  fs.closeSync(fd);
  return null;
}

/**
 * Hands the lines of `fd` from byte `start` to `each(line, offset)` — the line's bytes without its newline and where
 * it starts — until `each` returns true or `budget` bytes have been read. A line longer than MAX_LINE_BYTES is never
 * handed out or held: the read scans on to its newline. A last line with no newline is handed out only at the end of
 * the file (a line still being written does not parse); one cut off by the budget is not.
 * @returns {number} the bytes read
 */
function eachLine(fd, start, budget, each, chunkBytes = CHUNK_BYTES) {
  const buf = Buffer.allocUnsafe(chunkBytes);
  let pos = start;
  let read = 0;
  let parts = [];                  // the current line's pieces from earlier chunks (copied: the buffer is reused)
  let held = 0;
  let skipping = false;            // the current line is too long to parse
  let lineStart = start;
  while (read < budget) {
    const n = fs.readSync(fd, buf, 0, Math.min(chunkBytes, budget - read), pos);
    if (n <= 0) {
      if (!skipping && held > 0) each(Buffer.concat(parts), lineStart);
      return read;
    }
    const chunk = buf.subarray(0, n);
    let from = 0;
    while (from < n) {
      const nl = chunk.indexOf(NEWLINE, from);
      const end = nl === -1 ? n : nl;
      if (!skipping && held + (end - from) > MAX_LINE_BYTES) { skipping = true; parts = []; held = 0; }
      if (nl === -1) {
        if (!skipping) { parts.push(Buffer.from(chunk.subarray(from, end))); held += end - from; }
        break;
      }
      if (!skipping) {
        const piece = chunk.subarray(from, end);
        if (each(held ? Buffer.concat([...parts, piece]) : piece, lineStart)) return read + n;
      }
      parts = []; held = 0; skipping = false;
      lineStart = pos + nl + 1;
      from = nl + 1;
    }
    read += n;
    pos += n;
  }
  return read;
}

/** The re-injected words of a transcript line when it is a prompt of the human's that states the work, else null. */
function starIn(line) {
  let rec;
  try { rec = normalize(JSON.parse(line.toString('utf8')), 0); } catch { return { rec: null, text: null }; }
  if (rec.kind !== 'prompt' || !rec.human || rec.command) return { rec, text: null };
  const star = northStarOf([{ text: rec.text, queued: rec.queued }]);
  return { rec, text: star ? reinjected(star.text) : null };
}

/**
 * The session's own north star when no tower answers (D18), read straight from the transcript: the first thing the
 * human asked of it that says what the work is (northStarOf: not a slash command, not a word to carry on), the rule
 * the index applies to the whole transcript. Read line by line up to `budget` bytes. `at`, the place it was found last
 * time (State.northStarAt), is read first, and taken only if that line still states the work.
 * `afterCompaction`: the file starts mid-chain and a compaction came before any prompt of the human's, so its first
 * request is not the session's (watchHead, the session model's headLost; GROUND-TRUTH §2).
 * @param {string} transcriptPath
 * @param {{budget?:number, at?:{file:string, offset:number, afterCompaction:boolean}|null}} [o]
 * @returns {{text:string|null, afterCompaction:boolean, offset:number|null, file:string|null, bytesRead:number}}
 */
export function findNorthStar(transcriptPath, { budget = NORTH_STAR_BUDGET, at = null } = {}) {
  const none = { text: null, afterCompaction: false, offset: null, file: null, bytesRead: 0 };
  if (typeof transcriptPath !== 'string' || !transcriptPath) return none;
  const fd = openRegular(transcriptPath);
  if (fd === null) return none;
  const file = fileKey(transcriptPath);
  let bytesRead = 0;
  try {
    if (at && at.file === file && Number.isSafeInteger(at.offset) && at.offset >= 0) {
      let starts = at.offset === 0;
      if (!starts) {
        const before = Buffer.alloc(1);
        bytesRead += fs.readSync(fd, before, 0, 1, at.offset - 1);
        starts = before[0] === NEWLINE;
      }
      let text = null;
      if (starts) bytesRead += eachLine(fd, at.offset, MAX_LINE_BYTES + 1, (line) => { ({ text } = starIn(line)); return true; }, AGAIN_CHUNK_BYTES);
      if (text) return { text, afterCompaction: at.afterCompaction === true, offset: at.offset, file, bytesRead };
    }
    const head = watchHead();
    let found = null;
    bytesRead += eachLine(fd, 0, budget, (line, offset) => {
      const { rec, text } = starIn(line);
      head.see(rec);
      if (text) found = { text, offset };
      return found !== null;
    });
    return found ? { ...found, afterCompaction: head.lost, file, bytesRead } : { ...none, bytesRead };
  } catch { return { ...none, bytesRead }; } finally { fs.closeSync(fd); }
}

/** The words of the session's own north star in its transcript, or null (findNorthStar). */
export function firstHumanPrompt(transcriptPath) {
  return findNorthStar(transcriptPath).text;
}

/**
 * The north star from the transcript, found where it was found last time if it is still there, and that place kept in
 * the session's meta file for next time: its offset, never its words.
 */
function transcriptStar(state, sessionId, transcriptPath) {
  let at = null;
  try { at = state.northStarAt(sessionId); } catch { /* nothing remembered */ }
  const found = findNorthStar(transcriptPath, { at });
  if (!found.text) return null;
  if (at?.file !== found.file || at?.offset !== found.offset || at?.afterCompaction !== found.afterCompaction) {
    try { state.setMeta(sessionId, { northStarAt: { file: found.file, offset: found.offset, afterCompaction: found.afterCompaction } }); } catch { /* found again next time */ }
  }
  return { text: found.text, source: 'first-prompt', afterCompaction: found.afterCompaction };
}

/**
 * What the tower handed out, as the hook will say it: the human's pin only when the tower says the star is one
 * (`source: 'human'`); anything else is the session's own first request, cut as the hook cuts its own.
 */
function towerStar(star) {
  if (!star || typeof star !== 'object' || typeof star.text !== 'string' || !star.text.trim()) return null;
  if (star.source === 'human') return { text: star.text, source: 'human', afterCompaction: false };
  return { text: reinjected(star.text), source: 'first-prompt', afterCompaction: star.afterCompaction === true };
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
 * @param {{port?:unknown, host?:unknown}} tower its record in the state directory
 * @param {string} method @param {string} route @param {object|null} [body] @param {number} [timeoutMs]
 * @returns {Promise<any>} the answer's JSON; throws on no address, no answer or a status that is not 2xx (`err.status`)
 */
export async function call(tower, method, route, body, timeoutMs = HTTP_TIMEOUT_MS) {
  const origin = towerOrigin(tower);
  if (!origin) throw new Error('its record names no usable port');
  const v = pluginVersion();
  const res = await fetch(`${origin}${route}`, {
    method, headers: { 'x-centaur-hook': '1', ...(v ? { 'x-centaur-hook-version': v } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw Object.assign(new Error(`tower answered ${res.status}`), { status: res.status });
  return res.json();
}

/** What the tower means when it turns an approval request down. It was reached; it said no. */
const REFUSALS = {
  404: 'the tower does not know this session',
  413: 'the command is too long to review in the tower',
  429: 'too many requests are already waiting in the tower',
};

const context = (event, text) => ({ hookSpecificOutput: { hookEventName: event, additionalContext: text } });
const permission = (decision, reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } });

// Where the words came from, and no more than that: the human's pin only when the tower says so. A transcript that
// starts after a compaction holds a first request that is not the session's.
function northStarText(star) {
  const origin = star.source === 'human' ? 'pinned in Centaur Tower'
    : star.afterCompaction ? 'the first request in this session\'s transcript, whose start was lost to compaction, so the work may have begun earlier'
      : 'the first request of this session';
  return `[Centaur Tower] Reminder of what this session is for (${origin}):\n\n${star.text}\n\nCheck that the current work still serves it. If the work has drifted, say so plainly before continuing.`;
}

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
 * error: no answer is no stop (P8, rule 4).
 * @param {{timeoutMs?:number}} [o]
 * @returns {Promise<{directives:object[], northStar:object|null, control:{stop:object|null}}>}
 */
async function fromTower(state, sessionId, via, want, extra = {}, { timeoutMs = HTTP_TIMEOUT_MS } = {}) {
  const none = { directives: [], northStar: null, control: { stop: null } };
  const tower = state.towerAlive();
  if (!tower) return none;
  try {
    const got = await call(tower, 'POST', '/hook/context', { sessionId, via, want, ...extra }, timeoutMs);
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
async function waitDecision(tower, id, timeoutSec) {
  const deadline = Date.now() + timeoutSec * 1000;
  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) return null;
    const wait = Math.min(POLL_MS, left);
    const polled = Date.now();
    const a = await call(tower, 'GET', `/hook/approval/${id}?wait=${wait}`, null, wait + HTTP_TIMEOUT_MS);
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
 */
async function gate(input, state, sessionId, stopCheck = async () => null, stopped = () => null) {
  let cfg = DEFAULT_CONFIG.gate;
  let verdict = null;
  let failure = null;
  try {
    cfg = state.config().gate;
    if (!cfg.enabled) return stopCheck();
    verdict = gateCheck(input.tool_name, input.tool_input, cfg);
  } catch (err) {
    // The policy could not be evaluated. The built-in rules still say whether this call deserved a
    // look; if they cannot say either, that is a reason to ask, not to pass.
    failure = err;
    try { verdict = gateCheck(input.tool_name, input.tool_input, {}); } catch { verdict = { id: 'unreadable', why: 'the call could not be read', segment: '' }; }
  }
  if (!verdict) return stopCheck();
  const tower = state.towerAlive();
  if (!tower) return null;                                  // nobody is supervising: stay out of the way
  const label = `${verdict.id}${verdict.why ? ` — ${verdict.why}` : ''}`;
  const ask = (why) => permission('ask', `Centaur Tower gate (${label}): ${why}`);
  if (failure) return ask(`the gate failed while checking this call (${failure?.message ?? failure}), so confirm here.`);
  const toTerminal = (why) => (cfg.whenUnwatched === 'pass' && why === 'unwatched' ? null : ask(why === 'unwatched' ? 'nobody is watching the tower, so confirm here.' : why));
  let id = null;
  try {
    const shell = input.tool_name === 'Bash' || input.tool_name === 'PowerShell';
    const command = shell ? String(input.tool_input?.command ?? '') : JSON.stringify(input.tool_input ?? {});
    // The human must be able to read all of what they approve. What the tower cannot show whole, it is not asked to show.
    if (command.length > MAX_COMMAND_CHARS) return ask(`the command is too long to review in the tower (${command.length} characters), so confirm here.`);
    const timeoutSec = Math.min(MAX_GATE_SEC, Math.max(1, Number(cfg.timeoutSec) || 120));
    const segment = String(verdict.segment ?? '').slice(0, MAX_SEGMENT_CHARS);
    let req;
    // `grants`: what an allow will do here, decided now from the policy this call read (below). The request carries it so
    // that every surface words Allow as this hook will act on it; nothing the tower answers changes it (D6, D7).
    try {
      // `inputHash`: the tool input's hash (src/core/answer.js), by which a permission check of the same call that follows an
      // allow here says it is asked again (audit H4). Words only: it decides nothing.
      req = await call(tower, 'POST', '/hook/approval', { sessionId, tool: input.tool_name, command, segment, rule: verdict.id, why: verdict.why, cwd: input.cwd ?? null, agentId: input.agent_id ?? null, timeoutSec, grants: cfg.approveGrants === true, inputHash: inputHash(input.tool_input) });
    } catch (err) {
      if (REFUSALS[err?.status]) return ask(`${REFUSALS[err.status]}, so confirm here.`);
      throw err;
    }
    // A stop is live: the tower filed nothing, and this call ends the turn (D85).
    if (req?.stop === true) return stopped('PreToolUse');
    if (!req.watching || !req.id) return toTerminal('unwatched');
    id = req.id;
    const a = await waitDecision(tower, id, timeoutSec);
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
    if (id) await call(tower, 'POST', `/hook/approval/${id}/withdraw`, { reason: 'error' }).catch(() => {});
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
    const home = os.homedir();
    const toolUseId = kind === 'permission' ? null : (typeof input.tool_use_id === 'string' && input.tool_use_id ? input.tool_use_id : null);
    const card = answerCard(kind, input.tool_name, input.tool_input, { cwd: input.cwd, home });
    if (!card.ok || (kind !== 'permission' && !toolUseId)) { note('unshowable'); return stopCheck(); }
    const timeoutSec = Math.min(MAX_GATE_SEC, Math.max(1, Math.trunc(Number(cfg.timeoutSec)) || 120));
    let req;
    try {
      req = await call(tower, 'POST', '/hook/answer', {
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
    const decision = await waitDecision(tower, id, timeoutSec);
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
  // the items' time when directives or a turn-end item are asked too), with whether to stop, and how long the asking
  // took (`ms`, 0 with no tower) — never thrown, never long.
  const agent = agentId ? { agentId } : {};
  const stopped = (via) => {
    try { state.appendEvent(sessionId, { event: 'Stopped', via, ...(agentId ? { agent_id: agentId } : {}) }); } catch { /* observed nothing */ }
    return stopOutput(event === 'PreToolUse' || event === 'PermissionRequest' || event === 'PostToolBatch' ? event : 'Stop');
  };
  const askStop = async (want = { control: true }, extra = {}) => {
    const started = Date.now();
    const asked = !!state.towerAlive();
    const got = await fromTower(state, sessionId, event, want, { ...agent, ...extra }, { timeoutMs: want.directives === true || want.turnEnd === true ? HTTP_TIMEOUT_MS : CONTROL_TIMEOUT_MS });
    return { ...got, asked, ms: asked ? Math.max(0, Math.round(Date.now() - started)) : null };
  };
  const stopCheck = async () => ((await askStop()).control.stop ? stopped(event) : null);
  // A turn's end the session reached, reported to a running tower so that a stop it holds ends with it (D85). The answer is not read.
  const report = async (ended, want = {}, more = {}) => { if (main && state.towerAlive()) await fromTower(state, sessionId, event, want, { ended, ...more }, { timeoutMs: CONTROL_TIMEOUT_MS }); };

  switch (event) {
    case 'SessionStart': {
      // `v`: which version of the hooks started this session, for doctor and the tower to compare with their own.
      record({ source: input.source ?? null, model: input.model ?? null, v: pluginVersion() });
      // A new process for the session — started, resumed or cleared, never a compaction mid-turn — tells a running tower,
      // so that a stop it holds ends with the turn it was asked for instead of cutting this one (D85).
      const ended = main && NEW_PROCESS.has(input.source) ? { by: 'start', source: input.source } : null;
      const cfg = state.config().northStar;
      const due = (input.source === 'compact' && cfg.onCompact) || (input.source === 'resume' && cfg.onResume);
      if (!main || !due) { if (ended) await report(ended); return null; }
      const { northStar } = await fromTower(state, sessionId, event, { northStar: true }, ended ? { ended } : {});
      const star = towerStar(northStar) ?? transcriptStar(state, sessionId, input.transcript_path);
      if (!star) return null;
      // PreCompact asked for a re-anchor at the next prompt. This is that re-anchor: do not say it twice.
      try { if (state.meta(sessionId).reanchor) state.setMeta(sessionId, { reanchor: false }); } catch { /* the reminder matters more than the flag */ }
      return context(event, northStarText(star));
    }
    case 'UserPromptSubmit': {
      record({ chars: String(input.prompt ?? '').length });
      if (!main) return null;
      const cfg = state.config();
      const meta = state.meta(sessionId);
      const prompts = (meta.prompts ?? 0) + 1;
      const every = Number(cfg.northStar.everyPrompts) || 0;
      const due = meta.reanchor === true || (prompts > 1 && every > 0 && prompts % every === 0);
      state.setMeta(sessionId, { prompts, reanchor: false });
      const waiting = state.inbox(sessionId).pending > 0;
      // Whether this prompt is the woken turn's: the items its wake text names — ids the tower made, never the words (FA-N1).
      const ids = wakeIdsIn(input.prompt);
      const told = ids.length ? { wakeIds: ids } : {};
      // A new prompt ends a stop a hook took: the stop was that turn's (D85). Reported to a running tower however empty the
      // inbox: the stop is none of the inbox's business. A prompt is never stopped here (that would refuse the prompt).
      if (!due && !waiting) { await report({ by: 'prompt' }, { control: true }, told); return null; }
      const got = await fromTower(state, sessionId, event, { directives: waiting, northStar: due, control: true }, { ended: { by: 'prompt' }, ...told });
      const parts = [];
      if (due) {
        const star = towerStar(got.northStar) ?? transcriptStar(state, sessionId, input.transcript_path);
        if (star) parts.push(northStarText(star));
      }
      if (got.directives.length) parts.push(directiveText(got.directives));
      return parts.length ? context(event, parts.join('\n\n')) : null;
    }
    case 'PreToolUse': {
      // The matcher also hands over the question and plan tools: recorded (with the permission mode, a word), never the
      // gate's (D88). Then whether to stop, first (C3): a question or a plan is answered from the tower when the human turned
      // that on — its request is the stop check — or else the stop check alone; a call the gate sees, gate() checks — with
      // the approval request when it files one; any other call, here.
      record({ tool_name: input.tool_name, tool_use_id: input.tool_use_id ?? null, input_hash: hash(input.tool_input), mode: modeWord(input.permission_mode) });
      const kind = answerKindOf(input.tool_name);
      if (kind) return answer(input, state, sessionId, kind, { event, stopCheck, stopped, agentId });
      if (isGatedTool(input.tool_name)) return gate(input, state, sessionId, stopCheck, stopped);
      return stopCheck();
    }
    case 'PermissionRequest':
      record({ tool_name: input.tool_name, input_hash: hash(input.tool_input) });
      // A stop denies the check with `interrupt` (C3). The question and plan tools went, or did not go, to the tower at
      // PreToolUse: never twice. Any other check is answered from the tower when the human turned that on; otherwise Claude
      // Code's own prompt stands.
      if (answerKindOf(input.tool_name)) return stopCheck();
      return answer(input, state, sessionId, 'permission', { event, stopCheck, stopped, agentId });
    case 'PostToolBatch': {
      // Main and subagents alike ask whether to stop (a subagent's stop ends that subagent); the main session also takes
      // its mid-turn directives in the same request, whatever the stop says — the tower hands none over a live stop.
      const ids = (Array.isArray(input.tool_calls) ? input.tool_calls : []).map((c) => c?.tool_use_id).filter(Boolean);
      let got = null;
      try {
        const directives = main && state.config().directives.midTurn && state.inbox(sessionId).pending > 0;
        got = await askStop({ control: true, directives });
      } finally {
        // How long the stop check took (`ctl`, whole ms; none with no tower) and whether it stopped the turn: measured
        // here, never asserted (live-claude reports it).
        record({ tool_use_ids: ids, ...(got?.asked ? { ctl: got.ms } : {}), ...(got?.control.stop ? { stopped: true } : {}) });
      }
      if (got.control.stop) return stopped(event);
      return got.directives.length ? context(event, directiveText(got.directives)) : null;
    }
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
      const question = typeof input.last_assistant_message === 'string' ? endsOnQuestion(input.last_assistant_message) : null;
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
    case 'PreCompact':
      record({ trigger: input.trigger ?? null });
      // The next prompt re-anchors in case no SessionStart(compact) follows — unless the human switched compaction reminders off.
      if (main && state.config().northStar.onCompact) state.setMeta(sessionId, { reanchor: true });
      return null;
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
    try {
      const home = centaurHome();
      fs.mkdirSync(home, { recursive: true, mode: 0o700 });
      // A regular file only: anything planted at that name is refused, never waited on.
      appendOwnFile(path.join(home, 'hook-errors.log'), `${new Date().toISOString()} ${eventName ?? '?'} ${err.stack ?? err.message}\n`);
    } catch { /* nowhere to report to */ }
  }
  // The tab ring goes with whatever was answered, into the same object: Claude Code reads one JSON value.
  if (input && typeof input.session_id === 'string' && typeof input.hook_event_name === 'string') {
    let policy = DEFAULT_CONFIG;
    try { policy = state.config(); } catch { /* the default policy */ }
    output = withSignals(output, input, input.hook_event_name, process.env, policy);
  }
  if (output) process.stdout.write(JSON.stringify(output));
}
