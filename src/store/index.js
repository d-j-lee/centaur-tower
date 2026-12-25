// The live index: discovers Claude Code sessions on disk, tails them incrementally and answers
// "what is every session doing, and which one needs me?" from memory.
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Tail } from './tail.js';
import { Desk } from './desk.js';
import { RunFiles } from './jobs.js';
import { readIntake } from './intake.js';
import { envOf, outputBytes, outputOf } from './workspace.js';
import { intakeApplies } from '../core/intake.js';
import { changesProject, createSession, cwdAt, ingestLine, sessionTitle, tally } from '../core/session.js';
import { buildStory } from '../core/story.js';
import { TIMING, asRead, backgroundOpen, inferStatus, promptAnswered, tailOpenOf } from '../core/status.js';
import { attentionFor, attentionScore } from '../core/attention.js';
import { addStood, coversTree, evidenceFor, fileKeyOf, inTree, otherCheckout, spelledPath, stoodOver, wholePath } from '../core/evidence.js';
import { agentAtWork, agentCounts, jobCounts, jobsOf } from '../core/jobs.js';
import { northStarOf } from '../core/northstar.js';
import { actsOf, afterDirectives, awaited, callOutcome, findCalls } from '../core/outcome.js';
import { cardNorthStar } from '../core/cardnorth.js';
import { contextInfo } from '../core/metrics.js';
import { changedFilesOf, changedRowsOf, distinctFilesOf, fleetSince, sinceBaseline, sinceOf, stopOutcome } from '../core/flow.js';
import { accountBand, accountBands } from '../core/fleet.js';
import { accountKeyOf, folderNames } from '../core/partition.js';
import { MASK, keptId, redact, sealed } from '../core/redact.js';
import { MOUNTED_DRIVE, NAME_KEEP, asText, baseName, clip, headline, isScratchPath, isWithin, relPath, resolveDots } from '../core/text.js';
import { normalize } from '../core/normalize.js';
import { EDIT_TOOLS, filePathOf } from '../core/tools.js';
import { canonicalPath, inClaudeDir, insideDir, isNetworkPath, maskKindOf, maskValues, mayAskDisk, policyWhy, rootKind } from '../core/pathpolicy.js';
import { resting, wakeState } from '../core/wake.js';
import { planOf } from '../core/pilot/plan.js';

const STATE_ORDER = { needs_you: 0, working: 1, your_turn: 2, idle: 3 };
const HOT_MS = 15 * 60_000;
const AGENT_LIVE_MS = 120_000;
const BOOT_SLACK_MS = 60_000;            // clocks are set after boot: "started before the machine did" needs a margin
const RETRY_MS = 30_000;                 // a refresh that failed is tried again this often, whether or not anything moved
const SEARCH_PER_SESSION = 10;
const RAW_CLIP = 4000;
const RAW_MAX_LINES = 400;
const RAW_MAX_DEPTH = 200;
const ERROR_KEEP = 300;
const DECIDED_KEPT = 10;                 // a session's finished approval requests in its detail
const APPROVAL_HEAD = 200;               // …each with the first characters of its command
const APPROVAL_WORDS = 500;              // …the rule's why and the note, as long as the desk keeps them
const PROMPTS_OBSERVED = 64;             // human prompts handed to the desk per refresh, at most (the newest)
const EDITS_KEPT = 50;                   // what this session did to one file: the newest calls re-read (fileEdits)
const EDIT_BYTES = 20 * 1024;            // …of each call's text, after it is masked
const EDIT_LINE_MAX = 2 * 1024 * 1024;   // …a transcript line longer than this is not read
const EDIT_PARTS = 100;                  // …the edits of one MultiEdit
const LINK_LOOKUPS = 64;                 // …paths of the same name looked up on disk, for a link on the way
const FLEET_SINCE_MS = 24 * 60 * 60_000; // the fleet's jobs: ended work this recent unless asked otherwise (fleetJobs)
const FLEET_SESSIONS = 200;              // …sessions listed
const FLEET_EACH = 50;                   // …ended runs, shells and monitors listed per session, the newest (running and unknown: all)
const OUTPUTS_SIZED = 16;                // open background shells whose output's size the detail asks the disk for, the newest
const REGISTRY_CWD_MAX = 4096;           // a registry entry's cwd longer than this is not taken as a folder
let TEMP = null;
/** The tower's temp directory as given and as the disk spells it (macOS's /var is /private/var), asked once. */
const tempDirs = () => (TEMP ??= (async () => {
  const given = os.tmpdir();
  let real = given;
  try { real = await fs.promises.realpath(given); } catch { /* as given, then */ }
  return [...new Set([given, real])];
})());
/** A cwd inside a worktree: `<repository>/.claude/worktrees/<name>` (either separator). */
const WORKTREE_CWD = /^(.*?)[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)/;

export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
/** Start time of a process as the kernel reports it (Linux only) — tells a reused pid from the original process. */
export function procStartOf(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
  } catch { return null; }
}
/** This process's pid namespace (Linux only). Registry entries from another namespace cannot be checked from here. */
export function pidNamespace() {
  try { return fs.readlinkSync('/proc/self/ns/pid'); } catch { return null; }
}

const mtimeOf = (file) => { try { return fs.statSync(file).mtimeMs; } catch { return -Infinity; } };
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const listDir = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

// Everything read from disk here was written by another program. These keep one odd file from
// reaching a view as an odd value: a field is the type the views expect, or it is absent.
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const obj = (v) => (isObj(v) ? v : {});
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const short = (v) => clip(asText(v), 300);
const messageOf = (err) => clip(asText(err?.message) || 'unknown error', ERROR_KEEP);

/**
 * agent-<id>.meta.json, reduced to the fields that are used. toolUseId is clipped as the session
 * model clips a tool id, so the two still match. worktree: the checkout of its own a subagent was
 * given (measured on workflow subagents: `worktreePath`, next to `spawnedWithWorktree: true`).
 * show: what an export does to the fields only shown (type, description, model) before they are cut (see Index#shown).
 */
function readMeta(m, show, keep) {
  return isObj(m) ? { agentType: show(m.agentType) || null, description: show(m.description), toolUseId: keep(m.toolUseId, NAME_KEEP) || null, model: show(m.model) || null, worktree: typeof m.worktreePath === 'string' ? keep(m.worktreePath, 300) || null : null, phase: show(m.workflowPhase) || null } : null;
}

/** The last tool a transcript called, and when: what a quiet agent was doing when it went quiet. */
function lastToolOf(s) {
  const ev = s.events.findLast((x) => x.k === 'U');
  return ev ? { name: ev.name, since: ev.t } : null;
}

/**
 * What an agent row adds for a monitor: its workflow phase (meta), how long it has been quiet while it is not
 * done, the last tool it called with when, and how many of its calls did not run (`denied`: no key where none).
 */
function liveFields(sub, meta, status, now) {
  const quiet = sub && (status === 'running' || status === 'quiet') && typeof sub.lastTs === 'number' ? Math.max(0, now - sub.lastTs) : null;
  const fields = { phase: meta?.phase ?? null, quietMs: quiet, lastTool: sub ? lastToolOf(sub) : null };
  if (sub?.counts.denied) fields.denied = sub.counts.denied;
  return fields;
}

/**
 * What the views say about one approval request that is finished: which rule stopped what and why, what was decided, by
 * whom and when, what its allow did as the hook filed it (`grants`, null when not known), the note that went with it (the human's words on a deny, the tower's or the hook's reason on a hand-back),
 * and the start of the command as it is shown (masked, then cut). Not the working directory or the rest of the command.
 * One a subagent's call asked says which (`agentId`, as the index keeps it): the line of that call is in its own record.
 * An export (`centaur snapshot`) drops the human's note as well: only a hand-back's reason leaves this machine.
 */
function decidedHead(a, show, applied = null) {
  const command = asText(show(a.command));
  const kind = a.kind === 'question' || a.kind === 'plan' || a.kind === 'permission' ? a.kind : null;
  return {
    id: a.id ?? null, sessionId: a.sessionId ?? null, tool: a.tool ?? null, rule: a.rule ?? null, ...(a.agentId ? { agentId: a.agentId } : {}),
    // An answer request (D91): its kind and the tool call it answered, and whether the hook's own line says it applied this
    // tower's decision (`applied`, D46: the index judges, every screen says it). None of it for the gate's: as it was.
    ...(kind ? { kind, toolUseId: a.toolUseId ?? null, applied: applied === true, ...(kind === 'permission' ? { interrupt: a.interrupt === true } : {}) } : {}),
    decision: a.decision ?? null, decidedBy: a.decidedBy ?? null, requestedAt: a.requestedAt ?? null, decidedAt: a.decidedAt ?? null,
    grants: a.grants === true || a.grants === false ? a.grants : null,
    // A deny a stop from the tower settled (D85): a field of its own, never the note (C4).
    stopped: a.stopped === true,
    head: clip(command, APPROVAL_HEAD), length: command.length, lines: command ? command.split('\n').length : 0,
    why: clip(asText(show(a.why)), APPROVAL_WORDS) || null, note: clip(asText(show(a.note)), APPROVAL_WORDS) || null,
  };
}

/** A copy that is safe to send: long strings clipped, and nothing nested deeper than JSON.stringify can follow. */
function clipDeep(value, max, depth = 0) {
  if (typeof value === 'string') return value.length > max ? `${value.slice(0, max)}… [+${value.length - max} chars]` : value;
  if (value === null || typeof value !== 'object') return value;
  if (depth >= RAW_MAX_DEPTH) return '… [nested too deeply to show]';
  if (Array.isArray(value)) return value.map((v) => clipDeep(v, max, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clipDeep(v, max, depth + 1)]));
}

// ── what a session did to one file (Index#fileEdits) ────────────────────────────────────────────────────────────────
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/]|[\\/]{2})/;
const WINDOWS_FORM = /^(?:[A-Za-z]:\\|\\\\)/;
/** A canonical path as one key: case folded on Windows, and for a Windows path wherever it is read. */
const foldedKey = (abs, win) => (win || WINDOWS_FORM.test(abs) ? abs.toLowerCase() : abs);

/**
 * A file as one key, however a session spelled it: absolute against the directory it stood in (`cwd`), dot segments
 * resolved, as canonicalPath() spells it (foldedKey). A drive written the Git Bash, Cygwin or WSL way (MOUNTED_DRIVE) is
 * the drive under a drive cwd, or on Windows. Null for no path, or one canonicalPath() refuses.
 * A path that begins with "~" is in a home directory the text does not place: never joined, it is spelled and told apart
 * as the count of files does it (wholePath, fileKeyOf). With `cut` it is one of a folder of that name in `cwd`, as the
 * session model cuts such a path short (relPath).
 * `far`: it was spelled as a network or device path (isNetworkPath(), of the path before spelledPath() resolved it: "//h/s"
 * under a POSIX directory is "/h/s" after that), or begins with "~": such a path is matched as text only, never handed to
 * the disk.
 * @returns {{abs:string, key:string, far:boolean}|null}
 */
