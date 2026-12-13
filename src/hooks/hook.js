// Hook runtime: what Claude Code runs on each hook event (`centaur hook <Event>`).
//
// Three jobs, in order of how much they may interfere with the session:
//   observe   append one telemetry line (always; never blocks, never fails the session)
//   inform    hand the session what the human left for it: pinned intent, directives, and at the end of
//             a turn the prompt they queued for it (D35)
//   brake     ask the human before a hard-to-undo command runs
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
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { State, isSafeId, DEFAULT_CONFIG, appendOwnFile } from '../store/state.js';
import { centaurHome } from '../store/paths.js';
import { normalize } from '../core/normalize.js';
import { gateCheck, isGatedTool } from '../core/gate.js';
import { endsOnQuestion } from '../core/release.js';
import { northStarOf, reinjected, watchHead } from '../core/northstar.js';
import { sequenceFor, allowListed } from './signals.js';

const POLL_MS = 25_000;
const POLL_GAP_MS = 500;            // the least time between two polls, when the tower answers one at once
const HTTP_TIMEOUT_MS = 4000;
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

/** Fetches whatever the human left for this session. Returns nothing when the tower is not running. */
async function fromTower(state, sessionId, via, want, extra = {}) {
  const tower = state.towerAlive();
  if (!tower) return { directives: [], northStar: null };
  try {
    const got = await call(tower, 'POST', '/hook/context', { sessionId, via, want, ...extra });
    return { ...got, directives: Array.isArray(got?.directives) ? got.directives.filter((d) => d && typeof d.id === 'string' && typeof d.text === 'string') : [] };
  } catch { return { directives: [], northStar: null }; }
}

async function gate(input, state, sessionId) {
  let cfg = DEFAULT_CONFIG.gate;
  let verdict = null;
  let failure = null;
  try {
    cfg = state.config().gate;
    if (!cfg.enabled) return null;
    verdict = gateCheck(input.tool_name, input.tool_input, cfg);
  } catch (err) {
    // The policy could not be evaluated. The built-in rules still say whether this call deserved a
    // look; if they cannot say either, that is a reason to ask, not to pass.
    failure = err;
    try { verdict = gateCheck(input.tool_name, input.tool_input, {}); } catch { verdict = { id: 'unreadable', why: 'the call could not be read', segment: '' }; }
  }
  if (!verdict) return null;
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
      req = await call(tower, 'POST', '/hook/approval', { sessionId, tool: input.tool_name, command, segment, rule: verdict.id, why: verdict.why, cwd: input.cwd ?? null, agentId: input.agent_id ?? null, timeoutSec, grants: cfg.approveGrants === true });
    } catch (err) {
      if (REFUSALS[err?.status]) return ask(`${REFUSALS[err.status]}, so confirm here.`);
      throw err;
    }
    if (!req.watching || !req.id) return toTerminal('unwatched');
    id = req.id;
    const deadline = Date.now() + timeoutSec * 1000;
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      const wait = Math.min(POLL_MS, left);
      const polled = Date.now();
      const a = await call(tower, 'GET', `/hook/approval/${id}?wait=${wait}`, null, wait + HTTP_TIMEOUT_MS);
      // The channel shows that the decision was made in the tower; it cannot show who made it.
      if (a.decision === 'deny') return permission('deny', `Denied in Centaur Tower (${label}).${a.note ? ` Reason: ${a.note}` : ''}`);
      // Approval lifts this brake only. Claude Code's own permission rules still apply unless the user opted into grants
      // — as this call read the policy when it filed the request, which is what the request told the human (`grants`).
      if (a.decision === 'allow') return cfg.approveGrants ? permission('allow', `Approved in Centaur Tower (${label}).`) : null;
      if (a.decision) return toTerminal(`the tower closed the request (${a.decision}), so confirm here.`);
      // A tower with too many waiters answers at once instead of holding the request. Asking again
      // straight away would make this wait a busy loop against it.
      const gap = Math.min(POLL_GAP_MS - (Date.now() - polled), deadline - Date.now());
      if (gap > 0) await new Promise((resolve) => { setTimeout(resolve, gap); });
    }
    await call(tower, 'POST', `/hook/approval/${id}/withdraw`, { reason: 'timeout' }).catch(() => {});
    return toTerminal(`no decision in the tower within ${timeoutSec}s, so confirm here.`);
  } catch (err) {
    if (id) await call(tower, 'POST', `/hook/approval/${id}/withdraw`, { reason: 'error' }).catch(() => {});
    // Fail to a question, never to a silent pass — and say which of the two happened: no answer, or an answer that was an error.
    const why = err?.status === 404 && id ? 'the tower no longer has this request' : err?.status ? `the tower answered with an error (${err.status})` : `the tower could not be reached (${err?.message ?? err})`;
    return toTerminal(`${why}, so confirm here.`);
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

  switch (event) {
    case 'SessionStart': {
      // `v`: which version of the hooks started this session, for doctor and the tower to compare with their own.
      record({ source: input.source ?? null, model: input.model ?? null, v: pluginVersion() });
      const cfg = state.config().northStar;
      const due = (input.source === 'compact' && cfg.onCompact) || (input.source === 'resume' && cfg.onResume);
      if (!main || !due) return null;
      const { northStar } = await fromTower(state, sessionId, event, { northStar: true });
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
      if (!due && !waiting) return null;
      const got = await fromTower(state, sessionId, event, { directives: waiting, northStar: due });
      const parts = [];
      if (due) {
        const star = towerStar(got.northStar) ?? transcriptStar(state, sessionId, input.transcript_path);
        if (star) parts.push(northStarText(star));
      }
      if (got.directives.length) parts.push(directiveText(got.directives));
      return parts.length ? context(event, parts.join('\n\n')) : null;
    }
    case 'PreToolUse':
      // The matcher also hands over the question and plan tools: recorded, never the gate's (D88).
      record({ tool_name: input.tool_name, tool_use_id: input.tool_use_id ?? null, input_hash: hash(input.tool_input) });
      return isGatedTool(input.tool_name) ? gate(input, state, sessionId) : null;
    case 'PermissionRequest':
      record({ tool_name: input.tool_name, input_hash: hash(input.tool_input) });
      return null;
    case 'PostToolBatch': {
      record({ tool_use_ids: (Array.isArray(input.tool_calls) ? input.tool_calls : []).map((c) => c?.tool_use_id).filter(Boolean) });
      if (!main || !state.config().directives.midTurn || state.inbox(sessionId).pending === 0) return null;
      const { directives } = await fromTower(state, sessionId, event, { directives: true });
      return directives.length ? context(event, directiveText(directives)) : null;
    }
    case 'Notification':
      record({ notification_type: input.notification_type ?? null });
      return null;
    case 'Stop': {
      const active = input.stop_hook_active === true;
      record({ again: active });
      if (!main || !state.config().directives.onStop) return null;
      // At the end of a human's turn: the now items, or else one prompt they queued for the turn's end. In a
      // turn a Stop block of ours (or anyone's) continued, only such a prompt, and the tower counts the chain
      // and holds it when the turn ended on a question, a denial or a withdrawal (src/core/release.js).
      const { pending, turnEnd } = state.inbox(sessionId);
      if (active ? turnEnd === 0 : pending + turnEnd === 0) return null;
      // Under a continuation the tower is not asked for now items at all: a tower that knows no turn-end
      // items would hand them out, and they would wait as "on their way" for nothing.
      // Whether the turn ended on a question is all that leaves this process of the message (rule 7). An input without
      // the message says nothing either way (null): the tower holds the prompt as `unknown_end`, never as a question.
      const question = typeof input.last_assistant_message === 'string' ? endsOnQuestion(input.last_assistant_message) : null;
      const { directives } = await fromTower(state, sessionId, event, { directives: !active, turnEnd: true }, { stopActive: active, endsOnQuestion: question });
      // A tower of another version may hand out more: under a continuation only one turn-end item goes.
      const given = active ? directives.filter((d) => d.when === 'turnEnd').slice(0, 1) : directives;
      return given.length ? { decision: 'block', reason: stopText(given) } : null;
    }
    case 'Interrupt':
      // The turn was interrupted (Esc, a denial, a rewind). Its output is discarded, so the hook only notes how, in the
      // listed words and no others (rule 7, D86).
      record({ source: oneOf(input.source, INTERRUPT_SOURCES), reason: oneOf(input.reason, INTERRUPT_REASONS), via: oneOf(input.via, INTERRUPT_VIAS) });
      return null;
    case 'StopFailure':
      // The turn ended on an API error. Its output is discarded (only the tab ring is written), so all this hook
      // does is note the error's type: one plain word, never error_details or the rendered message.
      record({ error: typeof input.error === 'string' && /^[a-z_]{1,40}$/.test(input.error) ? input.error : null });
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