function fileKey(p, cwd, win, cut = false) {
  let s = asText(p);
  if (!s) return null;
  const here = asText(cwd);
  if (s[0] === '~' && !cut) return { abs: wholePath(s, here), key: fileKeyOf(s, here), far: true };
  if (win || /^[A-Za-z]:/.test(here)) s = s.replace(MOUNTED_DRIVE, '$1:');
  const abs = ABSOLUTE.test(s) ? s : here ? `${here.replace(/[\\/]+$/, '')}/${s}` : null;
  if (!abs) return null;
  // Two separators at its head: a network share, or the root from a POSIX directory, as the list of files reads it (wholePath).
  const flat = isNetworkPath(abs) ? spelledPath(abs, here) : /(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(abs) ? resolveDots(abs) : abs;
  const c = canonicalPath(flat, { win });
  return c.ok ? { abs: c.abs, key: foldedKey(c.abs, win), far: isNetworkPath(abs) || isNetworkPath(c.abs) } : null;
}

/** The folder a canonical absolute path is in: "/a" for "/a/b", "/" for "/a", "C:\" for "C:\a". */
function parentOf(abs) {
  const at = Math.max(abs.lastIndexOf('/'), abs.lastIndexOf('\\'));
  return at <= 0 || abs[at - 1] === ':' ? abs.slice(0, at + 1) : abs.slice(0, at);
}
const nameOf = (abs) => abs.slice(Math.max(abs.lastIndexOf('/'), abs.lastIndexOf('\\')) + 1);

/** The order of what a session and its subagents did, as fileEdits lists it: by time, the session's own first, by line. */
const inOrder = (x, y) => (x.t ?? 0) - (y.t ?? 0) || x.main - y.main || x.l - y.l;

/** Does a change of the file at `path` (wholePath) change the project, seen from any directory the session `own` calls its own or has stood in (stoodApart)? */
const countsFrom = (own, path) => changesProject(own, path) || stoodOver(own, path).some((dir) => changesProject({ cwd: dir, cwdNow: dir }, path));

/**
 * Where a session has stood (`cwdLog`) that says of a change more than the directory it started in does: a worktree, or a
 * folder whose files are scratch by their path (`/tmp/p`, `.claude/skills/x`). What was changed there is the session's
 * change whether it still stands there or has left, as its own edits there are. Any other directory, and one below a
 * directory already here, says nothing new and is left out.
 * @returns {import('../core/evidence.js').Stood & {key:string}} key: the same for the same directories
 */
function stoodApart(session) {
  const stood = { dirs: new Set(), worktrees: new Set(), key: '' };
  const own = { cwd: session.cwd, cwdNow: null, stood };
  for (const dir of new Set(session.cwdLog.map((x) => x.cwd))) {
    const file = wholePath(`${dir}/-`);
    if (otherCheckout(own, file) || !countsFrom(own, file)) addStood(stood, dir);
  }
  stood.key = [...stood.dirs].join('\n');
  return stood;
}

/** The number of the turn a line of the session's own transcript is in (a turn starts at its line), or null. */
function turnAtLine(turns, line) {
  let found = null;
  for (let lo = 0, hi = turns.length - 1; lo <= hi;) {
    const mid = (lo + hi) >> 1;
    if ((turns[mid].line ?? 0) <= line) { found = turns[mid].n; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}
/** The number of the session's turn a subagent's moment falls in (its transcript numbers its own lines), or null. */
function turnAtTime(turns, ts) {
  if (typeof ts !== 'number') return null;
  let found = null;
  for (const t of turns) { if (typeof t.start === 'number' && t.start <= ts) found = t.n; else if (typeof t.start === 'number') break; }
  return found;
}

const CELL_MODES = new Set(['replace', 'insert', 'delete']);
/**
 * What one Edit, MultiEdit, Write or NotebookEdit asked for, from its input as written: the texts it replaced or wrote.
 * A NotebookEdit changes one cell (`cell`: its id, replace, insert or delete, its type, its source), not the file.
 */
function editOf(tool, input) {
  const i = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {};
  if (tool === 'Write') return { edits: null, content: asText(i.content) };
  if (tool === 'NotebookEdit') {
    const mode = CELL_MODES.has(i.edit_mode) ? i.edit_mode : 'replace';
    return { edits: null, content: null, cell: { id: clip(asText(i.cell_id), 200) || null, mode, type: clip(asText(i.cell_type), 40) || null }, source: asText(i.new_source) };
  }
  const list = tool === 'MultiEdit' ? (Array.isArray(i.edits) ? i.edits : []) : [i];
  return { edits: list.slice(0, EDIT_PARTS).map((x) => ({ old: asText(x?.old_string), new: asText(x?.new_string), all: x?.replace_all === true })), content: null };
}

const masksIn = (text) => { let n = 0; for (let i = text.indexOf(MASK); i !== -1; i = text.indexOf(MASK, i + MASK.length)) n += 1; return n; };

/** The head of a text in at most `max` bytes, ending at a line break when one falls in its second half. */
function headBytes(text, max) {
  if (max <= 0) return '';
  let out = Buffer.from(text, 'utf8').subarray(0, max).toString('utf8');
  if (out.endsWith('\uFFFD') && !text.startsWith(out)) out = out.slice(0, -1);       // a character cut in two
  const nl = out.lastIndexOf('\n');
  return nl >= out.length / 2 ? out.slice(0, nl + 1) : out;
}

/**
 * The texts of one call, masked whole, then cut to `budget` bytes between them: each gets an equal share, and what a
 * short one leaves goes to the longer ones. A secret across a cut was masked before the cut, so no piece of it shows.
 * @param {string[]} texts @param {'env'|'json'|null} kind maskValues()'s kind for the file's name
 * @param {(text:string)=>string} show an export's mask, before anything else
 * @returns {{texts:string[], cut:boolean, bytes:number, masked:{values:number, patterns:number}}} bytes: before masking and cutting
 */
function maskAndCut(texts, kind, budget, show) {
  let values = 0;
  let patterns = 0;
  const bytes = texts.reduce((n, x) => n + Buffer.byteLength(x), 0);
  const masked = texts.map((x) => {
    let out = show(x);
    const before = masksIn(out);
    out = redact(out);
    patterns += Math.max(0, masksIn(out) - before);
    if (kind) { const m = maskValues(out, kind); out = m.text; values += m.count; }
    return out;
  });
  const sizes = masked.map((x) => Buffer.byteLength(x));
  if (sizes.reduce((n, x) => n + x, 0) <= budget) return { texts: masked, cut: false, bytes, masked: { values, patterns } };
  const room = new Array(masked.length);
  let left = budget;
  const order = sizes.map((_, i) => i).sort((a, b) => sizes[a] - sizes[b]);
  order.forEach((i, k) => { room[i] = Math.min(sizes[i], Math.floor(left / (order.length - k))); left -= room[i]; });
  return { texts: masked.map((x, i) => (sizes[i] <= room[i] ? x : headBytes(x, room[i]))), cut: true, bytes, masked: { values, patterns } };
}

/**
 * The input of one tool call, re-read from its transcript line: never a line over EDIT_LINE_MAX bytes, and always
 * through normalize(), as every record is read.
 * @param {{s:object, tail:import('./tail.js').Tail}} src the transcript (session model and its tail) the call is in
 * @returns {Promise<{input:unknown}|{why:'too_large'|'unreadable', bytes?:number}>}
 */
async function toolInputOf(src, ev) {
  const { tail } = src;
  const starts = tail?.starts;
  const l = ev.l;
  if (!Array.isArray(starts) || !Number.isInteger(l) || l < 0 || l >= starts.length) return { why: 'unreadable' };
  const bytes = (l + 1 < starts.length ? starts[l + 1] : tail.consumed) - starts[l];
  if (bytes > EDIT_LINE_MAX) return { why: 'too_large', bytes };
  let text;
  try { text = (await tail.readRange(l, l))[0]?.[1]; } catch { return { why: 'unreadable' }; }
  if (typeof text !== 'string') return { why: 'unreadable' };
  let record;
  try { record = normalize(JSON.parse(text), l, src.s.mask ?? null); } catch { return { why: 'unreadable' }; }
  const block = (Array.isArray(record.blocks) ? record.blocks : []).find((b) => b.type === 'tool_use' && b.id === ev.id);
  return block ? { input: block.input } : { why: 'unreadable' };
}

/** The tool call a subagent ends on: a background agent hands back, a workflow subagent gives its structured answer. */
const CLOSING_TOOLS = new Set(['SubagentHandback', 'StructuredOutput']);

/**
 * State of a subagent judged from its own transcript: it is done when it gave a final answer or
 * handed its report back, running while records keep arriving, and merely quiet otherwise.
 */
function agentState(sub, now) {
  const lastTool = sub.events.findLast((ev) => ev.k === 'U');
  const handedBack = !!lastTool && CLOSING_TOOLS.has(lastTool.name) && lastTool.done && !lastTool.err;
  if (handedBack || (sub.last.kind === 'assistant' && sub.last.stop === 'end_turn')) return 'completed';
  return now - (sub.lastTs ?? 0) < AGENT_LIVE_MS ? 'running' : 'quiet';
}

/**
 * The subagent transcripts of a session: its own, and those of each workflow run (subagents/workflows/<run>/).
 * `settled(run)`: a run whose folder is not listed (a hot look leaves a settled run, see refreshEntry).
 */
function agentFiles(dir, settled = () => false) {
  const own = path.join(dir, 'subagents');
  const out = [];
  const collect = (from, workflow) => {
    for (const f of listDir(from)) if (f.name.startsWith('agent-') && f.name.endsWith('.jsonl')) out.push({ agentId: f.name.slice(6, -6), file: path.join(from, f.name), workflow });
  };
  collect(own, null);
  for (const run of listDir(path.join(own, 'workflows'))) if (run.isDirectory() && !settled(run.name)) collect(path.join(own, 'workflows', run.name), run.name);
  return out;
}

/**
 * The telemetry lines the tower's own code writes beside Claude Code's hook events (D86): a stop it carried out
 * (`Stopped`), an answer it handed over (`Answered`), a waiter's phase (`Wait`), a north star it put into the session
 * (`NorthStar`: the point and the size, never the words). They are no hook event of Claude Code's, so they are read and
 * folded like any line but not counted: hook.count and hook.last — "the hooks run", the info row's last hook — are Claude
 * Code's alone. Because hook.count does not move for them, whatever one of them is folded into must enter signature() of
 * its own, or no view hears of it.
 */
export const SYNTHETIC_EVENTS = new Set(['Stopped', 'Answered', 'Wait', 'NorthStar']);
/** The points at which a hook puts a pinned north star into the session (its NorthStar line's `trigger`, 0.5.3). */
const STAR_TRIGGERS = new Set(['compact', 'resume', 'every']);
/**
 * A session's hook state. Beside the permission prompts: the MCP input waits per scope (`elicit`, from Notification's
 * elicitation types; `elicitSince` the oldest open), the last quota notification (`quota`: {kind, ts}), when the main
 * turn was last interrupted (`interruptedAt`) and when the tower last stopped it (`stoppedAt`, from its own Stopped line)
 * (D86). Telemetry is written by anything local (D16): all of it is shown and inferred from, never trusted to decide.
 */
const newHook = () => ({ count: 0, last: null, perms: new Map(), pre: new Map(), permissionSince: null, endedAt: null, version: null, elicit: new Map(), elicitSince: null, quota: null, interruptedAt: null, stoppedAt: null,
  mode: null, priorMode: null, moves: [], moveN: 0, answered: [], answeredN: 0, wait: null, woke: [], northStar: null, northStarN: 0 });
/**
 * The directive ids a session's wake waiters said they woke with (their Wait lines, phase `woke`), the newest kept: read
 * by the confirmation of a wake (Index.observeWake) — all of them, not only the last line's, since the next Stop's waiter
 * writes its `armed` line right after a short woken turn (review-wake 6). Telemetry anyone local may write (D16): it
 * only keeps a handed directive from being called unconfirmed.
 */
const WOKE_KEEP = 64;
const WOKE_ID = /^[A-Za-z0-9_.-]{1,128}$/;
/** A prompt record whose words open with the wake's header is a woken turn, not the human's prompt (I6, design-wake §6.3(3)). */
/**
 * The events after which a session has gone on from an answer request it showed (D91), kept in the order they came
 * (`moves`: {n, scope, kind}) and never timed — the desk's clock and the hooks' are not compared (settleElsewhere):
 * - MOVES_SCOPE, in its scope ('scope'): the turn ended, a prompt came, or a tool batch ended (a line only 0.5.2 hooks
 *   write; 0.5.3 hooks register no PostToolBatch, D103). A permission check of that scope was answered elsewhere.
 * - MOVES_ALL, in the main scope ('all'): an interrupt moves every scope's permission check, a subagent's included.
 *   Whether a background subagent outlives an Esc and goes on to raise a prompt is not measured (D60): settling its check
 *   errs toward the terminal and grants nothing (S3, lead decision). A subagent's own interrupt moves nothing.
 * - SESSION_ENDS, in the main scope ('end'): the session's end, a resumed process (SessionStart from 'resume' only:
 *   startup, clear and fork begin a new session id with nothing waiting, and their hook runs in the background since
 *   0.5.3, so its line can land after the new session's first request — D103), a failed turn. Every waiting request of the session ended with nobody answering it, a question's and a plan's too
 *   (ENDED: settled 'ended', never 'elsewhere').
 * The first move after a request was filed that reaches it says how the request ended (noteAnswers).
 */
const MOVES_SCOPE = new Set(['PostToolBatch', 'UserPromptSubmit', 'Stop']);
const MOVES_ALL = new Set(['Interrupt']);
const SESSION_ENDS = new Set(['StopFailure', 'SessionEnd', 'SessionStart']);
/** The moves a session's hook state keeps, the newest: far more than come between two looks while a request waits. */
const MOVES_KEEP = 64;
/** The Answered lines a session's hook state keeps, the newest (each is read once by noteAnswers). */
const ANSWERED_KEEP = 64;
const ANSWER_KINDS = new Set(['question', 'plan', 'permission']);
/** The outcomes of an Answered line after which the hook wrote the tower's decision into Claude Code's answer (D92). */
const APPLIED = new Set(['answer', 'approve', 'reject', 'allow', 'deny']);
const MODE_WORD = /^[A-Za-z]{1,20}$/;
/** "Every address", and the one a hook on this machine reaches it by (src/cli/tower.js WILDCARDS); no address is loopback. */
const WILD = { '0.0.0.0': '127.0.0.1', '::': '::1' };
const reachedAt = (host) => (typeof host === 'string' && net.isIP(host) ? WILD[host] ?? host : '127.0.0.1');
/** The hook state's last Answered line as a detail carries it: {n, id, kind, outcome, ts}, or null when none was read. */
const lastAnsweredOf = (hook) => {
  const l = hook.answered.at(-1);
  return l ? { n: l.n, id: l.id, kind: l.kind, outcome: l.outcome, ts: l.ts } : null;
};
/** The Notification types that open and close an MCP server's request for input (hooks.md, document grade). */
const ELICIT_OPEN = new Set(['elicitation_dialog', 'elicitation_url_dialog']);
const ELICIT_CLOSE = new Set(['elicitation_complete', 'elicitation_response']);
/** The Notification types of Claude Code's own wait for a usage limit to lift, and the word each is kept as (D87). */
const QUOTA = { quota_auto_resume_fired: 'fired', quota_auto_resume_stale: 'stale', quota_auto_resume_disabled: 'disabled' };
const HOOK_VERSION_KEEP = 40;
/** How long after a stop ended by a hook's report the index still looks for the rest that would show it (a turn whose tail stays open shows none). */
const SEEN_WINDOW_MS = 15 * 60_000;
/**
 * How long the main turn must be seen at rest before that rest ends a live stop, armed or taken by a hook (C19). The
 * turn's last answer is written before its Stop hook asks the tower; a rest the index happens to see in between would end
 * the stop and let the Stop hand out an item the human's stop was to hold — a now item, which the hook answers with a
 * block, and the stopped turn goes on. The hook's own budget at Stop is a few seconds (HTTP_TIMEOUT_MS).
 */
const STOP_REST_GRACE_MS = 10_000;
/**
 * The reported ends of a turn after which a rest the index sees is that turn's: a Stop, an interrupt. After the human's
 * next prompt or a new process, a rest is another turn's; after the clock ran out, nothing ties one to the stop.
 */
const SEEN_ENDS = new Set(['stop', 'interrupt']);
/**
 * Whether a status is a rest the transcript or the process shows (C19, D85): the human's turn — a closed turn in the
 * transcript, or the registry's word — or idle, but not the idle inferred from an open tail gone quiet (`abandoned`):
 * that is also a call to the model that takes longer than two minutes.
 */
const shownAtRest = (status) => status?.state === 'your_turn' || (status?.state === 'idle' && status.reason !== 'abandoned');
/**
 * Whether a status shows the main turn itself at work (D85 → 보충): working, but not only background work after the turn
 * ended. What keeps an armed stop from running out (noteStop, Desk.noteWorking).
 */
const atWork = (status) => status?.state === 'working' && status.reason !== 'background';
/**
 * The session models whose story and sorted file list a detail keeps (storyOf, filesOf): the last ones looked at. What
 * reads a detail of this index: the page, for the session it opens (and its flow, jobs and workspace routes); a cockpit
 * on the tower's index, for each session it follows (FOLLOW_MAX, 24, and the focused one; src/cli/cockpit/app.js) when the
 * session's row changes or while a subagent in it is at work by its own transcript (every few seconds), and its windows
 * for the session in focus; a snapshot, once for each session it writes. More than a cockpit follows, with room for the
 * sessions the page shows: fewer, and a cockpit's reads let the page's story go, to be built again. The timeline reads
 * every session's story and keeps none (storyOf keep: false); a watch reads through an index of its own.
 */
export const STORIES_KEPT = 32;

/**
 * What is kept for the last `cap` keys asked for; the one asked for longest ago is let go first. `peek` reads without
 * counting as asked for.
 */
class Recent {
  constructor(cap) { this.cap = cap; this.map = new Map(); }
  get(key) {
    const v = this.map.get(key);
    if (v !== undefined) { this.map.delete(key); this.map.set(key, v); }
    return v;
  }
  peek(key) { return this.map.get(key); }
  set(key, v) {
    this.map.delete(key);
    this.map.set(key, v);
    while (this.map.size > this.cap) this.map.delete(this.map.keys().next().value);
  }
}

/**
 * A command's state as it is noted (noteEnds): what its result and its ending change. Of one sent to the background, the
 * result of its launch may change `rl` alone, the line it is on. `masked` can change too (session.js SOFT_END), always in
 * the same step as `ok`, so it is not compared.
 */
const commandState = (c) => ({ ok: c.ok, ms: c.ms, exit: c.exit, denied: c.denied, interrupted: c.interrupted, background: c.background, rl: c.rl });
const sameState = (a, c) => a.ok === c.ok && a.ms === c.ms && a.exit === c.exit && a.denied === c.denied && a.interrupted === c.interrupted && a.background === c.background && a.rl === c.rl;

/**
 * Folds one hook telemetry event into a session's hook state. A permission prompt is tracked per
 * tool call, so another tool (or a subagent) finishing does not make it look answered, and it
 * remembers where it opened: in the session itself ("main") or in one of its subagents.
 * show: what the index does to a text it only shows (Index#shown) · seal: what it does to an id it
 * reads by (Index#sealed) — a subagent's id names one of the session's subagents, which are kept under it.
 */
function foldHookEvent(hook, ev, show = short, seal = (id) => id) {
  const counted = !SYNTHETIC_EVENTS.has(ev?.event);
  if (counted) hook.count += 1;
  // Times and sizes from the spool are compared and divided by in every view: a number, or not used.
  const ts = num(ev.ts) ?? hook.last?.ts ?? 0;
  if (counted) hook.last = { event: show(ev.event), ts };
  const scope = seal(short(ev.agent_id)) || 'main';
  const main = !ev.agent_id;
  const move = MOVES_SCOPE.has(ev.event) ? 'scope' : main && MOVES_ALL.has(ev.event) ? 'all'
    : main && SESSION_ENDS.has(ev.event) && (ev.event !== 'SessionStart' || ev.source === 'resume') ? 'end' : null;
  if (move) {
    hook.moveN += 1;
    hook.moves.push({ n: hook.moveN, scope, kind: move });
    if (hook.moves.length > MOVES_KEEP) hook.moves.shift();
  }
  switch (ev.event) {
    case 'PreToolUse':
      if (ev.tool_use_id) { hook.pre.set(ev.tool_use_id, { name: ev.tool_name, hash: ev.input_hash ?? null, scope }); if (hook.pre.size > 64) hook.pre.delete(hook.pre.keys().next().value); }
      // The permission mode the main turn last ran a call under, and when: what a session is said to work under until the
      // records say another (modeOf). And the last that was not plan mode: what a plan's card says
      // an approval may return to (review: the mode after a PreToolUse-path approval is not documented). A word, or nothing.
      // A line without a time is taken for as late as it may be, and one of plan mode for as late as the line before it: a
      // loose mode is never lost to it (modeOf).
      if (scope === 'main' && typeof ev.mode === 'string' && MODE_WORD.test(ev.mode)) {
        hook.mode = { word: show(ev.mode), ts: num(ev.ts) ?? (ev.mode === 'plan' ? ts : Infinity) };
        if (ev.mode !== 'plan') hook.priorMode = hook.mode;
      }
      break;
    // The tower's own line of an answer a hook handed over or tried to (D91): what it says is read by noteAnswers, against the desk (D92).
    case 'Answered':
      hook.answeredN += 1;
      hook.answered.push({
        n: hook.answeredN, ts, scope, kind: ANSWER_KINDS.has(ev.kind) ? ev.kind : null, outcome: typeof ev.outcome === 'string' ? ev.outcome.slice(0, 20) : null,
        id: typeof ev.id === 'string' ? ev.id.slice(0, 128) : null,
        towerPid: Number.isInteger(ev.towerPid) ? ev.towerPid : null, towerPort: Number.isInteger(ev.towerPort) ? ev.towerPort : null,
        towerHost: typeof ev.towerHost === 'string' ? ev.towerHost.slice(0, 64) : null, towerNonce: typeof ev.towerNonce === 'string' ? ev.towerNonce.slice(0, 128) : null,
      });
      if (hook.answered.length > ANSWERED_KEEP) hook.answered.shift();
      break;
    case 'PermissionRequest': {
      const match = [...hook.pre].reverse().find(([, p]) => p.name === ev.tool_name && p.scope === scope && (!ev.input_hash || p.hash === ev.input_hash));
      hook.perms.set(match ? match[0] : `ask:${scope}`, { ts, scope });
      break;
    }
    case 'Notification':
      if (ev.notification_type === 'permission_prompt' && ![...hook.perms.keys()].some((k) => !k.startsWith('ask:'))) hook.perms.set(`ask:${scope}`, { ts, scope });
      else if (ELICIT_OPEN.has(ev.notification_type)) { if (!hook.elicit.has(scope)) hook.elicit.set(scope, ts); }
      else if (ELICIT_CLOSE.has(ev.notification_type)) hook.elicit.delete(scope);
      else if (Object.hasOwn(QUOTA, ev.notification_type ?? '')) hook.quota = { kind: QUOTA[ev.notification_type], ts };
      break;
    case 'PostToolUse': case 'PostToolUseFailure': case 'PermissionDenied': case 'PostToolBatch': {
      const ids = ev.tool_use_ids ?? (ev.tool_use_id ? [ev.tool_use_id] : []);
      const answered = ids.filter((id) => hook.perms.delete(id)).length;
      // A prompt that could not be tied to a tool call is cleared by anything finishing in the same scope.
      if (!answered && ![...hook.perms.keys()].some((k) => !k.startsWith('ask:'))) hook.perms.delete(`ask:${scope}`);
      for (const id of ids) hook.pre.delete(id);
      // A tool finished in this scope: the MCP input it waited on was given.
      hook.elicit.delete(scope);
      break;
    }
    case 'UserPromptSubmit': if (!ev.agent_id) { hook.perms.clear(); hook.elicit.delete(scope); } break;
    // The main turn ended — at its end, or on an API error: whatever it waited on is over with it, and with no tool batch's
    // end to close a subagent's MCP dialog any more (0.5.3), every scope's wait goes too. A background subagent's dialog
    // still open then is lost, not left to read "needs you" for ever; its own transcript says the rest (openElicit).
    case 'Stop': case 'StopFailure': if (!ev.agent_id) { hook.perms.clear(); hook.elicit.clear(); } break;
    // The main turn was interrupted (Esc, a denial, a rewind): its prompts and waits go with it.
    case 'Interrupt': if (!ev.agent_id) { hook.interruptedAt = ts; hook.perms.clear(); hook.elicit.clear(); } break;
    // A wake waiter's phase (its own line, D93): the last one, and the ids of every wake it reported.
    case 'Wait':
      hook.wait = { phase: typeof ev.phase === 'string' ? ev.phase.slice(0, 20) : null, ts };
      if (ev.phase === 'woke' && Array.isArray(ev.ids)) {
        for (const id of ev.ids.slice(0, WOKE_KEEP)) if (typeof id === 'string' && WOKE_ID.test(id) && !hook.woke.includes(id)) hook.woke.push(id);
        if (hook.woke.length > WOKE_KEEP) hook.woke.splice(0, hook.woke.length - WOKE_KEEP);
      }
      break;
    // The hook put the pinned north star into the main session (its own line): the last one, counted. A line that says it
    // put nothing in (`skipped`: a compaction the human gave a focus), a subagent's, or one of a point not known is none.
    case 'NorthStar':
      if (main && !ev.skipped && STAR_TRIGGERS.has(ev.trigger)) { hook.northStarN += 1; hook.northStar = { n: hook.northStarN, trigger: ev.trigger, ts }; }
      break;
    // The tower stopped a turn (its own line, D85): the main one is kept; one at a permission check answered that
    // check — with a denial — so the prompt of that scope is not left open waiting for the terminal.
    case 'Stopped':
      if (!ev.agent_id) hook.stoppedAt = ts;
      if (ev.via === 'PermissionRequest') for (const [key, p] of hook.perms) if (p.scope === scope) hook.perms.delete(key);
      break;
    case 'SessionEnd': hook.perms.clear(); hook.elicit.clear(); hook.endedAt = ts; break;
    case 'SessionStart':
      // A new process for the session erases its recorded end, Esc and usage-limit notice only as a resume (synchronous,
      // and the one start that takes up a session id already used) or as an older line that names no source. startup,
      // clear and fork run in the background (hooks/hooks.json, D103), so their line may be written after a short
      // session's SessionEnd (V2-4) or after an Esc in its first moment (C3); a compaction is mid-session.
      if (ev.source === 'resume' || ev.source === null || ev.source === undefined) {
        hook.endedAt = null;
        if (!ev.agent_id) { hook.interruptedAt = null; hook.quota = null; }
      }
      // Which hooks started the session (`v`, D62): shown, never decided by — telemetry is written by anything local (D16).
      // None from a hook older than the report.
      if (!ev.agent_id) hook.version = typeof ev.v === 'string' && ev.v ? clip(asText(show(ev.v)), HOOK_VERSION_KEEP) || null : null;
      break;
    default: break;
  }
  hook.permissionSince = hook.perms.size ? Math.min(...[...hook.perms.values()].map((p) => p.ts)) : null;
  hook.elicitSince = hook.elicit.size ? Math.min(...hook.elicit.values()) : null;
}

export class Index extends EventEmitter {
  /**
   * @param {{roots:string[], state:import('./state.js').State, desk?:Desk, now?:()=>number, recentDays?:number,
   *          isAlive?:(pid:number)=>boolean, procStartOf?:(pid:number)=>string|null, pidNamespace?:()=>string|null,
   *          uptime?:(()=>number)|null, mask?:((value:any)=>any)|null, projects?:((name:string)=>boolean)|null,
   *          autoContinue?:((cwd:string|null, root:string)=>boolean|null)|null,
   *          pilot?:{partitionFor:(root:string)=>string|null, stands:(config?:object|null)=>boolean, partitions?:()=>object[]}|null}} o
   *   pilot: the autopilot's desk (src/store/pilotdesk.js), the tower's alone. With it each row says the account its
   *   root is in (`partition`), whatever the policy says, and while the autopilot stands the overview carries each
   *   account's decision-free skeleton (`plan`, src/core/pilot/plan.js) — asked once per overview, not once per row,
   *   and handed the policy the rows read (wakePolicy), so an overview reads the policy file only when it changed.
   *   Without it, or without both of those functions, a row is in no account (null) and the overview has no plan.
   *   `partitions`: the accounts as a person named and declared them; while the autopilot stands, accounts() calls them so.
   *   autoContinue: whether Claude Code continues by itself once a usage limit lifts, for a session started where `cwd`
   *   is and found under the config root `root` (Claude Code's autoContinueAtUsageLimit as its settings files say — the
   *   user's are that root's: src/store/claudeSettings.js autoContinueReader, given as it is, D87). Asked only of a
   *   session a usage limit stopped (autoContinueOf).
   *   Without it nobody here knows (null).
   *   projects: which project folders (`projects/<name>`, by name) are discovered; null for every one. A `watch` pane
   *   reads only its folder's (src/cli/scope.js projectsOf): the tower and the page read every one.
   *   uptime: seconds since the machine whose process table `isAlive` reads was booted. With it, a pid
   *   that answers but has no start time to compare is doubted (see readRegistry). It defaults to
   *   os.uptime() for the real process table; a caller that supplies its own isAlive — the demo, a
   *   test — answers for its sessions itself, and is doubted only if it supplies an uptime as well.
   *   mask: what an export does to the text it shows (src/snapshot). Every record is read as it was
   *   written, so the export reads each session as the live tower does; the text kept only to be
   *   shown — by the sessions (see createSession), the subagent descriptions, task subjects and
   *   session names read here, a pinned north star, a raw record — is masked before it is cut, so
   *   that no cut can leave part of a secret behind. The live tower passes none.
   */
  constructor({ roots, state, desk, now = Date.now, isAlive = pidAlive, procStartOf: startOf = procStartOf, pidNamespace: namespace = pidNamespace, uptime, recentDays = 30, mask = null, projects = null, autoContinue = null, pilot = null }) {
    super();
    this.pilot = pilot && typeof pilot.partitionFor === 'function' && typeof pilot.stands === 'function' ? pilot : null;
    this.autoContinue = typeof autoContinue === 'function' ? autoContinue : null;
    this.roots = roots;
    const win = process.platform === 'win32';
    const names = folderNames(roots, { win });
    this.folders = new Map(roots.map((root) => [root, { id: accountKeyOf(root, { win }), name: names.get(root) }]));   // root → its account's key, and what the folder is called
    this.projects = typeof projects === 'function' ? projects : null;
    this.mask = mask;
    this.sessionMask = mask ? (value) => this.masked(value) : null;     // what this index's session models do to the text they show
    this.state = state;
    this.desk = desk ?? new Desk({ state, clock: now, readOnly: true });
    this.now = now;
    this.isAlive = isAlive;
    this.procStartOf = startOf;
    this.uptime = uptime !== undefined ? uptime : (isAlive === pidAlive ? os.uptime : null);
    this.namespace = namespace();
    this.recentMs = recentDays * 86_400_000;
    this.entries = new Map();
    this.registry = new Map();
    this.registryRoots = new Map();      // root → true when every entry in it can be checked from this process
    this.scanning = null;
    this.next = null;                    // the scan that follows the one under way, shared by whoever asked meanwhile
    this.nextFull = false;               // whether one of them asked for a full scan
    this.fullOwed = false;               // a periodic full look that a tick skipped while a scan ran
    this.timer = null;
    this.ticks = 0;
    this.editsReading = new Map();       // fileEdits: the readings running, by (session, path, env)
    this.hookErrorsBase = this.hookErrorsLook();   // the hooks' error log as it was when this index started
    this.hookErrorsSaid = false;                     // …and whether the rows said it grew, as the last scan saw it
    this.wakeSaid = null;                            // what the policy said of waking, as the last tick saw it (wakeWord)
    // What the clock does not change, built once per revision of what it is read from (D68): by session model
    // (a transcript read again from its start is a new model, whatever its revision), and how often each was built. A
    // detail's story and file list are kept for the last sessions looked at (Recent); what every row reads (the work,
    // the evidence, the files changed, the since) is kept on its entry, one of each, and each subagent's part of the work.
    this.stories = new Recent(STORIES_KEPT);
    this.fileLists = new Recent(STORIES_KEPT);
    this.models = new WeakMap();         // session model → its number here, for a key that tells two models apart
    this.modelCount = 0;
    this.reading = crypto.randomBytes(4).toString('hex');   // this index's own: a revision it hands out is never another's
    // Whether the first scan is done: an Answered line read before then was written before this tower ran, and is not this
    // tower's to judge (noteAnswers, D92).
    this.scanned = false;
    this.builds = { story: 0, work: 0, parts: 0, evidence: 0, files: 0, since: 0 };
  }

  /**
   * The story of a session model (buildStory), built again only once the model has moved (its `rev`). `keep: false`:
   * for a look at every session (the timeline), which takes a kept story but keeps none and lets none go.
   */
  storyOf(s, { keep = true } = {}) {
    const kept = keep ? this.stories.get(s) : this.stories.peek(s);
    if (kept?.rev === s.rev) return kept.value;
    const value = buildStory(s);
    this.builds.story += 1;
    if (keep) this.stories.set(s, { rev: s.rev, value });
    return value;
  }

  /** The files a session touched, the most changed first: sorted again only once the model has moved. */
  filesOf(s) {
    const kept = this.fileLists.get(s);
    if (kept?.rev === s.rev) return kept.value;
    const value = [...s.files.values()].sort((a, b) => (b.edits + b.writes) - (a.edits + a.writes) || b.last - a.last);
    this.builds.files += 1;
    this.fileLists.set(s, { rev: s.rev, value });
    return value;
  }

  /** Which session model this is, and how far it has read: one model's revisions are never another's. */
  revOf(s) {
    let n = this.models.get(s);
    if (n === undefined) { n = ++this.modelCount; this.models.set(s, n); }
    return `${n}.${s.rev}`;
  }

  /**
   * The revision of a session's transcript a view was made from, as a word a reader hands back (`?since=`): this index,
   * the session model, how far it had read. Two revisions of one model compare by their last number.
   */
  revisionOf(s) { return `${this.reading}.${this.revOf(s)}`; }

  /**
   * The session's subagents' work (delegatedWork), its evidence (evidenceFor) and the files it and they changed
   * (changedFilesOf), built again only once the session or one of its subagents has moved, or a subagent's meta (the
   * worktree it was given) came in — the files only once what they are made of has (changedIn).
   * @returns {{work:object|null, evidence:object, files:object, changed:{n:number, added:number, removed:number,
   *   atLeast:boolean}, distinct:number|null}} changed: the count · files: what it and the rows are kept in (changedIn) ·
   *   distinct: how many files were read or changed in all (distinctFilesOf), once a detail asked
   */
  workOf(e) {
    let key = this.revOf(e.session);
    for (const a of e.agents.values()) key += `|${a.agentId}:${this.revOf(a.session)}:${a.meta ? `m${a.meta.worktree ?? ''}` : ''}`;
    if (e.memo?.key === key) return e.memo;
    const work = this.delegatedWork(e);
    if (e.agents.size) this.builds.work += 1;
    const evidence = evidenceFor(e.session, work);
    this.builds.evidence += 1;
    const files = this.changedIn(e, work);
    e.memo = { key, work, evidence, files, changed: files.count, distinct: null };
    return e.memo;
  }

  /**
   * The count of the files the session and its subagents changed, and their rows once a detail asked for them
   * (changedRows). Most new lines change no file, so both stand until what they are read from moves: the changes and the
   * file-changing commands of the session or of a subagent (their `changesRev`), the directory the session is in, which
   * says what is its own (delegatedWork) and what its rows are relative to, the worktrees and scratch folders it has stood
   * in (`work.stood`), or the worktree a subagent's meta names. Told by a look at each subagent, never at a change. The
   * count since the human looked (sinceFor) stands as long, and no longer than its baseline.
   * @returns {{of:unknown[], count:{n:number, added:number, removed:number, atLeast:boolean}, rows:object|null,
   *   since:{baseline:number|null, count:object}|null}}
   */
  changedIn(e, work) {
    const s = e.session;
    const of = [s, s.changesRev, s.cwdNow, work?.stood];
    for (const a of e.agents.values()) of.push(a.session, a.session.changesRev, a.meta?.worktree);
    const kept = e.memo?.files;
    if (kept?.of.length === of.length && kept.of.every((x, i) => x === of[i])) return kept;
    return { of, count: changedFilesOf(s, null, work), rows: null, since: null };
  }

  /**
   * The files the session's count is made of, by name (changedRowsOf): its own, and its subagents' with their path as
   * seen from the directory the session is in now; and how many of the subagents' edits of those files have their result.
   * A call that failed is no edit: on a file already changed it moves nothing here, as it wrote nothing. Masked as every
   * text this index shows. Made when a detail is first asked for, and kept with the count (changedIn).
   */
  changedRows(e) {
    const { work, files } = this.workOf(e);
    if (!files.rows) {
      const { own, byAgents } = changedRowsOf(e.session, work);
      const cwd = e.session.cwdNow ?? e.session.cwd;
      const settled = (work?.touched ?? []).filter((c) => c.key !== null && !c.open).length;
      files.rows = this.masked({ filesOwn: own, filesByAgents: byAgents.map((f) => ({ path: relPath(f.abs, cwd), ...f })), filesByAgentsSettled: settled });
    }
    return files.rows;
  }

  /**
   * The session's since (sinceOf, D65), worked out again only once the session or a subagent moved (the work's key), the
   * baseline moved (the human looked, or prompted), or a run ended otherwise than it had: of the clock it reads only the
   * runs' readings, which the key holds. Its evidence as it stood then is a walk of the whole history. The files changed
   * since are counted again only once the baseline or what they are made of has moved (changedIn): in one long turn they
   * are every file it changed.
   */
  sinceFor(e, jobs, memo) {
    // The human's last prompt, not a woken turn's words (humanPromptTs, I6): one reading of it on every surface (lesson 9).
    const baseline = sinceBaseline(e.seen, { lastPromptTs: this.humanPromptTs(e) });
    let key = `${memo.key}|${baseline}|`;
    for (const r of Array.isArray(jobs?.runs) ? jobs.runs : []) key += `${r?.status}:${r?.endTs ?? ''},`;
    if (e.sinceMemo?.key === key) return e.sinceMemo.value;
    const { files } = memo;
    if (files.since?.baseline !== baseline) files.since = { baseline, count: changedFilesOf(e.session, baseline, memo.work) };
    const value = sinceOf(e.session, baseline, { jobs, evidence: memo.evidence, extra: memo.work, changed: files.since.count });
    this.builds.since += 1;
    e.sinceMemo = { key, value };
    return value;
  }

  /**
   * After each line of a session's transcript is read: which of its commands that may still change did — the result of
   * one that ran, the launch's result and then the notice of one sent to the background — noted at that line, exactly. A
   * page of the Commands tab that holds a command while it runs hears what became of it when it asks after a line
   * (`?after`): every command that changed after the line comes, wherever it stands. Commands are only ever added at the
   * end of the list; one is let go once it has its outcome (`ok`), which nothing changes again.
   */
  noteEnds(e, line) {
    const s = e.session;
    let t = e.ends;
    if (t?.session !== s) { t = { session: s, seen: 0, open: [], at: new WeakMap(), through: -1 }; e.ends = t; }
    t.through = line;
    if (t.open.length) {
      let keep = 0;
      for (const o of t.open) {
        if (!sameState(o.was, o.c)) { t.at.set(o.c, line); o.was = commandState(o.c); }
        if (o.c.ok === null) t.open[keep++] = o;
      }
      t.open.length = keep;
    }
    for (const list = s.commands; t.seen < list.length; t.seen += 1) {
      const c = list[t.seen];
      if (c && c.ok === null) t.open.push({ c, was: commandState(c) });
    }
  }

  /**
   * A session's commands as read now, with the line each last changed at after it was written (noteEnds; null when it has
   * not) and the last line read (`through`): one reading, in which the list and the lines agree. Null for a session the
   * index does not know.
   * @returns {{commands:object[], through:number, endedAt:(c:object)=>number|null}|null}
   */
  commandsOf(id) {
    const e = this.entries.get(id);
    if (!e) return null;
    const t = e.ends?.session === e.session ? e.ends : null;
    return { commands: e.session.commands, through: t ? t.through : -1, endedAt: (c) => (t ? t.at.get(c) ?? null : null) };
  }

  /** The state directory's hook-errors.log (src/hooks/hook.js appends to it): which file it is and how long, or null. */
  hookErrorsLook() {
    if (typeof this.state?.home !== 'string') return null;
    // The whole file id: as a number, one past 2^53 (NTFS, once a record's sequence number reaches 32) may read as another file's (tail.js).
    try { const st = fs.statSync(path.join(this.state.home, 'hook-errors.log'), { bigint: true }); return { id: `${st.dev}:${st.ino}`, size: Number(st.size) }; } catch { return null; }
  }

  /**
   * Whether the hooks logged an error since this index started: its log is longer than it was then, or is another file
   * with something in it (the old one removed, a new one begun). One stat. The log names no session: it is the fleet's.
   */
  hookErrorsGrew() {
    const now = this.hookErrorsLook();
    if (!now) return false;
    const base = this.hookErrorsBase;
    return !base || base.id !== now.id ? now.size > 0 : now.size > base.size;
  }

  /**
   * A value as this index shows it: with a mask, masked whole (nothing nested deeper than the raw
   * view shows is walked); without one, the value itself.
   */
  masked(value) { return this.mask ? this.mask(clipDeep(value, Infinity)) : value; }

  /** A text read from a file of its own (a meta, task or registry file), as it is kept to show: masked, then cut. */
  shown(value) { return short(this.masked(value)); }
  /** An id or a status read by, cut to `max`: as the session models keep theirs (keptId) — as written, or its stand-in. */
  kept(value, max = 300) { return keptId(asText(value), max, this.sessionMask); }
  /** An id read by that is not cut — a file's or a directory's name: as written, or its stand-in (sealed). */
  sealed(value) { return sealed(asText(value), this.sessionMask); }

  /**
   * The project directory's name as it is shown. It is the cwd with every character but an ASCII letter or digit
   * written "-": a secret in it no longer has the shape the masker knows. So with a mask, when the cwd holds
   * something the masker recognises, the name is made again from the masked cwd — or, when it is not that
   * cwd's name (a long path's, which Claude Code shortens), it is not shown at all.
   */
  shownProjectDir(e) {
    const cwd = e.session.cwd;
    if (!this.mask || typeof cwd !== 'string') return e.projectDir;
    const masked = asText(this.masked(cwd));
    if (masked === cwd) return e.projectDir;
    const encode = (text) => text.replace(/[^a-zA-Z0-9]/g, '-');
    return encode(cwd) === e.projectDir ? masked.split(MASK).map(encode).join(MASK) : MASK;
  }
  /** The run records and journals of a session folder, read as this index reads every other file (see src/store/jobs.js). */
  runFiles(dir) {
    return new RunFiles({ dir, show: (v) => this.shown(v), keep: (v, max) => this.kept(v, max), seal: (v) => this.sealed(v) });
  }

  /**
   * The name a person knows the session's checkout by: the repository's folder, and for a cwd inside one of its
   * worktrees (`<repository>/.claude/worktrees/<name>`) the worktree's name after "⑂". Where the session is now.
   */
  labelOf(e) {
    const cwd = this.whereOf(e);
    const tree = WORKTREE_CWD.exec(cwd);
    if (tree) return `${baseName(tree[1]) || this.projectOf(e)} ⑂${tree[2]}`;
    return baseName(cwd) || this.projectOf(e);
  }

  /** Where the session is now (its directory after a `cd` or a move into a worktree), as it is shown. */
  whereOf(e) {
    const where = e.session.cwdNow ?? e.session.cwd;
    return this.mask && typeof where === 'string' ? asText(this.masked(where)) : asText(where);
  }

  /** The project's name: the last part of the cwd — with a mask, of the cwd as it is shown. */
  projectOf(e) {
    const cwd = this.mask && typeof e.session.cwd === 'string' ? asText(this.masked(e.session.cwd)) : e.session.cwd;
    return baseName(cwd) || this.shownProjectDir(e).replace(/^-+/, '');
  }
  /** The transcript's path, as it is shown. */
  fileOf(e) {
    return this.mask ? path.join(path.dirname(path.dirname(e.file)), this.shownProjectDir(e), path.basename(e.file)) : e.file;
  }

  // ── discovery ─────────────────────────────────────────────────────────────────────────────────
  /**
   * Reads sessions/<pid>.json. `alive` is true/false when the pid can be checked here, null when it cannot.
   * `checked` is false on a live entry whose pid answers while nothing ties it to the session: no
   * start time to compare (no /proc, or a registry file without procStart), so a reused pid looks the same.
   * `liveSince` is when the oldest live process of the session started (0 when one of them does not say).
   */
  readRegistry() {
    this.registry.clear();
    this.registryRoots.clear();
    const rank = (r) => (r.alive === true ? (r.checked ? 3 : 2) : r.alive === null ? 1 : 0);
    let up = null;
    try { up = typeof this.uptime === 'function' ? num(this.uptime()) : null; } catch { /* a platform that cannot say: then nothing is ruled out by it */ }
    const bootedAt = up === null ? null : this.now() - up * 1000;
    for (const root of this.roots) {
      const dir = path.join(root, 'sessions');
      if (!fs.existsSync(dir)) continue;
      // A root is checkable only if all of it was read: a folder that does not list, or an entry that does not read as
      // one (torn mid-write, in a form not seen here, or not readable by this process), may be a running session's own,
      // and then a missing entry proves nothing gone. An entry listed and then gone before it is read (ENOENT) is a
      // session that just ended and removed it: that is a missing entry like any other, not one that did not read.
      let listed;
      try { listed = fs.readdirSync(dir, { withFileTypes: true }); } catch { this.registryRoots.set(root, false); continue; }
      let checkableRoot = true;
      for (const d of listed) {
        if (!d.name.endsWith('.json')) continue;
        let text;
        try { text = fs.readFileSync(path.join(dir, d.name), 'utf8'); } catch (err) { if (err?.code !== 'ENOENT') checkableRoot = false; continue; }
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* torn mid-write: read below as an entry that does not read */ }
        const r = obj(parsed);
        if (typeof r.sessionId !== 'string' || !r.sessionId) { checkableRoot = false; continue; }
        const pid = Number.isInteger(r.pid) && r.pid > 0 ? r.pid : null;
        // An entry from another pid namespace cannot be checked here. Where this process has no
        // namespace to compare (no /proc: Windows, macOS), any entry written inside Linux is one of those.
        const domain = asText(r.pidDomain);
        const foreign = !!domain && (this.namespace ? !domain.endsWith(this.namespace) : domain.startsWith('linux:'));
        const startedAt = num(r.startedAt) ?? 0;
        let alive = null;
        let checked = true;
        // No pid to check (none, or not written as a number) is an entry that cannot be checked, like a foreign one.
        if (foreign || pid === null) checkableRoot = false;
        else {
          alive = this.isAlive(pid);
          const started = alive && r.procStart != null ? this.procStartOf(pid) : null;
          if (started != null && String(started) !== asText(r.procStart)) alive = false;   // the pid was reused by another process
          else if (alive && started == null && bootedAt !== null) {
            // The pid answers, but is it the session? A process that started before the machine did is not running any more…
            if (startedAt > 0 && startedAt < bootedAt - BOOT_SLACK_MS) alive = false;
            else checked = false;                                                           // …and otherwise nobody can tell
          }
        }
        // `cwd`: the folder the process runs in, as written (GROUND-TRUTH §2, the registry) — never shown, only the folder
        // Claude Code's project settings are asked of (autoContinueOf, D87); a path longer than any folder is no folder.
        const cwd = typeof r.cwd === 'string' && r.cwd && r.cwd.length <= REGISTRY_CWD_MAX ? r.cwd : null;
        // `version`: the Claude Code the process runs (GROUND-TRUTH §1, the registry) — what a wake is judged by (D93).
        const entry = { pid, status: this.kept(r.status) || null, waitingFor: this.kept(r.waitingFor) || null, name: r.nameSource === 'derived' ? null : (this.shown(r.name) || null), kind: this.kept(r.kind) || null, alive, checked, startedAt, updatedAt: num(r.statusUpdatedAt) ?? num(r.updatedAt), liveSince: alive === true ? startedAt : null, cwd, version: this.kept(r.version, 40) || null };
        const prev = this.registry.get(r.sessionId);
        const kept = !prev || rank(entry) > rank(prev) || (rank(entry) === rank(prev) && entry.startedAt > prev.startedAt) ? entry : prev;
        // More than one live process can hold a session (a second `--resume` while the first still runs).
        // What one of them launched in the background is owned while it lives: the oldest start counts.
        if (prev?.liveSince != null && entry.liveSince != null) kept.liveSince = Math.min(prev.liveSince, entry.liveSince);
        this.registry.set(r.sessionId, kept);
      }
      this.registryRoots.set(root, checkableRoot);
    }
  }

  discover() {
    const cutoff = this.now() - this.recentMs;
    for (const root of this.roots) {
      for (const proj of listDir(path.join(root, 'projects'))) {
        if (!proj.isDirectory() || (this.projects && !this.projects(proj.name))) continue;
        const dir = path.join(root, 'projects', proj.name);
        for (const f of listDir(dir)) {
          if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
          const id = f.name.slice(0, -6);
          const file = path.join(dir, f.name);
          const known = this.entries.get(id);
          if (known?.file === file) continue;
          let st;
          try { st = fs.statSync(file); } catch { continue; }
          // The same id in two project folders: a session restarted in another directory starts a new file there and
          // leaves the old one (GROUND-TRUTH §2). The file written last is the session as it is now.
          if (known && !(st.mtimeMs > mtimeOf(known.file))) continue;
          const stub = st.mtimeMs < cutoff && this.registry.get(id)?.alive !== true;
          this.entries.set(id, {
            id, root, projectDir: proj.name, file, dir: path.join(dir, id), tail: new Tail(file), stub, fresh: true,
            session: createSession({ id, file, project: proj.name, mask: this.sessionMask }), agents: new Map(), tasks: null,
            runs: this.runFiles(path.join(dir, id)),
            hook: newHook(), events: null, seen: 0, sig: '', mtime: st.mtimeMs, size: st.size,
            intake: null, intakeStamp: null, intakeRead: false,   // what the status line last reported (src/store/intake.js)
            prompted: 0,          // how many of the session's human prompts the desk has been shown (see observePrompts)
            error: null,          // why the last refresh of this entry failed, if it did
            failedAt: 0,          // when it did: an entry with an error is retried at most once every RETRY_MS
          });
        }
      }
    }
  }

  /**
   * Reads what is new in a session's files: its transcript, its subagents', its workflow runs', its tasks, its telemetry.
   * `hot`: a hot tick's look (D68). It reads again only the subagents that may still write — not done, or of a
   * workflow run still open, which can start more — and leaves the finished ones to the full look every tenth tick, as a
   * cold session's are left (agentsMoved). It also leaves a settled workflow run (D109): one whose run record
   * this index read on an earlier look and that no launch still holds open. Claude Code writes the record only when the
   * run ends (GROUND-TRUTH §1), so nothing more is added to it; a run resumed under the same id is launched again, and
   * its open launch makes it unsettled. Its folder is not listed and its record and journal are not looked at, and the
   * full look reads them as before: a file written into it late shows at the next full look.
   */
  async refreshEntry(e, { hot = false } = {}) {
    if (e.stub) return;
    e.fresh = false;
    await e.tail.readNew((text, n) => { try { ingestLine(e.session, text, n); } finally { this.noteEnds(e, n); } }, () => { e.session = createSession({ id: e.id, file: e.file, project: e.projectDir, mask: this.sessionMask }); });
    e.mtime = e.tail.mtime; e.size = e.tail.size;
    // A subagent transcript that cannot be read costs that subagent, not the rest of this refresh.
    let failure = null;
    const now = this.now();
    let open = null;
    let settled = () => false;
    if (hot) {
      const recorded = e.runs.recorded();
      const launched = new Set(e.session.background.filter((b) => b.endTs === null && b.runId !== null).map((b) => b.runId));
      open = new Set([...launched].filter((id) => !recorded.has(id)));
      settled = (written) => { const id = this.sealed(written); return recorded.has(id) && !launched.has(id); };
    }
    // A subagent is kept under its id as it is shown: as written, or — masked, where its file's name holds a secret — its
    // stand-in, under which its row and the export name it too. `written` is what it is matched with the session's records
    // by, as unmasked. The workflow run it belongs to is named the way the session's record of the run is.
    for (const { agentId: written, file, workflow } of agentFiles(e.dir, settled)) {
      const agentId = this.sealed(written);
      let a = e.agents.get(agentId);
      if (a && hot && agentState(a.session, now) === 'completed' && !(a.workflow !== null && open.has(a.workflow))) continue;
      if (!a) {
        a = { agentId, written, file, workflow: workflow === null ? null : this.sealed(workflow), tail: new Tail(file), meta: null, session: createSession({ id: e.id, file, project: e.projectDir, agent: { agentId }, mask: this.sessionMask }) };
        e.agents.set(agentId, a);
      }
      a.meta ??= readMeta(readJson(a.file.replace(/\.jsonl$/, '.meta.json')), (v) => this.shown(v), (v, max) => this.kept(v, max));
      if (a.meta) a.session.agent = { agentId, ...a.meta };
      try {
        await a.tail.readNew((text, n) => ingestLine(a.session, text, n), () => { a.session = createSession({ id: e.id, file: a.file, project: e.projectDir, agent: { agentId, ...a.meta }, mask: this.sessionMask }); });
      } catch (err) { failure ??= err; }
    }
    // The workflow runs' records and journals: what ended a run, and the agents of one that is still going.
    try { await e.runs.refresh({ settled }); } catch (err) { failure ??= err; }
    const tasks = listDir(path.join(e.root, 'tasks', e.id)).filter((d) => /^\d+\.json$/.test(d.name))
      .map((d) => readJson(path.join(e.root, 'tasks', e.id, d.name))).filter(isObj)
      .map((t) => ({ id: this.kept(t.id), subject: this.shown(t.subject), activeForm: this.shown(t.activeForm) || null, status: this.kept(t.status) || 'pending', blockedBy: Array.isArray(t.blockedBy) ? t.blockedBy.map((b) => this.kept(b)).filter(Boolean) : [] }))
      .sort((a, b) => Number(a.id) - Number(b.id));
    e.tasks = tasks.length ? tasks : null;
    try {
      const first = !e.events;
      e.events ??= new Tail(this.state.eventsFile(e.id));
      await e.events.readNew((text) => { try { foldHookEvent(e.hook, JSON.parse(text), (v) => this.shown(v), (v) => this.sealed(v)); } catch { /* skip a torn line */ } }, () => { e.hook = newHook(); e.answersRead = 0; });
      // The Answered lines already in the file when this tower first reads it are an earlier run's, whenever that read
      // comes — a session found after the first scan, an archived one resumed: only noted (noteAnswers, D92). A line
      // this run's hooks write comes after it: a hook files its request first, and the tower reads the session then.
      if (first) e.answersRead = e.hook.answeredN;
      e.seen = num(this.state.seen(e.id)) ?? 0;
    } catch { /* an id that is not safe as a file name simply has no tower-side state */ }
    if (e.session.deliveredDirectives.size) this.desk.observeDelivered(e.id, e.session.deliveredDirectives);
    this.observePrompts(e);
    if (failure) throw failure;
  }

  /**
   * Hands the desk the human prompts it has not been shown yet (a copied item is delivered when its text comes back
   * as one, D35). A desk without this method is not asked. The newest PROMPTS_OBSERVED at most.
   */
  observePrompts(e) {
    const intents = e.session.intents;
    if (e.prompted > intents.length) e.prompted = 0;                   // the transcript was read again from the start
    if (e.prompted === intents.length || typeof this.desk.observePrompts !== 'function') { e.prompted = intents.length; return; }
    // A woken turn's words are no intent of the human's (normalize marks them, I6): the chain counts from the human's last one.
    const fresh = intents.slice(Math.max(e.prompted, intents.length - PROMPTS_OBSERVED)).map((i) => ({ text: i.text, ts: i.ts }));
    e.prompted = intents.length;
    if (!fresh.length) return;
    try { this.desk.observePrompts(e.id, fresh); } catch { /* the desk's own failure is its own: reading goes on */ }
  }

  /** When this session's subagents last wrote, by their records and by their files (never later than now). */
  agentActivity(e, now) {
    let latest = 0;
    for (const a of e.agents.values()) {
      for (const t of [a.session.lastTs ?? 0, a.tail.mtime]) if (t <= now && t > latest) latest = t;
    }
    return latest;
  }

  /**
   * Has a subagent that was still at work when this session was last read written since? One stat
   * each. A workflow run also starts subagents no record of the session announces, so while one is
   * open its directory is listed for transcripts not seen yet.
   */
  agentsMoved(e, now) {
    for (const a of e.agents.values()) {
      if (agentState(a.session, now) === 'completed') continue;
      try { const st = fs.statSync(a.file); if (st.size !== a.tail.size || st.mtimeMs !== a.tail.mtime) return true; } catch { /* gone: nothing to read */ }
    }
    // A run its record has closed starts nothing more.
    const recorded = e.runs.recorded();
    return e.session.background.some((b) => b.endTs === null && !recorded.has(b.runId)) && agentFiles(e.dir).some((f) => !e.agents.has(this.sealed(f.agentId)));
  }

  /**
   * Has the session's tower-side events file changed since it was last read? Asked of a cold session only where a hook's
   * report can still change what it shows (reportsMatter): one stat for such a session, none for any other (D86).
   * Claude Code's quota notice comes at the reset of a usage limit, after a quiet wait longer than HOT_MS; an MCP
   * server's dialog or an interrupt can come after a long quiet tool, and a subagent's permission prompt or its MCP
   * server's dialog while the subagent or background work is still at it, though the main turn is long over — each with
   * nothing new in the main transcript. So can the report that ends a stop's turn (D85).
   */
  eventsMoved(e, now) {
    if (!e.events || !this.reportsMatter(e, now)) return false;
    try { const st = fs.statSync(e.events.file); return st.size !== e.events.size || st.mtimeMs !== e.events.mtime; } catch { return false; }
  }

  /**
   * Whether a report of the session's hooks can change what it shows (D86), as cheaply as the session model tells it: its
   * process is not known gone, and it has a usage-limit stop whose wait is not over — the stop src/core/status.js reads,
   * until it rests twelve hours after the reset (rate_limited, resuming, limit_lifted: a quota notice, D87) — or an open
   * tail of a turn (the tail status.js reads, within the blocked window: interrupted, maybe_blocked, an MCP dialog), or an
   * MCP dialog open, or work a subagent still does (written within the parking threshold) or the background still does
   * (launched within it) — a subagent's permission prompt or MCP dialog — or a stop that is live or still awaited (D85).
   */
  reportsMatter(e, now) {
    if (this.aliveOf(e) === false) return false;
    const s = e.session;
    const last = s.last ?? {};
    const limit = last.kind === 'assistant' && last.rateLimited === true && s.rateLimit ? s.rateLimit : null;
    if (limit && now - Math.max(s.lastTs ?? 0, Number.isFinite(limit.resetsAt) ? limit.resetsAt : 0) < TIMING.parkMs) return true;
    if (tailOpenOf(s) && now - (s.lastTs ?? 0) < TIMING.blockedMs) return true;
    if (this.openElicit(e) !== null) return true;
    // A subagent's permission prompt or its MCP server's dialog comes on this session's events with nothing new in the main
    // transcript, whose turn may be long over (D86): watched while a subagent is not done (the ones agentsMoved() looks
    // at) and has written within the parking threshold, or background work is open as status.js counts it with no live
    // process to ask (backgroundOpen: launched within the parking threshold). A subagent asks as it goes, right after its
    // last record, so the bound loses no prompt — and a crashed session whose subagent never finished costs no events stat
    // after it. Its own transcript is still stat'ed on every full scan (agentsMoved, which no bound may take: a subagent's
    // tool can run longer than twelve hours and then write), so what it writes later is read. Its last activity is its
    // records' time, the file's only where no record carries one (as status.js reads the main transcript). A session with
    // a live registry entry is hot and never asked this.
    const quietSince = (a) => a.session.lastTs ?? a.tail.mtime ?? 0;
    for (const a of e.agents.values()) if (agentState(a.session, now) !== 'completed' && now - quietSince(a) < TIMING.parkMs) return true;
    const open = (b) => b.endTs === null && backgroundOpen(b.startTs, { now });
    if (s.background.some(open) || s.agents.some((a) => a.background === true && open(a))) return true;
    const stop = typeof this.desk.stopOf === 'function' ? this.desk.stopOf(e.id) : null;
    return !!stop && (stop.status === 'armed' || stop.status === 'applied' || this.awaiting(e));
  }

  /**
   * refreshEntry() for callers that have other sessions to think of: a failure is recorded on the
   * entry — and cleared by the next refresh that works — instead of ending the scan for everyone.
   */
  async refresh(e, { hot = false } = {}) {
    try { await this.refreshEntry(e, { hot }); e.error = null; } catch (err) { e.error = messageOf(err); e.failedAt = this.now(); }
  }

  /**
   * Everything about an entry that a view shows, folded into one string: when it changes, the entry
   * changed. What the desk hands back is read as loosely as a file would be — a directive restored
   * from a journal need not have a status.
   */
  signature(e) {
    const r = this.registry.get(e.id);
    const agents = [...e.agents.values()].reduce((a, x) => a + x.session.rev, 0);
    const tasks = (e.tasks ?? []).map((t) => t.status).join('');
    const listed = this.desk.listDirectives(e.id);
    const directives = (Array.isArray(listed) ? listed : []).map((d) => asText(obj(d).status)[0] ?? '-').join('');
    const pin = obj(this.desk.northStar(e.id));
    // With no entry of its own, a session's alive (aliveOf) turns from false to null when its root comes to hold what
    // cannot be checked here — another pid namespace's entry, one that does not read — and back when that goes: the
    // direction in which a view left behind would call a running session closed (H7). A registry folder that appears
    // only tells more (null to false; the view catches up at the session's next change), and Claude Code does not
    // remove it.
    const unchecked = !r && this.registryRoots.get(e.root) === false;
    // What the tower's own lines fold (SYNTHETIC_EVENTS: not counted in hook.count) enters here by itself: a Stopped
    // line moves stoppedAt and may close a permission prompt. The desk's stop, and what the index sees of it, too (D85).
    const gave = typeof this.desk.lastGaveBack === 'function' ? this.desk.lastGaveBack(e.id) ?? '' : '';
    return [e.session.rev, agents, r?.status, r?.alive, unchecked, r?.checked, r?.updatedAt, e.hook.count, tasks, num(this.desk.approvalsFor(e.id)) ?? 0, e.seen, num(pin.updatedAt) ?? '', pin.confirmed === true, directives, e.stub, e.error, e.runs.signature(), e.intakeStamp ?? '',
      e.hook.stoppedAt ?? '', e.hook.permissionSince ?? '', gave, this.stopSignature(e), e.appliedN ?? 0, e.hook.answeredN, e.hook.northStarN,
      // The desk's wake for it (D93): armed, closed, its window or its polls gone quiet — never a poll (review-wake 15).
      typeof this.desk.wakeSignature === 'function' ? this.desk.wakeSignature(e.id) : ''].join('|');
  }

  /** The desk's stop for this session as a view shows it, folded into a word for signature(). */
  stopSignature(e) {
    const s = typeof this.desk.stopOf === 'function' ? obj(this.desk.stopOf(e.id)) : {};
    return s.id ? [s.id, s.status, s.appliedAt !== null, s.agentHits, s.seenAt !== null, this.unreached(e), this.awaiting(e)].join(',') : '';
  }

  /**
   * The model messages of the session's main transcript so far: one per call to the model, however many records it
   * was written in. Each tool batch is one, and so is a turn's last answer. Counted, not timed: the desk's clock and the
   * transcript's are never compared (D85 unreached).
   */
  batchesOf(e) { return num(e.session.usage?.messages) ?? 0; }

  /**
   * The hook points the session's main transcript shows passed so far: the model messages that held a call Centaur's
   * PreToolUse hook runs for (src/core/hookpoints.js, counted by the session model). A read, an edit, a search or a file
   * write passes none (D85 → 보충, 0.5.3: no PostToolBatch). Counted, not timed, as batchesOf.
   */
  pointsOf(e) { return num(e.session.counts?.hookPoints) ?? 0; }

  /**
   * What the index tells the desk of a session a stop was asked for, and the marks unreached() counts from (D85): the
   * model messages there were when it first saw the stop armed, when it last saw it armed, and from when a hook took it
   * — as near as the index knows: when it last saw it armed before that, so that the calls between count as after —
   * and the hook points passed when it first saw it armed (pointsOf). While it is armed, a look that sees the main turn
   * at work (a call to the model since the last look, or a working status) tells the desk so (Desk.noteWorking): an armed
   * stop runs out only fifteen minutes after the session was last seen at work (D85 → 보충).
   * While a stop is live — or a hook's report ended one it took, unseen — a main turn shown at rest tells the desk the
   * turn is over (restSeen, C19), and seen as stopped only when the transcript shows at most one call to the model after
   * the hook took it: more, and the session went on — a report anyone could send applied it, or the session did not
   * honour it — so it ends unconfirmed and still not reached (review 2). The calls are counted from the take to the look
   * that sees the rest, whatever ended the stop meanwhile: any look that shows more than one marks the stop run-on for
   * good, so that a Stop report sent before the session runs on (anyone may send one, D16) cannot hide the calls after it.
   * Only a Stop or an interrupt leaves a stop to be seen (SEEN_ENDS), so a human's next turn counts only when its calls
   * come before the index's look — and then it says unconfirmed, never stopped. A live stop, armed or taken, ends at a
   * rest only once the rest has lasted STOP_REST_GRACE_MS: the turn's own Stop hook asks first. A call to the model while
   * it is armed is the main turn seen at work, which a prompt does not end (Desk.noteActive, review 3).
   * Called after each refresh of the entry and on every scan; it costs a status only while such a stop is there, and for
   * one already ended only while it could still be seen. `grace: false` (restSeenNow) skips the grace: for when the
   * turn's own Stop can no longer come first. @returns {boolean} whether the stop changed
   */
  noteStop(e, { grace = true } = {}) {
    const s = typeof this.desk.stopOf === 'function' ? this.desk.stopOf(e.id) : null;
    if (!s) return false;
    const live = s.status === 'armed' || s.status === 'applied';
    const unseen = s.status === 'ended' && s.appliedAt !== null && s.seenAt === null && SEEN_ENDS.has(s.endedBy);
    if (!live && !unseen) return false;
    const n = this.batchesOf(e);
    if (e.stopMark?.id !== s.id) e.stopMark = { id: s.id, armed: n, lastArmed: n, applied: null, ranOn: false, restAt: null, points: this.pointsOf(e) };
    const mark = e.stopMark;
    // A call to the model since the last look is work, whatever the status reads at this one.
    const called = s.status === 'armed' && n > mark.lastArmed;
    if (s.status === 'armed') {
      mark.lastArmed = n;
      if (n > mark.armed && s.activeSeen === false && typeof this.desk.noteActive === 'function') this.desk.noteActive(e.id);
    }
    if (s.appliedAt !== null && mark.applied === null) mark.applied = mark.lastArmed;
    const since = mark.applied === null ? 0 : n - mark.applied;
    // The session went on after a hook took the stop (D85, review 2): never to be seen, and it did not reach the session.
    if (since > 1) mark.ranOn = true;
    if (unseen && (mark.ranOn || !this.seeable(s))) return false;
    const status = this.mainStatus(e);
    // An armed stop does not run out while the session is seen at work (D85 → 보충): with a hook point only at a call our
    // PreToolUse runs for, a permission prompt or the turn's end, a long stretch of reads and edits passes none. The desk
    // counts its time from the last look that saw the main turn at work.
    if (s.status === 'armed' && (called || atWork(status)) && typeof this.desk.noteWorking === 'function') this.desk.noteWorking(e.id);
    if (!shownAtRest(status)) { mark.restAt = null; return false; }
    // A live stop, armed or taken, ends at a rest only once the rest has lasted (C19): the turn's own Stop hook asks
    // first, and finds the stop live (no now item, the turn-end item held). One a report ended is seen at once.
    if (live) {
      mark.restAt ??= this.now();
      if (grace && this.now() - mark.restAt < STOP_REST_GRACE_MS) return false;
    }
    return this.desk.restSeen(e.id, { seen: !mark.ranOn }) === true;
  }

  /**
   * An item a tool call of this session took (Desk.awaitsTurnOver, V1-1) waits for that call's result to show its marker,
   * however long the call takes. When the main turn has been shown at rest for STOP_REST_GRACE_MS since such an item
   * waits — a stop's rest, read by the same rule (shownAtRest) and with the same grace, so that a rest read for a moment
   * (a turn whose new records or busy registry are not seen yet) says nothing — the turn is over and the desk is told so
   * (Desk.noteTurnOver): with no marker seen soon after, the item goes back to the queue. Called after each refresh of the
   * entry, which has already handed the desk the markers it read; it costs a status only while such an item waits.
   * @returns {boolean} whether the desk marked one
   */
  noteHandedOver(e) {
    const desk = this.desk;
    if (desk.readOnly || typeof desk.awaitsTurnOver !== 'function' || !desk.awaitsTurnOver(e.id) || !this.atRest(e)) { e.handRestAt = null; return false; }
    e.handRestAt ??= this.now();
    // Each hand-over needs the rest seen 10 s after it: one taken while this rest went on is told only once the rest has
    // lasted that long past it (claimedBy), never by a clock that began before it.
    return this.now() - e.handRestAt >= STOP_REST_GRACE_MS && desk.noteTurnOver(e.id, { claimedBy: this.now() - STOP_REST_GRACE_MS }) === true;
  }

  /**
   * What the human's prompt asks of the session's stop when the main turn is shown at rest (src/server/routes/desk.js
   * hook.context step (0), D85, C19): noteStop's reading without the grace — the turn's own Stop has had its say by the
   * time the human types, so the race the grace guards is gone. Armed, the stop ends as a rest ends it (no hook took it);
   * taken by a hook, it ends seen unless the session ran on past the take (noteStop's ranOn); one a report ended is
   * seen on the same terms while it still could be (SEEN_WINDOW_MS). At work, nothing changes. The entry as last read:
   * the caller touches it first. @returns {boolean} whether the stop changed
   */
  restSeenNow(id) {
    const e = this.entries.get(id);
    return !!e && this.noteStop(e, { grace: false });
  }

  /** The entry's main status as it was last read, or null when it cannot be read. */
  mainStatus(e) {
    try { return inferStatus(e.session, this.statusCtx(e, this.agentRows(e))); } catch { return null; }
  }

  /** Whether the entry's main turn is shown at rest as it was last read (shownAtRest); no status is no rest. */
  atRest(e) { return shownAtRest(this.mainStatus(e)); }

  /**
   * Whether the session's main turn is shown at rest now, by the rule noteStop ends a stop by (shownAtRest: the human's
   * turn, or idle but not an open tail gone quiet) — the entry as last read: the caller touches it first. What the human's
   * prompt asks of a live stop (src/server/routes/desk.js hook.context, D85, C19): at rest, the turn the stop was asked
   * for is over, though its end never reached the tower (an Esc on a Claude Code without the Interrupt hook, a Stop report
   * lost), and it ends as that rest ends it (restSeenNow) — left armed it would cut the human's new turn. At work, the
   * prompt may be one Claude Code opened mid-turn, and step (0) leaves the stop to the turn's end the prompt reports.
   */
  mainAtRest(id) {
    const e = this.entries.get(id);
    return !!e && this.atRest(e);
  }

  /** Whether a stop a report ended could still be seen at rest: within SEEN_WINDOW_MS of its end. */
  seeable(s) { return this.now() - (s.endedAt ?? 0) < SEEN_WINDOW_MS; }

  /**
   * Whether a stop a hook took and a turn's reported end (SEEN_ENDS) ended is still awaited (D85): not yet seen at rest,
   * not seen to run on, and still in time to be. Until then the screens say it as taken; after, as unconfirmed (src/core/flow.js stopOutcome).
   */
  awaiting(e) {
    const s = typeof this.desk.stopOf === 'function' ? this.desk.stopOf(e.id) : null;
    if (!s || s.status !== 'ended' || s.appliedAt === null || s.seenAt !== null || !SEEN_ENDS.has(s.endedBy)) return false;
    const mark = e.stopMark;
    if (mark?.id === s.id && mark.ranOn === true) return false;
    return this.seeable(s);
  }

  /**
   * Whether a stop is not reaching the session. Armed: since the index first saw it armed, the main transcript shows two
   * more hook points passed (pointsOf: model messages that held a call our PreToolUse runs for) — one more may be the call
   * that was already on its way; a second means a hook point went by without taking the stop (its hooks are not asking
   * the tower). Reads, edits, searches and file writes pass no hook point, so however many of them come, they say nothing
   * of it (D85 → 보충). Taken by a hook — by a report that may be anyone's (D16) — the turn ends there, so two more calls
   * to the model of any kind say it did not. One that ended at a rest after the session went on so (noteStop) never
   * reached it, and still says so.
   */
  unreached(e) {
    const s = typeof this.desk.stopOf === 'function' ? this.desk.stopOf(e.id) : null;
    const mark = e.stopMark;
    if (!s || !mark || mark.id !== s.id) return false;
    if (s.status === 'ended') return mark.ranOn === true;
    if (s.status === 'armed') return this.pointsOf(e) - (mark.points ?? 0) >= 2;
    if (s.status !== 'applied') return false;
    return this.batchesOf(e) - (mark.applied ?? mark.lastArmed) >= 2;
  }

  /**
   * The detail's stop: the desk's last record for the session, with whether it is not reaching it and still awaited, and
   * what became of it (`outcome`, stopOutcome's reading of all that: the one every screen says, D46), or null.
   */
  stopDetail(e) {
    const s = typeof this.desk.stopOf === 'function' ? this.desk.stopOf(e.id) : null;
    if (!s) return null;
    const out = { ...s, unreached: this.unreached(e), awaiting: this.awaiting(e) };
    return { ...out, outcome: stopOutcome(out) };
  }

  /**
   * Whether the session waits on a prompt in its terminal — a permission prompt or an MCP server's input dialog the hooks
   * reported open. A stop asked for while such a prompt has been open for hours (maybe a session killed with it on
   * screen) ends at the next prompt (src/server/routes/stop.js, review 3); a long tool that only looks blocked does not.
   */
  dialogOpen(id) {
    const e = this.entries.get(id);
    return !!e && (this.openPermission(e) !== null || this.openElicit(e) !== null);
  }

  /**
   * What the index tells the desk of a session's answer requests, and what it judges of the hooks' answers (D91, D92):
   * - The session's moves after a request was filed (markAnswer), read in order: the first that reaches the request says
   *   how it ended. The session's end (SESSION_ENDS) reaches every request: it ended before an answer (`ended`). A move of
   *   its scope or an interrupt (MOVES_SCOPE, MOVES_ALL) reaches a permission check: answered elsewhere (`movedOn`). A
   *   question or a plan whose tool call has its result in the transcript was answered elsewhere too, whatever came after
   *   (`resolvedToolUseIds`). The desk settles them (settleElsewhere). Ordered, never timed: the desk's clock and the
   *   hooks' are not compared.
   * - Each Answered line read since the last look is judged once: one whose outcome wrote a decision into Claude Code's
   *   answer (APPLIED) is this tower's when the desk holds that request of this session, of that kind, decided so, and the
   *   line names this tower — its pid, port and address, and its nonce when the line has one. Then the request is `applied`
   *   (the ledger's "answered in the tower" says only that, D46). Otherwise the hook applied an answer this tower never gave,
   *   and the index raises `foreign_answer` (an 'alarm' event the door hears). A line already in the session's telemetry
   *   when the index first read it (refreshEntry), or read in the first scan, was written before this tower ran, and is
   *   only noted; so is every line while the tower does not know where it listens.
   * Cheap when nothing waits and no line is new. @returns {boolean} whether anything changed
   */
  noteAnswers(e) {
    let changed = false;
    const desk = this.desk;
    // (1) Answered elsewhere.
    if (typeof desk.settleElsewhere === 'function' && typeof desk.answeringFor === 'function' && desk.answeringFor(e.id)) {
      const waiting = desk.pendingApprovals().filter((a) => a.sessionId === e.id && ANSWER_KINDS.has(a.kind));
      const resolved = [];
      const movedOn = [];
      const ended = [];
      e.answerMarks ??= new Map();
      for (const a of waiting) {
        if (a.kind !== 'permission' && a.toolUseId && e.session.events.findLast((ev) => ev.k === 'U' && ev.id === a.toolUseId)?.done === true) { resolved.push(a.toolUseId); continue; }
        const mark = e.answerMarks.get(a.id);
        // A request the route did not mark at filing is marked at the first look: only what comes after counts.
        if (mark === undefined) { e.answerMarks.set(a.id, e.hook.moveN); continue; }
        const scope = a.agentId ? this.sealed(short(a.agentId)) || 'main' : 'main';
        const first = e.hook.moves.find((m) => m.n > mark && (m.kind === 'end' || (a.kind === 'permission' && (m.kind === 'all' || (m.kind === 'scope' && m.scope === scope)))));
        if (first?.kind === 'end') ended.push(a.id);
        else if (first) movedOn.push(a.id);
      }
      for (const id of e.answerMarks.keys()) if (!waiting.some((a) => a.id === id)) e.answerMarks.delete(id);
      if (resolved.length || movedOn.length || ended.length) changed = desk.settleElsewhere(e.id, { resolvedToolUseIds: resolved, movedOn, ended }).length > 0 || changed;
    }
    // (2) The hooks' own lines of what they applied.
    const lines = e.hook.answered;
    if (!lines.length || lines.at(-1).n <= (e.answersRead ?? 0)) return changed;
    const fresh = lines.filter((l) => l.n > (e.answersRead ?? 0));
    e.answersRead = lines.at(-1).n;
    const self = desk.self;
    if (!this.scanned || !self?.port) return changed;
    e.applied ??= new Set();
    e.alarmed ??= new Set();
    for (const l of fresh) {
      if (!APPLIED.has(l.outcome)) continue;
      const a = l.id ? desk.getApproval(l.id) : null;
      const ours = l.towerPid === self.pid && l.towerPort === self.port && reachedAt(l.towerHost) === reachedAt(self.host)
        && (l.towerNonce === null || l.towerNonce === desk.nonce);
      if (ours && a && a.sessionId === e.id && a.kind === l.kind && a.decision === l.outcome) {
        if (!e.applied.has(a.id)) { e.applied.add(a.id); e.appliedN = (e.appliedN ?? 0) + 1; changed = true; }
        if (e.applied.size > ANSWERED_KEEP) e.applied.delete(e.applied.values().next().value);
        continue;
      }
      // The line as written, but where the file put it: a line read again after its file was cut short is the same line.
      const key = JSON.stringify([l.id, l.kind, l.outcome, l.ts, l.towerPid, l.towerPort, l.towerHost, l.towerNonce]);
      if (e.alarmed.has(key)) continue;
      e.alarmed.add(key);
      if (e.alarmed.size > ANSWERED_KEEP) e.alarmed.delete(e.alarmed.values().next().value);
      this.emit('alarm', { what: 'foreign_answer', sessionId: e.id, kind: l.kind, outcome: l.outcome, id: l.id });
    }
    return changed;
  }

  /**
   * Marks where a waiting answer request was filed among the session's moves (S1; design-answer §5.1: a move after the
   * request). The route touched the session just before filing it, with nothing awaited between, so the moves read then
   * are the ones before the request, and one written after it settles it at the next look however soon that comes — not
   * only after the index's first look at the request. One the route did not mark is marked at that look (noteAnswers).
   */
  markAnswer(id, requestId) {
    const e = this.entries.get(id);
    if (!e || e.stub || typeof requestId !== 'string') return;
    (e.answerMarks ??= new Map()).set(requestId, e.hook.moveN);
  }

  /** Whether every prompt the session was given came from `claude -p` (D63): what an answer card says of a headless session. */
  headlessOf(id) { return this.entries.get(id)?.session.headless === true; }

  /**
   * The permission mode the session works under, as written ("default", "auto", …), or null where it is not known: the
   * last that was said of it. The transcript says it (session.js promptMode) at the human's prompt, and as a call of the
   * session's takes it into plan mode or the human approves its plan; the mode they pick at that approval or by a key is in
   * no record the session model reads, and the calls of the main turn the hooks wrote down since then say it. A line of
   * that same moment counts as after it, so that a loose mode which is known is shown — but not one of plan mode, which an
   * approval ended, nor, where the prompt has the word, one without a time. A plan line that came late does not hide the
   * mode of a call before it.
   * Where a key took the session into the plan that was approved, what is left until the next call is the mode from before
   * the plan, as the plan's card says it (priorModeOf) — but not the default one: the human may have approved it into a
   * loose mode, and that is not to be called the default.
   */
  modeOf(e) {
    const { promptMode, promptModeTs, planCallTs } = e.session;
    const since = planCallTs ?? promptModeTs ?? 0;
    const after = (told) => told && (told.word === 'plan' ? told.ts > since : told.ts >= since) && (planCallTs !== null || told.ts !== Infinity);
    const told = [e.hook.mode, e.hook.priorMode].find(after)?.word;
    if (told || planCallTs === null || promptMode === null || promptMode === 'plan') return told ?? promptMode;
    const before = this.priorModeOf(e.id) ?? promptMode;
    return before === 'default' ? null : before;
  }

  /**
   * The last permission mode the session's main turn ran under, other than plan mode, as far as the tower saw it: the hooks'
   * PreToolUse lines (`mode`) or the human's last prompt that named one (D91), whichever is later — at the same moment the
   * call's, which follows the prompt it answers. What a plan card says an approval may return to — the mode after an
   * approval on this path is not documented (review). A word, or null.
   */
  priorModeOf(id) {
    const e = this.entries.get(id);
    if (!e) return null;
    const called = e.hook.priorMode;
    const typed = MODE_WORD.test(e.session.lastPromptMode?.mode ?? '') ? e.session.lastPromptMode : null;
    return called && !(typed?.ts > called.ts) ? called.word : typed?.mode ?? null;
  }

  /**
   * Reads whatever changed on disk. `hotOnly` limits the work to sessions that moved recently.
   * A scan under way may have read a file before the caller changed it (or be a hot-only one), so a caller
   * who asks meanwhile gets the scan that follows it. Everyone who asks meanwhile shares that one, and it
   * is a full scan if any of them asked for one.
   * @returns {Promise<string[]>} ids of sessions whose visible state changed
   */
  async scan({ hotOnly = false } = {}) {
    if (this.scanning) {
      this.nextFull ||= !hotOnly;
      this.next ??= this.scanning.catch(() => {}).then(() => {
        const full = this.nextFull;
        this.next = null;
        this.nextFull = false;
        return this.scan({ hotOnly: !full });
      });
      return this.next;
    }
    this.scanning = (async () => {
      this.readRegistry();
      if (!hotOnly) this.discover();
      const now = this.now();
      const changed = [];
      // A waiter whose Claude Code now runs another session (/clear, /resume) is let go (review-wake 20): a session it
      // closed changes by its signature (the desk's wake), like any other.
      if (typeof this.desk.closeMovedWaiters === 'function' && !this.desk.readOnly) this.desk.closeMovedWaiters((pid) => this.pidOwner(pid));
      for (const e of this.entries.values()) {
        // Whatever goes wrong with one entry is that entry's: it is recorded there, and the scan goes on to the next session.
        try {
          if (await this.scanEntry(e, now, hotOnly)) changed.push(e.id);
        } catch (err) {
          e.error = messageOf(err);
          e.failedAt = now;
          const sig = `failed|${e.error}`;
          if (sig !== e.sig) { e.sig = sig; changed.push(e.id); }
        }
      }
      // The hooks' error log is the fleet's, and every row says whether it grew (hookErrorsGrew): when that changes,
      // every row changed. One stat a scan.
      const grew = this.hookErrorsGrew();
      if (grew !== this.hookErrorsSaid) {
        this.hookErrorsSaid = grew;
        for (const e of this.entries.values()) if (this.isRow(e) && !changed.includes(e.id)) changed.push(e.id);
      }
      if (!hotOnly) this.scanned = true;
      return changed.sort();
    })().finally(() => { this.scanning = null; });
    return this.scanning;
  }

  /** One entry's share of a scan. @returns {Promise<boolean>} whether its visible state changed */
  async scanEntry(e, now, hotOnly) {
    const mtime = e.mtime <= now ? e.mtime : 0;
    const live = this.registry.get(e.id)?.alive === true;
    // A foreground subagent writes to its own transcript: while it does, its session is as hot as it is.
    const hot = now - Math.max(mtime, e.session.lastTs ?? 0, this.agentActivity(e, now)) < HOT_MS || live || this.desk.approvalsFor(e.id) > 0;
    // An error is only cleared by a refresh that works, and a session at rest is never refreshed:
    // so one whose last refresh failed is tried again whatever its age, but not on every scan.
    const retry = e.error !== null && Math.abs(now - e.failedAt) >= RETRY_MS;
    if (hotOnly && !hot && !retry) return false;
    if (e.stub) {
      // Archived is decided when a session is discovered, but it is not for ever: a session that is
      // resumed — its process is back, or its transcript is no longer what it was — is a session again.
      let resumed = live;
      if (!resumed) { try { const st = fs.statSync(e.file); resumed = st.size !== e.size || st.mtimeMs !== e.mtime; } catch { resumed = false; } }
      if (resumed) e.stub = false;
    }
    let moved = hot || e.fresh || retry;
    if (!moved) {
      // A cold session costs one stat; it is re-read only if its transcript actually changed —
      // or that of a subagent which was still at work — or, for one a hook's report can still change, its events file.
      try { const st = fs.statSync(e.file); moved = st.size !== e.size || st.mtimeMs !== e.mtime; } catch { moved = false; }
      moved ||= this.agentsMoved(e, now);
      moved ||= this.eventsMoved(e, now);
    }
    if (moved) await this.refresh(e, { hot: hotOnly });
    // What the status line reports, for a live session one stat per scan (and once for any session): never a hook signal.
    if (live || !e.intakeRead) this.readIntakeOf(e);
    this.noteStop(e);
    this.noteHandedOver(e);
    this.noteAnswers(e);
    this.observeWake(e);
    const sig = this.signature(e);
    if (sig === e.sig) return false;
    e.sig = sig;
    return true;
  }

  /** Reads a session's intake again when its file changed since the last look (one stat otherwise). */
  readIntakeOf(e) {
    e.intakeRead = true;
    let stamp = null;
    try { stamp = this.state.stamp(e.id, 'intake'); } catch { stamp = null; }
    if (stamp === e.intakeStamp) return;
    e.intakeStamp = stamp;
    e.intake = stamp === null ? null : readIntake(this.state, e.id);
  }

  /**
   * A session's intake while it speaks for the session (intakeApplies): the session runs, its live process wrote the
   * intake (not one that ran before a resume), and no assistant record of its main transcript is more than the slack
   * later than the intake. Claude Code runs the status line after assistant messages, not for a tool result, a prompt,
   * an attachment or a system record (GROUND-TRUTH §5): those move the transcript and say nothing of the intake.
   * Otherwise null, and the transcript says what the context is.
   */
  liveIntake(e) {
    if (!e?.intake) return null;
    const now = this.now();
    const reg = this.registry.get(e.id);
    // The main transcript's last assistant record, by its own time (a time later than now is not held against it).
    const changedAt = e.session.lastAssistantTs ?? null;
    return intakeApplies(e.intake, { alive: reg?.alive === true, liveSince: reg?.liveSince ?? null, changedAt, now }) ? e.intake : null;
  }

  /** What the status line reports for a session that it still speaks for (liveIntake), checked, or null. For display only (D44). */
  intake(id) { return this.liveIntake(this.entries.get(id)); }

  /** What the status line last reported for a session, however old, or null: the account's rate limits (accountRate) and the last cost known. */
  lastIntake(id) { return this.entries.get(id)?.intake ?? null; }

  start(intervalMs = 1000) {
    if (this.timer) return;
    this.timer = setInterval(async () => {
      try {
        const all = await this.tick();
        if (all.length) this.emit('change', all);
      } catch (err) { this.emit('error', err); }
    }, intervalMs);
    this.timer.unref?.();
  }

  /**
   * One periodic look: the desk's sweep, then a hot scan, a full one every tenth tick. A tick that lands while a scan
   * runs skips its scan, since the next tick comes anyway: under a scan slower than the tick, the ticks do not queue
   * scans behind it. A full look it skipped is owed to the next tick that scans.
   * @returns {Promise<string[]>} ids of sessions whose visible state changed
   */
  async tick() {
    this.ticks += 1;
    const swept = this.desk.readOnly ? [] : this.desk.sweep();
    const told = [...swept, ...this.wakeMoved()];
    const full = this.ticks % 10 === 0 || this.fullOwed;
    if (this.scanning) {
      this.fullOwed = full;
      return [...new Set(told)];
    }
    this.fullOwed = false;
    const changed = await this.scan({ hotOnly: !full });
    return [...new Set([...told, ...changed])];
  }

  /**
   * Every row, when what the policy says of waking changed since the last look (D93): each row's wake reads it
   * (wakeState), so when the human turns waking on or off or changes its window or limit, a page that kept the old
   * reading would offer a wake the server refuses, or hide one it allows (review-wake 15, lesson 7). Told with the
   * sweep's, between scans: one stat of the policy file a tick (wakePolicy), which a scan does not pay (D86). The first
   * look only notes it: every row read until then read the policy as it is.
   * @returns {string[]}
   */
  wakeMoved() {
    const word = this.wakeWord();
    const before = this.wakeSaid;
    this.wakeSaid = word;
    if (before === null || word === before) return [];
    return [...this.entries.values()].filter((e) => this.isRow(e)).map((e) => e.id);
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  // ── views ─────────────────────────────────────────────────────────────────────────────────────
  /** The workflow subagents of a session, as jobsOf() reads them: what their own transcripts say. */
  workflowAgents(e, now) {
    const out = [];
    for (const a of e.agents.values()) {
      if (!a.workflow) continue;
      const s = a.session;
      const status = agentState(s, now);
      out.push({ agentId: a.agentId, workflow: a.workflow, label: a.meta?.description ?? '', phase: a.meta?.phase ?? null, status, model: s.model ?? a.meta?.model ?? null,
        startTs: s.firstTs, endTs: status === 'completed' ? s.lastTs : null, tools: s.counts.tools, tokens: s.usage.context, lastTool: lastToolOf(s), said: s.lastText ? headline(s.lastText.text, 140) : null });
    }
    return out;
  }

  /**
   * The session's process as jobs.js and outcome.js ask after it: whether the registry says it lives, and if so since when.
   * @returns {{alive:boolean, liveSince:number|null}}
   */
  liveOf(id) {
    const reg = this.registry.get(id);
    const alive = reg?.alive === true;
    return { alive, liveSince: alive ? reg.liveSince : null };
  }

  /** The session's background work (src/core/jobs.js): its runs, shells and monitors, each with its basis. */
  jobsFor(e) {
    const now = this.now();
    return jobsOf({ session: e.session, runs: e.runs.list(), agents: this.workflowAgents(e, now), now, ...this.liveOf(e.id) });
  }

  /**
   * How long the output of each open (running or unknown) background shell is now, in bytes (`outputBytes`, null where it
   * cannot be told), for the newest OUTPUTS_SIZED: the file grows with nothing new in the transcript, and the page reads
   * the Jobs tab again when its size moves (src/core/flow.js jobHead). The disk is asked for the size, never for the
   * contents, only where outputOf() allows (never a path spelled as a network or device path), and only inside the
   * tower's own temp directory (tempDirs()): nobody asked for this, so a path the transcript chose elsewhere (an autofs
   * "/net/host/…" that a lookup would mount) is never handed to the disk. There the size stays null.
   */
  async sizeOutputs(id, jobs) {
    const open = (Array.isArray(jobs?.shells) ? jobs.shells : []).filter((sh) => sh.status === 'running' || sh.status === 'unknown').slice(-OUTPUTS_SIZED);
    if (!open.length) return jobs;
    const { win } = envOf();
    const temp = await tempDirs();
    await Promise.all(open.map(async (sh) => {
      const at = outputOf({ id, jobs }, sh.taskId);
      sh.outputBytes = at.tasksDir && insideDir(at.tasksDir, temp, { win }) ? await outputBytes(at.tasksDir, sh.taskId) : null;
    }));
    return jobs;
  }

  /**
   * Whether the session's process runs, as the registry read here tells it (D84, D93). True for a live entry. False
   * where it proves the process gone: an entry whose pid is dead or reused, or no entry in a registry every entry of
   * which can be checked from this process. Null where it cannot tell: an entry from another pid namespace (or written
   * inside Linux and read where there is no namespace to compare) or with no pid to check, no entry in a root that holds
   * such entries or an entry that does not read (torn, or in a form not seen here), a registry folder that does not
   * list, or no registry at all. The status reads the same answer (statusCtx): a row's alive and its status never
   * disagree on whether the process is gone. signature() carries its turn from false to null and back (see there).
   * @returns {true|false|null}
   */
  aliveOf(e) {
    const reg = this.registry.get(e.id);
    if (reg) return reg.alive === true ? true : reg.alive === false ? false : null;
    // "No live entry" proves the process is gone only where pids can be checked from this process.
    return this.registryRoots.get(e.root) === true ? false : null;
  }

  statusCtx(e, agentRows, jobs = this.jobsFor(e)) {
    const now = this.now();
    const reg = this.registry.get(e.id);
    const known = this.aliveOf(e);
    const alive = known === true;
    const open = (startTs) => backgroundOpen(startTs, { now, alive, startedAt: alive ? reg.liveSince : null });
    // A container restart takes with it whatever was launched before it and has not reported back (GROUND-TRUTH §2).
    const restart = e.session.restart;
    const lost = (a) => !!restart && typeof a.line === 'number' && a.line < restart.l;
    // Background work counts while its transcript moves. One that has gone quiet — or has no transcript
    // here at all — has not thereby finished: it counts until its notice arrives, for as long as backgroundOpen() allows.
    // Each row carries what this found (atWork), so every count (agentCounts) counts what makes the session work; a quiet
    // one is not open once the session's process is gone, as inferStatus() reads it.
    const gone = !!(e.hook.endedAt && e.hook.endedAt >= (e.session.lastTs ?? 0)) || known === false;
    for (const a of agentRows) {
      a.atWork = agentAtWork(a, { open: (t) => !gone && open(t), lost });
      // A row says what the counts count: "running" with no transcript of its own is what the launch said, and once nothing
      // vouches for it (no notice, no live process, or launched before a restart) nobody can say it runs (D37: unknown).
      if (a.status === 'running' && !a.atWork) a.status = 'unknown';
    }
    const agentsOpen = agentRows.filter((a) => a.background && a.atWork).length;
    // A workflow run counts while it is running by its own evidence or by the live process that launched it (D37):
    // one whose record or notice closed it, or that nobody can say is still running ("unknown"), does not.
    const tasksOpen = jobs.runs.filter((r) => r.status === 'running').length;
    // The subagents this session is waiting for right now: those of its pending Agent calls (a
    // transcript that does not say which call started it counts, unless it belongs to a workflow run).
    let agentTs = 0;
    for (const a of e.agents.values()) {
      if (a.workflow || (a.meta?.toolUseId && !e.session.pending.has(a.meta.toolUseId)) || agentState(a.session, now) === 'completed') continue;
      agentTs = Math.max(agentTs, a.session.lastTs ?? 0);
    }
    // The gate's requests only: an answer request (D91) is the question, plan or permission prompt the session shows, held
    // at the band, which the transcript and the hooks' lines already say — the band's, not the gate's approval (C4).
    const approvals = this.gateRequestsFor(e.id);
    return {
      now, mtime: e.mtime <= now ? e.mtime : 0,
      registry: alive ? { alive: true, status: reg.status, waitingFor: reg.waitingFor, updatedAt: reg.updatedAt, checked: reg.checked !== false } : null,
      registryKnown: known === false,
      // The observation hooks, folded (D86): an MCP server's request for input, Claude Code's own wait for a usage limit,
      // the main turn interrupted.
      hook: { permissionSince: this.openPermission(e), endedAt: e.hook.endedAt, elicitSince: this.openElicit(e), quota: e.hook.quota, interruptedAt: e.hook.interruptedAt }, seenTs: e.seen, approvals,
      autoContinue: this.autoContinueOf(e),
      // The session waits for its approval request since the request was made: a subagent's command can be gated while
      // the main transcript has been quiet for an hour. Asked of the desk only while one waits.
      approvalSince: approvals > 0 ? this.approvalSince(e.id) : null,
      backgroundRunning: agentsOpen + tasksOpen, agentTs,
      context: this.knownContext(e),
    };
  }

  /**
   * Whether the session continues by itself once a usage limit lifts (D87): asked only of a session whose last turn a
   * usage limit stopped — the stop src/core/status.js reads — and whose process is not known gone; for any other the
   * answer is of no use, so it is not known (null) and no settings file is read for it. Never a headless one; not known
   * for one not started at a terminal (`claude -p` aside: the desktop app, the remote) or when no setting reader was
   * given; else what its settings say, for where it runs. Shown and inferred from only (§6 of the design: the result is
   * an estimate).
   * @returns {true|false|null}
   */
  autoContinueOf(e) {
    const s = e.session;
    if (!(s.last?.kind === 'assistant' && s.last.rateLimited === true && s.rateLimit)) return null;
    if (s.headless === true) return false;
    // A process known gone continues nothing (status.js reads no `auto` then): no settings file is read for it either.
    if (this.aliveOf(e) === false || (e.hook.endedAt && e.hook.endedAt >= (s.lastTs ?? 0))) return null;
    if (s.entrypoint !== 'cli' || !this.autoContinue) return null;
    // Claude Code reads a project's settings from the folder it started in. A `cd` in the session moves the folder its
    // later records carry (cwdNow), not that one: the running process's own folder where its live registry entry says
    // it (a session resumed from another folder runs there), else where the session started. Its user settings are those
    // of the config folder it ran with: the root it was found under (another account's, with --root: D64).
    const reg = this.registry.get(e.id);
    const where = (reg?.alive === true ? reg.cwd : null) ?? s.cwd ?? s.cwdNow ?? null;
    try {
      const v = this.autoContinue(where, e.root);
      return v === true || v === false ? v : null;
    } catch { return null; }
  }

  /**
   * How many of the gate's approval requests wait for this session: what the status reads as its approval (statusCtx). An
   * answer request (D91) is not counted: it is what the session's terminal would ask, and the status says that (C4).
   */
  gateRequestsFor(id) {
    const all = this.desk.approvalsFor(id);
    if (!(all > 0) || typeof this.desk.pendingApprovals !== 'function') return all;
    const pending = this.desk.pendingApprovals();
    return all - (Array.isArray(pending) ? pending : []).filter((a) => obj(a).sessionId === id && ANSWER_KINDS.has(a.kind)).length;
  }

  /** When the oldest of the session's waiting gate requests was made (the desk holds `requestedAt`), or null. */
  approvalSince(id) {
    let oldest = null;
    const pending = this.desk.pendingApprovals();
    for (const a of Array.isArray(pending) ? pending : []) {
      const at = obj(a).sessionId === id && !ANSWER_KINDS.has(a.kind) ? num(a.requestedAt) : null;
      if (at !== null && (oldest === null || at < oldest)) oldest = at;
    }
    return oldest;
  }

  /**
   * What is known of the session's context beside its transcript, for contextInfo(): the window the status line
   * reported, with the percentage Claude Code measured of it, while the status line speaks for the session (liveIntake).
   * Otherwise contextInfo guesses the window: no hook event carries one, and telemetry decides nothing (D16). The
   * attention and the row both read the context through this, so the context signal and the figure shown are one (D46).
   */
  knownContext(e) {
    const intake = this.liveIntake(e);
    if (intake?.context.window) return { window: intake.context.window, usedPct: intake.context.usedPct };
    return {};
  }

  /**
   * The oldest permission prompt a hook reported that is still open. The hook normally reports the
   * answer too; when it could not (the session was killed, the hook events stopped) the prompt is
   * dropped once the transcript it opened in — the session's, or a subagent's — shows it answered.
   */
  openPermission(e) {
    let oldest = null;
    for (const { ts, scope } of e.hook.perms.values()) {
      const where = scope === 'main' ? e.session : e.agents.get(scope)?.session;
      if (where && promptAnswered(where, ts)) continue;
      if (oldest === null || ts < oldest) oldest = ts;
    }
    return oldest;
  }

  /**
   * The oldest MCP input dialog a hook reported open that is still open (D86). Its close notifications are document grade
   * and no tool batch's end closes one any more (0.5.3), so as with a permission prompt (openPermission) a dialog is
   * dropped once the transcript of the scope it opened in — the session's, or a subagent's — shows the conversation went
   * on after it (promptAnswered: written on, and no call issued before it still waiting).
   */
  openElicit(e) {
    let oldest = null;
    for (const [scope, ts] of e.hook.elicit) {
      const where = scope === 'main' ? e.session : e.agents.get(scope)?.session;
      if (where && promptAnswered(where, ts)) continue;
      if (oldest === null || ts < oldest) oldest = ts;
    }
    return oldest;
  }

  /**
   * What this session's subagents changed and ran in the session's own tree. Their transcripts are
   * separate files, so the session's own record does not show it — and a check proves nothing about
   * a file a subagent rewrote afterwards. A subagent that works on another checkout says nothing
   * about this one: its passing test has not checked the edits made here.
   *
   * Each subagent's part (agentWork) is kept on the entry, and read again only once what it is read from has moved: that
   * subagent, the worktree its meta names, the directories the session calls its own, or the worktrees and scratch folders
   * it has stood in (stoodApart, worked out once for them all). A line the session writes from where it stood reads none of
   * them again, however many there are. What the subagent changed stands longer, over every line of its own that changes no
   * file (its `changesRev`): then only its commands are read again.
   * @returns {null|{changes:(number|null)[], runs:object[], sent:object[], touched:object[], last:object[], stood:string}} null
   *   for a session with no subagent; the parts one after another, so `touched` is not in order of time · stood: stoodApart's key
   */
  delegatedWork(e) {
    if (!e.agents.size) { e.parts = null; return null; }
    const work = { changes: [], runs: [], sent: [], touched: [], last: [] };
    const parts = new Map();             // a new one each pass: a subagent that is gone leaves with the old one
    const placed = new Map();
    const stood = stoodApart(e.session);
    for (const a of e.agents.values()) {
      const { rev, changesRev } = a.session;
      const of = [a.session, changesRev, a.meta?.worktree ?? null, e.session.cwd, e.session.cwdNow, stood.key];     // what its changes are read from
      let part = e.parts?.get(a.agentId);
      const stands = !!part && part.of.every((x, i) => x === of[i]);
      if (!stands || part.rev !== rev) { part = { of, rev, ...this.agentWork(e.session, a, { placed, stood }, stands ? part : null) }; this.builds.parts += 1; }
      parts.set(a.agentId, part);
      for (const list of Object.keys(work)) for (const x of part[list]) work[list].push(x);
    }
    e.parts = parts;
    return { ...work, stood: stood.key };
  }

  /**
   * One subagent's part of delegatedWork().
   * `changes` and `runs` are the evidence's: chosen by where the subagent stood. `touched` is what a count of files is
   * made of (changedFilesOf): chosen by where the file is. A file in the session's own tree is the session's wherever
   * the subagent stood; one outside it only where the subagent worked here — given no worktree of its own, and standing
   * in no other checkout and in no scratch directory beside the tree — and the file is no other checkout's. A scratch
   * file is none. A shell command that changes files, and was not denied, names none of them: it comes without a key,
   * from a subagent that worked here. `last` is when its transcript was last written, which its row does not say once
   * its notice came (afterDirectives reads it).
   *
   * Of what was changed (`changes`, `touched`), a worktree or a scratch folder the session has stood in is its own, though
   * it has left. Of a check (`runs`) only where it started and stands now are: one run in a worktree it has left has not
   * checked the tree it is in. The worktree a subagent was given stays that subagent's, though the session looked into it.
   * @param {object} session the session's model @param {{agentId:string, session:object, meta:object|null}} a
   * @param {object} pass what the subagents read in one pass share
   * @param {Map<string|null, {cwd:string|null, other:boolean, covers:boolean|null, files:Map<string, object>}>} pass.placed
   *   what each directory is to the session, and what the files named from it are
   * @param {ReturnType<typeof stoodApart>} pass.stood
   * @param {{changes:(number|null)[], touched:object[]}|null} kept its part as read before, where its changes still stand:
   *   they are taken from it and none is read
   * @returns {{changes:(number|null)[], runs:object[], sent:object[], touched:{t:number|null, key:string|null,
   *   path:string|null, added:number, removed:number, agentId:string, write:boolean, open:boolean}[],
   *   last:{agentId:string, t:number|null}[]}} `path`: the file's whole path (wholePath) · `open`: an edit with no result
   *   yet, or whose result never came
   */
  agentWork(session, a, { placed, stood }, kept) {
    const changes = kept?.changes ?? [];
    const runs = [];
    // What a subagent's commands sent off the machine leaves it from wherever it stood: the session's ledger and its since
    // count it as the session's own (decisionsOf, sinceOf). Only what they read of a command: when, how it went, what it sent.
    const sent = [];
    const touched = kept?.touched ?? [];
    const { agentId } = a;
    for (const c of a.session.commands) {
      if (Array.isArray(c.outbound) && c.outbound.length) sent.push({ ts: c.ts, ok: c.ok, denied: c.denied, interrupted: c.interrupted, background: c.background, outbound: c.outbound, agentId });
    }
    // The directories the session calls its own, each once: most sessions stay in the one they started in.
    const own = { cwd: session.cwd, cwdNow: session.cwdNow === session.cwd ? null : session.cwdNow };
    // …and for what was changed, where it has stood too.
    const everOwn = { ...own, stood };
    // The worktree it was given (its meta says so): its work is on that checkout — except an Edit or Write of a file here.
    const given = a.meta?.worktree ?? null;
    const away = !!given;
    // Record by record, by where the subagent was when it wrote it.
    const at = (line) => {
      const cwd = cwdAt(a.session, line);
      const key = away ? `${given}\n${cwd}` : cwd;          // the files of the worktree it was given are read otherwise
      if (!placed.has(key)) {
        // Standing in another checkout, or in a scratch directory outside the session's tree, it is not working on this tree —
        // unless the tree lies in that directory: like one that stands above any tree, it may have changed the session's files.
        // Asked of where the session started, which stays: a scratch folder it only visits makes nothing above it its own.
        // A `.claude` or a cache folder itself is no scratch directory: a command may as well have changed the tree from there.
        const scratch = isScratchPath(cwd) && inTree(everOwn, cwd) !== true && coversTree({ cwd: session.cwd }, cwd) !== true;
        placed.set(key, { cwd, other: otherCheckout(everOwn, cwd) || scratch, covers: coversTree(own, cwd), files: new Map() });
      }
      return placed.get(key);
    };
    // The file a change names, or null: a shell command's change names none. A path is worked out once for each directory it
    // was written from, as the subagents of one session often change the same files. `inside`: in the session's own tree
    // (a path that begins with `~` is placed nowhere) · `other`: in another checkout · `counts`: no scratch file.
    const fileAt = (c) => {
      if (!c.p) return null;
      const { cwd, files } = at(c.l);
      let file = files.get(c.p);
      if (!file) {
        const whole = wholePath(c.p, cwd);
        const by = away && isWithin(whole, given) ? own : everOwn;
        const inside = inTree(by, whole) === true;
        file = { path: whole, key: fileKeyOf(c.p, cwd), inside, other: !inside && otherCheckout(by, whole), counts: countsFrom(by, whole) };
        files.set(c.p, file);
      }
      return file;
    };
    // A change counts wherever else the subagent stood, like the session's own edit to any file that is not scratch. A check must have run in the tree or above it to say anything about it. Where
    // the place cannot be told the change still counts and the check does not: neither then claims anything.
    if (!away) {
      for (const c of a.session.commands) {
        if (at(c.line).covers !== true) continue;
        const run = { ts: c.ts, cmd: c.cmd, check: c.check ?? null, checkLine: c.checkLine ?? null, category: c.category, ok: c.ok, masked: c.masked, background: c.background, exit: c.exit, ms: c.ms, agentId, elsewhere: c.elsewhere === true, denied: c.denied === true, interrupted: c.interrupted === true };
        if (c.exitUnsaid === true) run.exitUnsaid = true;
        runs.push(run);
      }
    }
    const last = [{ agentId, t: a.session.lastTs }];
    if (kept) return { changes, runs, sent, touched, last };
    const worksHere = (line) => !away && !at(line).other;
    for (const c of a.session.changes) {
      const file = fileAt(c);
      const here = worksHere(c.l);
      // A file in the session's own tree is the session's change wherever the subagent stood. A scratch file outside it is
      // none, as it is none where the session itself writes it by its whole path.
      if (file?.inside || (here && file?.counts !== false)) changes.push(c.t);
      if (!file?.counts || (!file.inside && (file.other || !here))) continue;
      touched.push({ t: c.t, key: file.key, path: file.path, added: c.added, removed: c.removed, agentId, write: c.write, open: c.open });
    }
    for (const c of a.session.commands) {
      if (c.mutating === true && c.denied !== true && worksHere(c.line)) touched.push({ t: c.ts, key: null, path: null, added: 0, removed: 0, agentId, write: false, open: false });
    }
    return { changes, runs, sent, touched, last };
  }

  summary(e, jobs = this.jobsFor(e), agentRows = this.agentRows(e)) {
    const s = e.session;
    const ctx = this.statusCtx(e, agentRows, jobs);
    const status = inferStatus(s, ctx);
    const memo = this.workOf(e);
    const { evidence, changed } = memo;
    const attention = attentionFor(s, status, { ...ctx, evidence });
    const tasks = e.tasks ?? s.tasks;
    const activeTask = tasks.find((t) => t.status === 'in_progress');
    const pendingTool = [...s.pending.values()].at(-1);
    const reg = this.registry.get(e.id);
    const mode = this.modeOf(e);
    const pin = this.desk.northStar(e.id);
    const fallback = pin ? null : northStarOf(s.intents);
    const takenOut = this.takenOutOf(e);
    return {
      id: e.id, project: this.projectOf(e), cwd: s.cwd, partition: this.pilot ? this.pilot.partitionFor(e.root) : null, branch: s.branch, model: s.model, entrypoint: s.entrypoint,
      title: sessionTitle(s) || e.id.slice(0, 8), name: reg?.name ?? null, startedAt: s.firstTs, lastTs: s.lastTs,
      // One name for the session on every surface: the one it was given, else its checkout (labelOf); the project
      // goes second.
      label: reg?.name ?? this.labelOf(e),
      status, attention, score: attentionScore(attention, ctx.now),
      activity: {
        tool: pendingTool ? { name: pendingTool.name, cls: pendingTool.cls, label: pendingTool.label, since: pendingTool.t } : null,
        task: activeTask ? (activeTask.activeForm || activeTask.subject) : null,
        said: s.lastText ? headline(s.lastText.text, 120) : null,
      },
      context: this.contextOf(s, ctx.context),
      tokens: { input: s.usage.input, output: s.usage.output, cacheRead: s.usage.cacheRead, cacheCreate: s.usage.cacheCreate },
      // files: the project files it and its subagents changed; filesAtLeast: a shell command that changes files ran too, and
      // names none of them; added, removed: the lines the edits of those files added and removed (changedFilesOf). denied: the
      // tool calls that did not run, no error among `errors`; no key where none.
      counts: { prompts: s.counts.prompts, tools: s.counts.tools, errors: s.counts.toolErrors, edits: s.counts.edits, files: changed.n, filesAtLeast: changed.atLeast, added: changed.added, removed: changed.removed, compactions: s.counts.compactions, ...(s.counts.denied ? { denied: s.counts.denied } : {}) },
      taskProgress: { done: tasks.filter((t) => t.status === 'completed').length, total: tasks.length, active: activeTask?.subject ?? null },
      // failed: the subagents that failed since the human last spoke — an older failure is history, not news.
      agents: agentCounts(agentRows, { since: this.humanPromptTs(e) }),
      // editsAfter: the changes since the check that decides the evidence, so a glance built from rows counts what the detail does.
      evidence: evidence.state, editsAfter: evidence.editsAfter,
      intent: s.intents.length ? headline(s.intents.at(-1).text, 140) : null,
      // A pin is the human's text, not a record: it is masked here, before the headline cuts it.
      northStar: pin ? headline(this.masked(pin.text), 160) : (fallback ? headline(fallback.text, 160) : null),
      unread: status.state === 'your_turn' && e.seen < (s.lastTs ?? 0),
      directivesPending: this.desk.pendingCount(e.id), memos: this.memoCount(e.id), hooked: e.hook.count > 0, live: reg?.alive === true,
      // Of those, the now-items no hook has taken yet: what goes right after an answer given at the band (the question card says so).
      directivesNow: typeof this.desk.nowWaiting === 'function' ? this.desk.nowWaiting(e.id) : 0,
      // What waits for the human since a restart (D6); no key where nothing does.
      ...(takenOut ? { takenOut } : {}),
      // live, and beside it whether "not live" was seen (false) or only not seen (null): aliveOf.
      alive: this.aliveOf(e),
      // How to pick it up again: the directory it is in now — after a `cd` or a move into a worktree, that is where its
      // work is (cwdNow) —, the folder the page's reopen link and the cockpit's t both open (D89, D46: one source; the
      // detail carries this same field).
      resume: { command: `claude --resume ${e.id}`, cwd: s.cwdNow ?? s.cwd },
      // Key metadata: the permission mode it works under (modeOf), none where that is the default one or is not known; when
      // the human last prompted, the Claude Code it runs, and the checkout by the name a person knows it. When is the human's
      // prompt, never a woken turn's words (humanPromptTs, I6): the page's chain note and "since" count from it as the desk's
      // release guard counts from facts() (lesson 9).
      mode: mode !== 'default' ? mode : null, lastPromptTs: this.humanPromptTs(e),
      // The Claude Code it runs, the version its wake is judged by (versionOf): the page reads it to know whether "waking is
      // off" applies to this session (web/js/ledger.js wakeApplies, FB-1).
      version: this.versionOf(e),
      jobs: jobCounts(jobs),
      // The cost as Claude Code's status line counts it while it speaks for the running session (live); else the
      // transcript's own record, else the last one the status line reported — neither of them live.
      cost: this.costOf(e),
      // The effort it ran at, its pull requests, the worktree it is in, and what only the status line knows (metaOf).
      meta: this.metaOf(e),
      // Every prompt it was given came from `claude -p`: nobody sits at it (D63).
      headless: s.headless === true,
      // The last response a rate limit refused ({type, status, resetsAt, t}): the account band reads it (D64).
      rateLimit: s.rateLimit ? { ...s.rateLimit } : null,
      // What happened since the human last looked, in counts (D65): from one baseline, the tower's seenAt or the last
      // prompt, whichever is later; with the jobs and the evidence read above and the subagents' work (sinceFor).
      since: this.sinceFor(e, jobs, memo),
      // The version of the hooks its last SessionStart reported (D62), for display only.
      hookVersion: e.hook.version ?? null,
      // A stop from the tower that may still reach it: 'armed' or 'applied', else null (D85).
      stop: typeof this.desk.stopState === 'function' ? this.desk.stopState(e.id) ?? null : null,
      // What only the index knows of that stop while it stands, for the surfaces that have the row alone (the cockpit's
      // row C, the strip's ■): 'unreached' while it is not reaching the session (unreached(), the alarm), 'agent' while
      // only a subagent's hook took it (armed, agentHits), else null — as the detail's stop says them (D85, D46).
      stopNote: (() => {
        const s = typeof this.desk.stopOf === 'function' ? this.desk.stopOf(e.id) : null;
        if (!s || (s.status !== 'armed' && s.status !== 'applied')) return null;
        if (this.unreached(e)) return 'unreached';
        return s.status === 'armed' && num(s.agentHits) > 0 ? 'agent' : null;
      })(),
      // When its last approval request went back to the terminal because nobody watched (the desk's clock), or null:
      // what a desktop notification says of the wait that follows (H9).
      gaveBackAt: typeof this.desk.lastGaveBack === 'function' ? this.desk.lastGaveBack(e.id) ?? null : null,
      // The question, plan or permission check its hook holds at the tower's band for the human's answer (D91), or null;
      // and whether there is one. What the composer, the stop button (it can be stopped: stop.where.band, C4) and the
      // waking say of a session that waits on the tower rather than on its terminal.
      ...(() => {
        const answering = typeof this.desk.answeringFor === 'function' && num(this.desk.approvalsFor(e.id)) > 0 ? this.desk.answeringFor(e.id) : null;
        return { answering, answerable: answering !== null };
      })(),
      // Whether it can be woken now, and when not why (src/core/wake.js wakeState, D93) — the one reading the composer's
      // button and the routes' hand-over share (lesson 7). Only on a tower's index: a desk that only shows the journals
      // (a watch, a snapshot) has no waiter, and says nothing of waking.
      ...(() => { const wake = this.wakeOf(e, status); return wake ? { wake } : {}; })(),
      error: e.error ?? null,
    };
  }

  /** One session's row as the overview has it (summary), or null for a session not known: what a route decides by. */
  rowOf(id) {
    const e = this.entries.get(id);
    return e ? this.row(e) : null;
  }

  /** One session's stop as its detail has it (stopDetail), or null: what the tower's glance carries for a watch (D85). */
  stopDetailOf(id) {
    const e = this.entries.get(id);
    return e ? this.stopDetail(e) : null;
  }

  /** The session's cost: live from a current intake, else the last known (the transcript's record, the last intake). */
  costOf(e) {
    const live = num(this.liveIntake(e)?.cost.usd);
    if (live !== null) return { usd: live, live: true };
    return { usd: num(e.session.cost?.usd) ?? num(e.intake?.cost.usd), live: false };
  }

  /**
   * contextInfo() of what is known (knownContext) and whether its window was reported (exact) rather than guessed. While
   * the status line speaks for the session, the percentage is the one Claude Code measured, the figure its status line
   * prints, and the transcript's count is kept only where it reads as that figure: every surface that shows the row, the
   * glance among them, shows that one figure (D46).
   */
  contextOf(session, known) {
    const info = contextInfo(session, known);
    return { ...info, exact: info.windowInferred === false };
  }

  /** How many memos the human keeps beside the session: a count, never their words (the glance shows it). */
  memoCount(id) {
    try { return typeof this.desk.memos === 'function' ? (this.desk.memos(id) ?? []).length : 0; } catch { return 0; }
  }

  /**
   * The facts beside the session's state a row carries: the effort its last response ran at (the transcript's, else the
   * status line's), the pull request the status line reports (`pr`) and those the transcript links (`prs`, left out when
   * there are none), the worktree it is in (the status line's report, else its directory under `.claude/worktrees/`:
   * what the index knows without a look at the disk) and the version the status line reported. Null when nothing is
   * known. The texts masked as every text an export shows is.
   */
  metaOf(e) {
    const { intake, session: s } = e;
    const text = (v) => (v === null ? null : asText(this.masked(v)));
    const tree = WORKTREE_CWD.exec(this.whereOf(e));
    const worktree = intake?.worktree ? { name: text(intake.worktree.name), branch: text(intake.worktree.branch) }
      : tree ? { name: tree[2], branch: s.branch ?? null } : null;
    const effort = s.effort ?? intake?.effort ?? null;
    const prs = s.prs.map(({ number, url, repo, t }) => ({ number, url, repo, t }));
    if (!intake && !effort && !worktree && !prs.length) return null;
    return {
      effort,
      pr: intake?.pr ? { ...intake.pr, url: text(intake.pr.url) } : null,
      worktree,
      version: intake?.version ?? null,
      ...(prs.length ? { prs } : {}),
    };
  }

  /**
   * The few facts about a session the desk and the hooks' answers need, without building its story (cheap): when
   * the human last prompted, the permission mode it works under (modeOf), whether its process is alive, where it is.
   * @returns {{lastPromptTs:number|null, mode:string|null, alive:boolean, cwd:string|null}|null}
   */
  facts(id) {
    const e = this.entries.get(id);
    if (!e) return null;
    const s = e.session;
    return { lastPromptTs: this.humanPromptTs(e), mode: this.modeOf(e), alive: this.registry.get(id)?.alive === true, cwd: s.cwdNow ?? s.cwd ?? null };
  }

  /**
   * When the human last prompted, by the transcript's clock: a woken turn's words are never the human's prompt (normalize
   * marks them, I6), so the session's last prompt is. What the release guard counts the chain from (design-wake §6.3(3)).
   */
  humanPromptTs(e) {
    return e.session.lastPromptTs ?? null;
  }

  // ── waking (D93) ──────────────────────────────────────────────────────────────────────────────
  /** The session a live process runs, by its pid, as the registry says: what tells a waiter whose Claude Code moved on. */
  pidOwner(pid) {
    for (const [id, r] of this.registry) if (r.alive === true && r.pid === pid) return id;
    return null;
  }

  /** The Claude Code a session runs: its live registry entry's version, else the transcript's last (src/core/version.js reads it). */
  versionOf(e) {
    const reg = this.registry.get(e.id);
    return (reg?.alive === true ? reg.version : null) || e.session.version || null;
  }

  /**
   * The policy, read again only when its file changed (one stat): every row asks it of wakeState, and the file is read
   * and parsed whole each time otherwise.
   */
  wakePolicy() {
    let st = null;
    try { st = fs.statSync(this.state.configFile()); } catch { st = null; }
    const key = st ? `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}` : 'none';
    if (this.policyKey !== key || this.policyKey === undefined) {
      this.policyKey = key;
      try { this.policyRead = this.state.config(); } catch { this.policyRead = null; }
    }
    return this.policyRead;
  }

  /**
   * What the policy says of waking, as every row's wake reads it (wakeState: whether it is on, the window, the limit),
   * folded into a word for wakeMoved(); nothing on a desk that only shows the journals (no row carries a wake there).
   */
  wakeWord() {
    if (this.desk.readOnly || typeof this.desk.wakeOf !== 'function') return '';
    const wake = obj(obj(this.wakePolicy()).wake);
    return [wake.enabled === true, wake.windowMinutes ?? '', wake.maxSessions ?? ''].join(',');
  }

  /**
   * What the desk needs to arm a session's waiter: whether the tower shows it, a finished -p, its version, and the
   * transcript's last turn as read now — its last answer, the human's last prompt, and the prompt that opened the newest
   * turn (`openTs`: the human's or a wake's; null when a notification opened it, which the desk never takes for the
   * prompt the waiter's Stop answered — the cautious side, W4-WAKE-1).
   */
  wakeArmFacts(id) {
    const e = this.entries.get(id);
    if (!e) return { known: false, headless: false, version: null, turnTs: null, promptTs: null, openTs: null };
    const s = e.session;
    return { known: true, headless: s.headless === true, version: this.versionOf(e), turnTs: num(s.lastAssistantTs), promptTs: this.humanPromptTs(e), openTs: s.lastTurnOpenBy === 'prompt' ? num(s.lastTurnOpenTs) : null };
  }

  /**
   * A session's `wake` (src/core/wake.js wakeState), with the status given (the row's) — null on a desk that only shows
   * the journals. Its clock is the desk's: the waiter's times are.
   */
  wakeOf(e, status) {
    const desk = this.desk;
    if (desk.readOnly || typeof desk.wakeOf !== 'function') return null;
    const info = desk.wakeOf(e.id);
    return wakeState({
      policy: this.wakePolicy(), hooked: e.hook.count > 0, version: this.versionOf(e), status, alive: this.aliveOf(e),
      stopping: typeof desk.stopState === 'function' && desk.stopState(e.id) !== null, waiter: info.waiter, last: info.last,
      now: typeof desk.clock === 'function' ? desk.clock() : this.now(), streak: info.streak,
    });
  }

  /** The session's `wake` as its row has it now, for the routes (null for a session not known). */
  wakeFor(id) {
    const e = this.entries.get(id);
    if (!e) return null;
    const status = inferStatus(e.session, this.statusCtx(e, this.agentRows(e)));
    return this.wakeOf(e, status);
  }

  /**
   * What the transcript tells the desk of a session's wake (review-wake 2, 5, 6; C25), after each read of it: a turn newer
   * than the one its waiter's Stop ended — an assistant record or a human prompt later than at arming, the transcript's
   * clock against itself — closes the waiter; an answer the desk takes for its Stop's own, written late, does not
   * (wakeLateAnswer, with the time of the newest record that opened a turn: W4-WAKE-1). A directive handed to it, or one
   * whose wake went unconfirmed, is woken or unconfirmed as wakeConfirm reads the waiter's word, the transcript and
   * whether the session rests again (F2) — an unconfirmed one only on a newer answer no named record opened (FA-2).
   * Costs nothing for a session with none of these.
   * @returns {boolean} whether anything changed
   */
  observeWake(e) {
    const desk = this.desk;
    if (desk.readOnly || typeof desk.liveWaiter !== 'function') return false;
    const w = desk.liveWaiter(e.id);
    const handed = (desk.directives.get(e.id) ?? []).some((d) => d.via === 'Wake' && (d.status === 'claimed' || d.status === 'unconfirmed'));
    if (!w && !handed) return false;
    const s = e.session;
    const turnTs = num(s.lastAssistantTs);
    const promptTs = this.humanPromptTs(e);
    const newer = (now, then) => now !== null && (then === null || now > then);
    let changed = false;
    // A human prompt is a newer turn at once. An answer alone may be the waiter's own Stop's, written after it armed.
    if (w && (newer(promptTs, w.promptTs) || (newer(turnTs, w.turnTs) && !desk.wakeLateAnswer(e.id, turnTs, num(s.lastTurnOpenTs))))) changed = desk.wakeTurnStarted(e.id) || changed;
    if (handed) {
      let rests = false;
      try { rests = resting(inferStatus(s, this.statusCtx(e, this.agentRows(e)))); } catch { rests = false; }
      changed = desk.confirmWake(e.id, { woke: new Set(e.hook.woke), turnTs, openTs: num(s.lastTurnOpenTs), resting: rests }) || changed;
    }
    return changed;
  }

  /**
   * summary() for the fleet views. If one session cannot be summarised, that is a bug to see, not a
   * reason to show no session at all: it is listed as an empty session that carries the reason.
   */
  row(e) {
    try { return this.summary(e); } catch (err) {
      const empty = { ...e, session: createSession({ id: e.id, file: e.file, project: e.projectDir }), agents: new Map(), tasks: null, hook: newHook(), seen: 0 };
      return { ...this.summary(empty), error: messageOf(err) };
    }
  }

  agentRows(e) {
    const now = this.now();
    const disk = [...e.agents.values()];
    // A call whose result says it never ran is out of the session's list (session.js agentsDenied). Where its subagent's
    // own transcript is here it did run, and it is listed at its place as any call that failed.
    const ran = e.session.agentsDenied.filter((a) => disk.some((x) => x.meta?.toolUseId === a.toolUseId));
    const calls = ran.length ? [...e.session.agents, ...ran].sort((x, y) => x.line - y.line) : e.session.agents;
    // Matched by the ids as written (readId, written): what a masked export shows of them is chosen from more than the id.
    const readIds = [];
    const rows = calls.map((a) => {
      const d = disk.find((x) => x.written === a.readId || x.meta?.toolUseId === a.toolUseId);
      readIds.push(d?.written ?? a.readId ?? null);
      const sub = d?.session;
      let status = a.status;
      if (sub && (status === 'running' || status === 'async_launched')) status = agentState(sub, now);
      else if (status === 'async_launched') status = 'running';
      return {
        agentId: d?.agentId ?? a.agentId, toolUseId: a.toolUseId, line: a.line, type: d?.meta?.agentType ?? a.type, description: a.description, background: a.background,
        status, startTs: a.startTs, endTs: a.endTs ?? (status === 'completed' ? sub?.lastTs ?? null : null), model: sub?.model ?? d?.meta?.model ?? null,
        tools: sub?.counts.tools ?? 0, errors: sub?.counts.toolErrors ?? 0, tokens: sub ? sub.usage.output + sub.usage.input + sub.usage.cacheCreate : 0,
        said: sub?.lastText ? headline(sub.lastText.text, 140) : null, hasTranscript: !!sub, workflow: d?.workflow ?? null,
        ...liveFields(sub, d?.meta, status, now),
      };
    });
    // Agents present on disk but not (yet) linked from a tool call in the parent transcript — and the
    // subagents of a workflow run, which no tool call of the session names. The run is the background
    // work (session.background); its subagents are listed under it by `workflow`.
    for (const d of disk) {
      if (readIds.includes(d.written)) continue;
      const sub = d.session;
      const state = agentState(sub, now);
      rows.push({ agentId: d.agentId, toolUseId: d.meta?.toolUseId ?? null, line: null, type: d.meta?.agentType ?? 'agent', description: d.meta?.description ?? '', background: false,
        status: state, startTs: sub.firstTs, endTs: state === 'completed' ? sub.lastTs : null, model: sub.model,
        tools: sub.counts.tools, errors: sub.counts.toolErrors, tokens: sub.usage.output + sub.usage.input + sub.usage.cacheCreate, said: sub.lastText ? headline(sub.lastText.text, 140) : null, hasTranscript: true, workflow: d.workflow ?? null,
        ...liveFields(sub, d.meta, state, now) });
    }
    return rows;
  }

  overview() {
    const sessions = [];
    let archived = 0;
    // The hooks' error log names no session: one look for every row.
    const hookErrorsGrew = this.hookErrorsGrew();
    // Whose limits a row spends, only where there are two accounts to tell apart.
    const many = this.manyAccounts();
    for (const e of this.entries.values()) {
      if (e.stub) { archived += 1; continue; }
      // Nothing read because there is nothing to read is not worth a row. Nothing read because reading failed is.
      if (e.session.lines === 0 && !e.error) continue;
      sessions.push({ ...this.row(e), hookErrorsGrew, ...(many ? { account: this.accountKey(e) } : {}) });
    }
    sessions.sort((a, b) => STATE_ORDER[a.status.state] - STATE_ORDER[b.status.state] || b.score - a.score || (b.lastTs ?? 0) - (a.lastTs ?? 0));
    // The desk says what of a waiting request the overview carries (its heads, once it has them: D41).
    const approvals = typeof this.desk.overviewApprovals === 'function' ? this.desk.overviewApprovals() : this.desk.pendingApprovals();
    const now = this.now();
    // Asked once: what the accounts are called and the skeleton are of one answer.
    const stands = this.pilotStands();
    const accounts = this.accounts(now, stands);
    return {
      generatedAt: now, sessions, archived, errors: sessions.filter((r) => r.error).length, approvals,
      // The account's band (D44, D64): the newest rate-limit stop still ahead, and the limits the freshest status line
      // reported, from every row's session. Display only. With two accounts or more, the first of `accounts`.
      account: accounts.length ? { stopped: accounts[0].stopped, intake: accounts[0].intake } : this.account(now),
      // Each account's own band, where there are two accounts or more to tell apart; with one the key is not there.
      ...(accounts.length ? { accounts } : {}),
      // What happened across the fleet since the human last looked at each session (D65): the rows' since, summed.
      fleetSince: fleetSince(sessions),
      // Each account's decision-free skeleton, only while the autopilot stands by the policy the rows read: off, the
      // overview is as it was.
      ...(stands ? { plan: planOf(sessions, { now }) } : {}),
    };
  }

  /**
   * What of a session waits for the human since a restart (Desk#takenOut), or null. A pin counts only while the policy
   * puts pins into sessions (northStar): one that goes nowhere waits for nothing.
   */
  takenOutOf(e) {
    const out = typeof this.desk.takenOut === 'function' ? this.desk.takenOut(e.id) : null;
    if (!out?.northStar) return out;
    const star = obj(obj(this.wakePolicy()).northStar);
    if (star.onCompact === true || star.onResume === true || star.everyPrompts > 0) return out;
    return out.directives ? { ...out, northStar: false } : null;
  }
  /** The same of every session on the board, summed: what the terminal that starts the tower says. */
  takenOut() {
    const all = { directives: 0, northStars: 0 };
    for (const e of this.entries.values()) {
      const one = this.isRow(e) ? this.takenOutOf(e) : null;
      if (one) { all.directives += one.directives; all.northStars += one.northStar ? 1 : 0; }
    }
    return all;
  }

  /** Whether the autopilot stands, by the policy the rows read (wakePolicy): one question to its desk. */
  pilotStands() { return this.pilot?.stands(this.wakePolicy()) === true; }

  /** Whether an entry is a row of the overview: a session read, or one whose reading failed. */
  isRow(e) { return !e.stub && (e.session.lines > 0 || !!e.error); }

  /** The key of the account an entry's session is in: its config folder's (accountKeyOf). */
  accountKey(e) { return this.folders.get(e.root).id; }

  /**
   * Whether there are two accounts or more to tell apart: rows of the overview in config folders of two keys. With one
   * root no session is looked at.
   */
  manyAccounts() {
    if (this.folders.size < 2) return false;
    let first = null;
    for (const e of this.entries.values()) {
      if (!this.isRow(e)) continue;
      const key = this.accountKey(e);
      if (first === null) first = key;
      else if (key !== first) return true;
    }
    return false;
  }

  /** The session of every row the overview shows, as accountBand reads one, each with its account's key. */
  bandRows() {
    const rows = [];
    for (const e of this.entries.values()) {
      if (this.isRow(e)) rows.push({ account: this.accountKey(e), id: e.id, rateLimit: e.session.rateLimit ? { ...e.session.rateLimit } : null, intake: this.lastIntake(e.id) });
    }
    return rows;
  }

  /**
   * The account's band (accountBand, D44, D64) from the session of every row the overview shows: the overview carries
   * it, and the glance asks it here, so the two read it alike. With two accounts or more, the band of the first of
   * them (accountBands' order), for a reader that knows one account only. Display only.
   */
  account(now = this.now()) {
    if (!this.manyAccounts()) return accountBand(this.bandRows(), now);
    const [{ stopped, intake }] = accountBands(this.bandRows(), now);
    return { stopped, intake };
  }

  /**
   * Each account's band, in accountBands' order, when there are two accounts or more; else none. `folder` is what its
   * config folder is called (folderNames). `name` and `kind` are a person's, and said only while the autopilot stands:
   * the name they gave the account, and the kind they declared or confirmed in this run — never the kind an undeclared
   * account is taken as (DEFAULT_KIND). Display only. `stands`: the answer an overview already has (pilotStands).
   * @returns {{id:string, folder:string, name:string|null, kind:'personal'|'work'|null, stopped:object|null, intake:object|null}[]}
   */
  accounts(now = this.now(), stands = null) {
    if (!this.manyAccounts()) return [];
    const parts = (stands ?? this.pilotStands()) && typeof this.pilot.partitions === 'function' ? this.pilot.partitions() : [];
    const folders = [...this.folders.values()];
    const said = (text) => (typeof text === 'string' ? asText(this.masked(text)) : null);
    return accountBands(this.bandRows(), now).map(({ account: id, stopped, intake }) => {
      const part = parts.find((p) => p.id === id);
      return { id, folder: said(folders.find((f) => f.id === id).name), name: said(part?.name), kind: part?.confirmed === true ? part.declared : null, stopped, intake };
    });
  }

  /**
   * This session's last finished approval requests (allowed, denied, withdrawn, expired), oldest first, by their heads,
   * each with how its call ended (`came`, callOutcome) where there is something to say.
   * @param {object[]} [agents] the session's subagent rows, marked by statusCtx(): whether a subagent's call may still end
   */
  approvalsDecided(id, agents = []) {
    if (typeof this.desk.recentApprovals !== 'function') return [];
    const list = this.desk.recentApprovals(Infinity);
    const e = this.entries.get(id);
    const live = this.liveOf(id);
    const asked = (Array.isArray(list) ? list : []).filter((a) => a?.sessionId === id).slice(-DECIDED_KEPT).map((kept) => this.askedOf(e, kept));
    for (const model of new Set(asked.map((x) => x.model))) if (model) findCalls(model, asked.filter((x) => x.model === model).map((x) => x.request));
    return asked.map((x) => {
      const came = e ? this.cameOf(e, x, agents, live) : null;
      return { ...decidedHead(x.a, (v) => this.masked(v), x.request.applied), ...(came ? { came } : {}) };
    });
  }

  /**
   * A finished request with its subagent under the id the index keeps it by, the same as callOutcome reads it, and the
   * model of the one that made its call: the session, or that subagent (null: there is no record of it).
   */
  askedOf(e, kept) {
    const agentId = kept.agentId ? this.sealed(short(kept.agentId)) : null;
    const a = { ...kept, agentId };
    const model = (agentId === null ? e?.session : e?.agents.get(agentId)?.session) ?? null;
    return { a, model, request: { ...a, applied: e?.applied?.has(a.id) === true, toolUseId: this.kept(a.toolUseId, NAME_KEEP) || null } };
  }

  /**
   * How the call of one finished request ended (callOutcome). A subagent that asked and went quiet no longer reads as at
   * work, but its call can still end while the session waits for the call that launched it.
   * @param {object} asked as askedOf() gives it
   */
  cameOf(e, { a: { agentId }, model, request }, agents, live) {
    const row = agentId === null ? null : agents.find((x) => x.agentId === agentId);
    const agentOpen = agentId === null || row?.atWork === true || (!!row?.toolUseId && awaited(e.session, { id: row.toolUseId, line: row.line, startTs: row.startTs }, live));
    return callOutcome(request, model, { show: (v) => this.masked(v), ...live, agentOpen });
  }

  /**
   * What stands in the record after each directive the session read (afterDirectives), each beside the directive's id: a
   * list, so that a masked export shows that id as it shows the directive's own (redactDeep leaves a short key as it is).
   * Nothing is looked for in a session whose record shows no directive handed over.
   * @param {object} read what the detail has read of the session: its story, its subagents' rows, their work and the
   *   evidence made with it, its stop and its status
   * @returns {{id:string, after:object}[]}
   */
  directivesAfter(e, read) {
    if (!e.session.deliveredDirectives.size) return [];
    const acts = (agentId) => actsOf(e.agents.get(agentId).session);
    return [...afterDirectives({ session: e.session, ...read, acts })].map(([id, after]) => ({ id, after }));
  }

  /** The ids of the session's shell calls whose result its live process still waits for (awaited), oldest first. */
  awaitingOf(e) {
    const s = e.session;
    const live = this.liveOf(e.id);
    return [...s.pending.values()].filter((ev) => s.commandById.has(ev.id) && awaited(s, { id: ev.id, line: ev.l, startTs: ev.t }, live)).map((ev) => ev.id);
  }

  /**
   * The north star an approval card shows beside the command (cardNorthStar, D81), cut and masked as the row's north star
   * is: the pin the human confirmed in this run, else the first prompt that states the work of a session somebody sits
   * at, else null. GET /api/approvals/:id carries it with the whole command; the overview's heads do not (D41).
   * @returns {{text:string, source:'human'|'first-prompt'}|null}
   */
  approvalNorthStar(id) {
    const s = this.entries.get(id)?.session;
    const pin = this.desk.northStar(id);
    const star = cardNorthStar({ pin, intents: s?.intents, headless: !s || s.headless === true });
    if (!star) return null;
    // A pin is the human's text, not a record: masked here, before the headline cuts it (as summary() does).
    return { text: headline(star.source === 'human' ? this.masked(star.text) : star.text, 160), source: star.source };
  }

  archive() {
    return [...this.entries.values()].filter((e) => e.stub).map((e) => ({ id: e.id, project: e.projectDir.replace(/^-+/, ''), mtime: e.mtime, size: e.size })).sort((a, b) => b.mtime - a.mtime);
  }

  /** Full view of one session, or of one of its subagents. Loads archived sessions on demand. */
  async detail(id, agentId = null) {
    const e = this.entries.get(id);
    if (!e) return null;
    if (e.stub) { e.stub = false; await this.refresh(e); e.sig = this.signature(e); }
    if (agentId) {
      const a = e.agents.get(agentId);
      if (!a) return null;
      const s = a.session;
      return { id, agentId, title: sessionTitle(s) || a.meta?.description || agentId, type: a.meta?.agentType ?? null, model: s.model, startedAt: s.firstTs, lastTs: s.lastTs,
        story: this.storyOf(s), files: [...s.files.values()], commands: s.commands, counts: s.counts, context: contextInfo(s), lines: s.lines };
    }
    const s = e.session;
    const pin = this.desk.northStar(id);
    const jobs = await this.sizeOutputs(id, this.jobsFor(e));
    const first = pin ? null : northStarOf(s.intents);
    // One set of subagent rows for the summary and the detail: statusCtx() marks each row's atWork, which every count reads.
    const agents = this.agentRows(e);
    const memo = this.workOf(e);
    const { work, evidence } = memo;
    const summary = this.summary(e, jobs, agents);
    // Read once, for the detail and for what followed each directive.
    const story = this.storyOf(s);
    const stop = this.stopDetail(e);
    return {
      ...summary,
      // The permission mode as it is known, "default" too, or null (modeOf): what the info sheet says. `mode` above is what
      // there is to warn of, and says none for either.
      modeSaid: this.modeOf(e),
      // The revision of the transcript this detail was made from: what a reader hands back to get only what changed since.
      rev: this.revisionOf(s),
      hookErrorsGrew: this.hookErrorsGrew(),
      // How far the next compaction is, read from the session's history (D66): beside the context, never instead of it.
      compaction: summary.context?.compaction ?? null,
      file: this.fileOf(e), lines: s.lines, badLines: s.badLines, recordErrors: s.errors, firstError: s.firstError,
      intents: s.intents, story,
      // files: what the session read and changed, as it wrote the paths · filesOwn, filesByAgents: the files counts.files
      // counts, those it changed itself and those its subagents changed · filesByAgentsSettled: how many of the subagents'
      // edits of them have their result · filesDistinct: how many files `files` and `filesByAgents` name, each once.
      files: this.filesOf(s), ...this.changedRows(e), filesDistinct: memo.distinct ??= distinctFilesOf(s, work),
      // awaiting: the commands without a result that may still get one; any other's end was not recorded · lastLine: the
      // line, in the file, of the last record this was made from: a command's `line` compares with it, not with `lines`.
      commands: s.commands, awaiting: this.awaitingOf(e), lastLine: s.lastLine, agents, tasks: e.tasks ?? s.tasks, taskLog: s.taskLog,
      // Work a tool call sent to the background that is not a subagent (a workflow run), with the status its jobs reading
      // gives it (D37): what its record or notice says, "running" only while something shows it is, else "unknown".
      background: s.background.map((b, i) => ({ ...b, status: jobs.runs[i]?.status ?? b.status, basis: jobs.runs[i]?.basis ?? null })),
      jobs,
      evidenceDetail: evidence, tools: s.tools, usage: { ...s.usage }, cost: s.cost,
      // The pull requests Claude Code linked the session to, each at its first link: the ledger's "opened" (decisionsOf).
      prs: s.prs.map((p) => ({ ...p })),
      // What the subagents' commands sent off the machine, which the ledger counts as the session's (decisionsOf).
      sentByAgents: work?.sent ?? [],
      northStarFull: pin ?? (first ? { text: first.text, source: 'first-prompt', updatedAt: first.ts } : null),
      seenAt: e.seen || null, approvalsDecided: this.approvalsDecided(id, agents),
      directives: this.desk.listDirectives(id), directivesAfter: this.directivesAfter(e, { story, agents, work, evidenceDetail: evidence, stop, status: summary.status }),
      approvals: this.desk.pendingApprovals().filter((a) => a.sessionId === id),
      hook: { count: e.hook.count, last: e.hook.last, permissionSince: this.openPermission(e), endedAt: e.hook.endedAt, elicitSince: this.openElicit(e), quota: e.hook.quota, interruptedAt: e.hook.interruptedAt, stoppedAt: e.hook.stoppedAt,
        // The session's last Answered line (D91), as the watch tells it: a request that went to the terminal because nobody
        // watched has no record on the desk, and only this line says so (src/cli/lines.js viewOf). No tower identity. None
        // while no hook wrote one (answering off): the detail is as it was.
        ...(e.hook.answered.length ? { lastAnswered: lastAnsweredOf(e.hook) } : {}),
        // The last time the hook put the pinned north star into the session, and at which point ({n, trigger, ts}): what the
        // watch, the cockpit and the deck say of it. None while it never did: the detail is as it was.
        ...(e.hook.northStar ? { lastNorthStar: { ...e.hook.northStar } } : {}) },
      // The desk's last stop for it, with whether it is not reaching the session (D85).
      stop,
      drift: s.drift.unknown, thinkingMs: s.counts.thinkingMs,
      // `resume` comes with the summary: the row's own, so the page and the cockpit reopen the same folder.
    };
  }

  /**
   * Raw transcript records for a line range, re-read from disk. A range that makes no sense, or a
   * transcript that has vanished since it was indexed, is an empty answer rather than an exception.
   */
  async raw(id, range) {
    const { from = 0, to = from, full = false, agentId = null } = obj(range);
    const e = this.entries.get(id);
    const tail = agentId ? e?.agents.get(agentId)?.tail : e?.tail;
    if (!tail) return [];
    const first = Math.max(0, Math.trunc(num(from) ?? 0));
    const last = Math.min(Math.trunc(num(to) ?? first), first + RAW_MAX_LINES - 1);
    let lines;
    try { lines = await tail.readRange(first, last); } catch { return []; }
    return lines.map(([line, text]) => {
      let record;
      try { record = this.masked(JSON.parse(text)); } catch { record = { type: '(unparsable)', text: this.masked(text).slice(0, RAW_CLIP) }; }
      return { line, record: clipDeep(record, full ? Infinity : RAW_CLIP) };
    });
  }

  /** Lanes for the fleet timeline: every loaded session active since `since`. */
  timeline(since) {
    const from = num(since) ?? 0;
    const lanes = [];
    for (const e of this.entries.values()) {
      if (e.stub || (e.session.lastTs ?? 0) < from) continue;
      const s = e.session;
      try {
        const sum = this.summary(e);
        lanes.push({
          id: e.id, project: sum.project, title: sum.title, name: sum.name, state: sum.status.state, firstTs: s.firstTs, lastTs: s.lastTs,
          turns: this.storyOf(s, { keep: false }).turns.map((t) => ({ n: t.n, start: t.start, end: t.end, state: t.state })),
          prompts: s.intents.map((i) => i.ts),
          errors: s.events.filter((ev) => ev.k === 'U' && ev.err && !ev.denied).map((ev) => ev.t),
          compactions: s.events.filter((ev) => ev.k === 'C').map((ev) => ev.t),
          agents: this.agentRows(e).map((a) => ({ start: a.startTs, end: a.endTs, status: a.status })),
        });
      } catch { /* one session without a lane; the overview lists it with the reason */ }
    }
    lanes.sort((a, b) => (b.lastTs ?? 0) - (a.lastTs ?? 0));
    return { since: from, now: this.now(), lanes };
  }

  /**
   * Every directory the session and its subagents stood in, worktrees included: where a path their records name may be
   * looked up on the disk, and whose network shares may be asked at all (mayAskDisk()).
   * @returns {string[]} none for a session not known
   */
  stoodIn(id) {
    const e = this.entries.get(id);
    const all = e ? [e.session, ...[...e.agents.values()].map((a) => a.session)] : [];
    const dirs = all.flatMap((s) => [s.cwd, s.cwdNow, ...(Array.isArray(s.cwdLog) ? s.cwdLog.map((x) => x.cwd) : [])]);
    return [...new Set(dirs.filter((dir) => typeof dir === 'string' && dir))];
  }

  /**
   * What this session (and its subagents) did to one file: its Edit, MultiEdit, Write and NotebookEdit calls on that
   * path, oldest first, the newest EDITS_KEPT of them re-read from the transcript (toolInputOf), with the turn each is
   * in (a subagent's is the one that ran at its time: an inference, `turnBy: 'time'`). A call's path is the file where
   * the session stood when it wrote it (cwdAt), spelled as canonicalPath() spells it, case folded on Windows; a file
   * reached through a link on the way is the file the link leads to (looked up on disk for paths of the same name, only
   * inside a directory the session stood in or the asked file's folder: anywhere else a path is matched as text). Each
   * call's texts are masked (redact(), then the values of a secrets file) before they are cut to EDIT_BYTES. A path the
   * workspace viewer does not open is refused with its reason (policyWhy(), rootKind() of its folder), and so is one whose
   * real path is such a path. One on a network share neither the session nor a subagent of it stood on is not looked up:
   * its calls are matched by text alone (mayAskDisk()). A path under "~" finds the calls that wrote it under "~" too, by
   * its text (fileKey); it is refused as the same path under this machine's home directory is.
   * A NotebookEdit is a change of one cell (`cell`), not of the file. Each call says how many shell commands that change
   * project files ran between it and the call before it (`shellsBefore`). One reading per (session, path, env) runs at
   * a time: a request that comes while one runs gets that one's answer.
   * @param {string} asked an absolute path, or one that begins with "~"
   * @param {{home?:string, tmp?:string, state?:string, claude?:string|string[], win?:boolean}} [env] as store/workspace.js envOf()
   * @returns {Promise<null|{why:string}|{path:string, calls:object[], total:number, earlier:number}>} null: no such session
   */
  fileEdits(id, asked, env = {}) {
    const where = envOf(env);
    const k = JSON.stringify([id, asked, where]);
    const running = this.editsReading.get(k);
    if (running) return running;
    const reading = this.readFileEdits(id, asked, where).finally(() => this.editsReading.delete(k));
    this.editsReading.set(k, reading);
    return reading;
  }

  async readFileEdits(id, asked, env) {
    const e = this.entries.get(id);
    if (!e) return null;
    if (e.stub) { e.stub = false; await this.refresh(e); e.sig = this.signature(e); }
    const where = envOf(env);
    const { win } = where;
    const judged = (abs) => {
      const policy = policyWhy(abs);
      if (policy.act === 'refuse') return policy.why;
      if (inClaudeDir(abs, where)) return 'secret_dir';
      return rootKind(parentOf(abs), where) === 'refused' ? 'refused_root' : null;
    };
    const under = asText(asked)[0] === '~' ? fileKey(asked, e.session.cwd, win) : null;
    const c = canonicalPath(under ? asked.replace(/^~[^\\/]*/, () => where.home) : asked, { win });
    if (!c.ok) return { why: c.why };
    const refused = judged(c.abs);
    if (refused) return { why: refused };
    const key = under?.key ?? foldedKey(c.abs, win);
    const own = this.stoodIn(id);
    let realKey = null;
    let realAbs = null;
    let realName = null;   // of the masking alone: a path under "~" finds its calls by its text, and leads to a file all the same
    try {
      const real = mayAskDisk(c.abs, own) ? canonicalPath(await fs.promises.realpath(c.abs), { win }) : { ok: false };
      if (real.ok) {
        const why = judged(real.abs);
        if (why) return { why };
        realName = nameOf(real.abs);
        if (!under) { realKey = foldedKey(real.abs, win); realAbs = real.abs; }
      }
    } catch { /* not on this disk: matched as written */ }
    const name = nameOf(key).toLowerCase();
    // The session's own calls and its subagents', found by what the session model kept of each (its path, as the tool's
    // detail); each is then re-read whole and its path checked again from the input as written.
    const sources = [{ s: e.session, tail: e.tail, agentId: null, agent: null },
      ...[...e.agents.values()].map((a) => ({ s: a.session, tail: a.tail, agentId: a.agentId, agent: a.meta?.description || null }))];
    // Where a same-named path may be looked up on disk: inside a directory the session or a subagent stood in, or the
    // asked file's own folder (insideDir()). Anywhere else the transcript chose the path, and a lookup could reach a
    // host it names (an autofs "/net/host/…", an AFS cell, a share mounted on demand, a network drive): there, and for
    // a path spelled as a network or device path (isNetworkPath()), it is matched as text only.
    const dirs = [...new Set([parentOf(c.abs), ...(realKey ? [parentOf(realAbs)] : []), ...own])];
    const near = new Map();
    const sameFile = new Map();
    const isIt = async (cand) => {
      if (cand.key === key || cand.key === realKey) return true;
      if (cand.far || !realKey || nameOf(cand.key).toLowerCase() !== name) return false;
      if (!near.has(cand.key)) near.set(cand.key, insideDir(cand.abs, dirs, { win }));
      if (!near.get(cand.key)) return false;
      if (sameFile.has(cand.key)) return sameFile.get(cand.key);
      if (sameFile.size >= LINK_LOOKUPS) return false;
      let same = false;
      try { const r = canonicalPath(await fs.promises.realpath(cand.abs), { win }); same = r.ok && foldedKey(r.abs, win) === realKey; } catch { /* gone */ }
      sameFile.set(cand.key, same);
      return same;
    };
    const found = [];
    for (const src of sources) {
      for (const ev of src.s.events) {
        if (ev.k !== 'U' || !EDIT_TOOLS.has(ev.name)) continue;
        const cwd = cwdAt(src.s, ev.l) ?? src.s.cwd;
        // The model cuts a path in the session's directory short: "~/a.md" is in its folder "~", or under the home directory
        // as it was written. The call is a candidate for both, and the input as written, read below, says which it is.
        for (const cut of asText(ev.detail)[0] === '~' ? [false, true] : [false]) {
          const cand = fileKey(ev.detail, cwd, win, cut);
          if (cand && await isIt(cand)) { found.push({ src, ev, cwd, cand }); break; }
        }
      }
    }
    const placeOf = ({ src, ev }) => ({ t: ev.t, main: src.agentId === null ? 0 : 1, l: ev.l });
    found.sort((a, b) => inOrder(placeOf(a), placeOf(b)));
    const kept = found.slice(-EDITS_KEPT);
    const turns = this.storyOf(e.session).turns;
    const kind = maskKindOf(nameOf(c.abs)) ?? maskKindOf(realName);
    const show = (x) => (this.mask ? asText(this.masked(x)) : x);
    const calls = [];
    const keys = [];       // where each call stands, in the order the calls are sorted by
    for (const { src, ev, cwd, cand } of kept) {
      const head = {
        tool: ev.name, line: ev.l, ts: ev.t ?? null, turn: src.agentId === null ? turnAtLine(turns, ev.l) : turnAtTime(turns, ev.t),
        agentId: src.agentId, agent: src.agent, failed: ev.err === true, pending: !ev.done && !ev.err,
      };
      if (src.agentId !== null && head.turn !== null) head.turnBy = 'time';
      const got = await toolInputOf(src, ev);
      const key = placeOf({ src, ev });
      if (got.why) { calls.push({ ...head, edits: null, content: null, cut: false, bytes: got.bytes ?? null, masked: { values: 0, patterns: 0 }, why: got.why }); keys.push(key); continue; }
      // The path again, as the input wrote it: what the model kept of it only found the call.
      const again = fileKey(filePathOf(got.input), cwd, win);
      if (!again || (again.key !== cand.key && !(await isIt(again)))) continue;
      const { edits, content, cell, source } = editOf(ev.name, got.input);
      const m = maskAndCut(edits ? edits.flatMap((x) => [x.old, x.new]) : [cell ? source : content], kind, EDIT_BYTES, show);
      calls.push({
        ...head,
        edits: edits ? edits.map((x, i) => ({ old: m.texts[2 * i], new: m.texts[2 * i + 1], all: x.all })) : null,
        content: edits || cell ? null : m.texts[0], ...(cell ? { cell: { ...cell, source: m.texts[0] } } : {}),
        cut: m.cut, bytes: m.bytes, masked: m.masked, why: null,
      });
      keys.push(key);
    }
    // Only edit and write calls are listed: a shell command can change the file too. Each call says how many commands
    // that change project files (as shell.js read them, kept on the session models) ran since the call listed before it,
    // in the order the calls are in. A command denied before it ran is not one; one that ran and failed is.
    const shells = sources.flatMap((src) => src.s.commands.filter((x) => x.mutating && !x.denied && Number.isInteger(x.line))
      .map((x) => ({ t: x.ts, main: src.agentId === null ? 0 : 1, l: x.line }))).sort(inOrder);
    for (let i = 0, j = 0; i < calls.length; i += 1) {
      let n = 0;
      for (; j < shells.length && inOrder(shells[j], keys[i]) < 0; j += 1) if (i > 0 && inOrder(keys[i - 1], shells[j]) < 0) n += 1;
      calls[i].shellsBefore = n;
    }
    const earlier = found.length - kept.length;
    return { path: under?.abs ?? c.abs, calls, total: earlier + calls.length, earlier };
  }

  /**
   * The fleet's background work: per session, its running and unknown runs, shells and monitors always, and those that
   * ended since `since` (by default the last FLEET_SINCE_MS). Sessions with running work first, then those with unknown
   * work, then those with ended work only, each by their latest work; at most FLEET_SESSIONS sessions, half of them for
   * each of the two kinds (open work, ended work only) and the room one leaves for the other, with how many of each are
   * left out (`moreOf`, and `more` their sum). Per session every running and unknown job with at most FLEET_EACH ended
   * jobs of each kind (the newest), with how many more ended ones there are.
   * The counts are the session's own (jobCounts over all of its work), as the board shows them.
   * @param {{since?:number}} [o]
   */
  fleetJobs({ since } = {}) {
    const now = this.now();
    const from = num(since) ?? now - FLEET_SINCE_MS;
    const out = [];
    for (const e of this.entries.values()) {
      if (e.stub || e.session.lines === 0) continue;
      let jobs;
      try { jobs = this.jobsFor(e); } catch { continue; }
      const at = (j) => j.endTs ?? j.startTs ?? e.session.lastTs ?? 0;
      const open = (j) => j.status === 'running' || j.status === 'unknown';
      // Running and unknown work is listed whatever the cap: the cap and the count of older ones are of ended work.
      const newest = (list) => {
        const ended = list.filter((j) => !open(j) && at(j) >= from);
        const keep = new Set(ended.slice(-FLEET_EACH));
        return { list: list.filter((j) => open(j) || keep.has(j)), more: Math.max(0, ended.length - FLEET_EACH) };
      };
      const runs = newest(jobs.runs);
      const shells = newest(jobs.shells);
      const monitors = newest(jobs.monitors);
      const all = [...runs.list, ...shells.list, ...monitors.list];
      if (!all.length) continue;
      let sum = null;
      try { sum = this.summary(e, jobs); } catch { /* listed by its id, as the overview lists it with the reason */ }
      out.push({
        id: e.id, project: sum?.project ?? this.projectOf(e), name: sum?.name ?? null, branch: sum?.branch ?? null, title: sum?.title ?? e.id.slice(0, 8),
        state: sum?.status?.state ?? null, lastTs: e.session.lastTs ?? null, counts: jobs.counts, restartAt: jobs.restartAt,
        runs: runs.list.map((r) => ({
          runId: r.runId, taskId: r.taskId, label: r.label, status: r.status, basis: r.basis, startTs: r.startTs, endTs: r.endTs, lostInRestart: r.lostInRestart,
          totals: r.totals, summary: r.summary, error: r.error, phases: r.phases.map((p) => ({ title: p.title, agents: p.agents.length })),
        })),
        shells: shells.list.map((x) => ({ taskId: x.taskId, cmd: x.cmd, desc: x.desc, status: x.status, basis: x.basis, by: x.by, exit: x.exit, startTs: x.startTs, endTs: x.endTs })),
        monitors: monitors.list.map((m) => ({ taskId: m.taskId, desc: m.desc, status: m.status, basis: m.basis, by: m.by, events: m.events, lastEvent: m.lastEvent, lastEventTs: m.lastEventTs, startTs: m.startTs, endTs: m.endTs, expiresAt: m.expiresAt })),
        more: { runs: runs.more, shells: shells.more, monitors: monitors.more },
        running: all.some((j) => j.status === 'running'), unknown: all.some((j) => j.status === 'unknown'), latest: Math.max(...all.map(at)),
      });
    }
    // Open work (a running job, or one nobody can say ended) and ended work only each have their own half of the cap,
    // and the room one kind leaves goes to the other: a job left unknown when its session exited weeks ago stays
    // unknown, and a fleet of those does not push out what ended an hour ago, a failure included. Open work is listed
    // first: running work, then unknown work (whose time is when it started, which can be long before the rest), then
    // ended work, each by its latest work.
    const rank = (s) => (s.running ? 2 : s.unknown ? 1 : 0);
    out.sort((a, b) => rank(b) - rank(a) || b.latest - a.latest);
    const open = out.filter((s) => rank(s) > 0);
    const ended = out.filter((s) => rank(s) === 0);
    const endedKept = Math.min(ended.length, Math.max(FLEET_SESSIONS / 2, FLEET_SESSIONS - open.length));
    const openKept = Math.min(open.length, FLEET_SESSIONS - endedKept);
    const moreOf = { open: open.length - openKept, ended: ended.length - endedKept };
    return { since: from, now, sessions: [...open.slice(0, openKept), ...ended.slice(0, endedKept)], more: moreOf.open + moreOf.ended, moreOf };
  }

  /**
   * The human saw the session as it reads (G-N3): a turn only Claude Code's Interrupt report says was cut was seen up to
   * the cut, as the same turn with its Esc recorded is — so its review, its unread and its rest are cleared by opening it.
   * Never later than now: a report stamped ahead of the tower's clock must not hide the next report (V-9a).
   */
  markSeen(id) {
    const e = this.entries.get(id);
    if (!e) return false;
    const now = this.now();
    e.seen = Math.min(asRead(e.session, { hook: { interruptedAt: e.hook.interruptedAt } }).lastTs ?? now, now);
    this.state.markSeen(id, e.seen);
    e.sig = this.signature(e);
    return true;
  }

  /**
   * Re-reads one session right after the API changed something about it. An archived entry is woken first, as detail()
   * wakes one: a hook or a human acting on a session says it is live, and a stub is never read (refreshEntry). So the
   * touch a route makes before it files an answer request is the tower's first read of the session, and the Answered
   * lines already there are an earlier run's while the hook's line for this request comes after it (D92, P7a N1).
   */
  async touch(id) {
    const e = this.entries.get(id);
    if (!e) return;
    e.stub = false;
    await this.refresh(e); this.noteStop(e); this.noteHandedOver(e); this.noteAnswers(e); this.observeWake(e); e.sig = this.signature(e);
  }

  /**
   * Case-insensitive substring search over prompts, assistant text and tool labels, in every loaded
   * session and in its subagents' transcripts. The most recently active session comes first and
   * none contributes more than SEARCH_PER_SESSION hits (its latest ones), so one long session
   * cannot fill the answer. A query is two characters, or one that is not ASCII — a single Korean
   * or Chinese syllable is a word.
   * @returns {{hits:{id:string, agentId:string|null, title:string, project:string, line:number, ts:number|null, kind:string, excerpt:string}[], truncated:boolean}}
   *   truncated: more matched than were returned
   */
  searchPage(query, limit = 60) {
    const q = asText(query).trim().toLowerCase();
    const max = Math.max(1, Math.trunc(num(limit) ?? 60));
    const hits = [];
    let truncated = false;
    if (q.length < 2 && !/[^\x00-\x7f]/.test(q)) return { hits, truncated };
    const loaded = [...this.entries.values()].filter((e) => !e.stub).sort((a, b) => (b.session.lastTs ?? 0) - (a.session.lastTs ?? 0));
    for (const e of loaded) {
      const found = [];
      for (const [agentId, session] of [[null, e.session], ...[...e.agents.values()].map((a) => [a.agentId, a.session])]) {
        for (const ev of session.events) {
          const text = ev.k === 'P' || ev.k === 'A' ? ev.text : ev.k === 'U' ? `${ev.label} ${ev.detail}` : null;
          if (!text) continue;
          const at = text.toLowerCase().indexOf(q);
          if (at !== -1) found.push({ agentId, ev, text, at });
        }
      }
      if (!found.length) continue;
      if (hits.length >= max) { truncated = true; break; }
      found.sort((a, b) => (b.ev.t ?? 0) - (a.ev.t ?? 0));
      const room = Math.min(SEARCH_PER_SESSION, max - hits.length);
      if (found.length > room) truncated = true;
      for (const { agentId, ev, text, at } of found.slice(0, room)) {
        hits.push({ id: e.id, agentId, title: sessionTitle(e.session), project: baseName(e.session.cwd), line: ev.l, ts: ev.t, kind: ev.k, excerpt: text.slice(Math.max(0, at - 40), at + q.length + 80).replace(/\s+/g, ' ') });
      }
    }
    return { hits, truncated };
  }

  /**
   * searchPage() for callers that expect a list: the hits, with `truncated` on the array itself
   * (not enumerable, so the list still compares and serialises as a plain array of hits).
   */
  search(query, limit = 60) {
    const { hits, truncated } = this.searchPage(query, limit);
    return Object.defineProperty(hits, 'truncated', { value: truncated });
  }

  /**
   * errors: sessions whose last refresh failed, with the reason · recordErrors: records the reducer
   * could not digest, in the sessions' transcripts and in their subagents' (a bug in the parser, not in the transcript).
   */
  health() {
    const drift = {};
    const errors = [];
    let badLines = 0; let recordErrors = 0; let loaded = 0; let archived = 0; let hooked = 0;
    for (const e of this.entries.values()) {
      if (e.stub) { archived += 1; continue; }
      loaded += 1; badLines += e.session.badLines;
      if (e.error) errors.push({ id: e.id, message: e.error });
      recordErrors += e.session.errors;
      for (const a of e.agents.values()) recordErrors += a.session.errors;
      if (e.hook.count) hooked += 1;
      for (const [k, n] of Object.entries(e.session.drift.unknown)) tally(drift, k, n);
      // Run records and journals that could not be read, or say what is not known here (src/store/jobs.js).
      for (const [k, n] of Object.entries(e.runs.drift())) tally(drift, k, n);
    }
    return { roots: this.roots.map((root) => ({ root, exists: fs.existsSync(path.join(root, 'projects')), registry: this.registryRoots.has(root) })), sessions: loaded, archived, hooked, badLines, recordErrors, errors, drift, stateHome: this.state.home };
  }
}
