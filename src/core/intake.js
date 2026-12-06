// What Claude Code hands its status line command on stdin, read once (D44). This module is the only reader of that
// format: everything else sees the intake record it makes — numbers and short words about one session that no other
// surface carries (the exact context window, the cost as Claude Code counts it, the rate limits, the open pull request,
// the effort level, the worktree) — and the few facts the status line prints when no tower runs. A string is kept to
// NAME_KEEP characters, a link only when it is https, a word only when it is a short word; whatever the input holds
// beyond the keys read here is counted, never kept. No I/O and no clock: the time is the caller's.
import { NAME_KEEP } from './text.js';

export const INTAKE_SCHEMA = 'centaur.intake/1';
/** Keys the input is known to carry (docs/GROUND-TRUTH.md §5): the documented ones and the few read in the binary. */
const KNOWN = {
  '': ['session_id', 'session_name', 'prompt_id', 'transcript_path', 'cwd', 'model', 'workspace', 'version', 'output_style', 'cost',
    'context_window', 'exceeds_200k_tokens', 'prompt_cache', 'fast_mode', 'effort', 'thinking', 'rate_limits', 'vim', 'agent', 'pr',
    'worktree', 'scratchpad_dir', 'agent_id', 'agent_type', 'remote'],
  model: ['id', 'display_name'],
  workspace: ['current_dir', 'project_dir', 'added_dirs', 'git_worktree', 'repo', 'cloud_dir'],
  cost: ['total_cost_usd', 'total_duration_ms', 'total_api_duration_ms', 'total_lines_added', 'total_lines_removed'],
  context_window: ['total_input_tokens', 'total_output_tokens', 'context_window_size', 'used_percentage', 'remaining_percentage', 'current_usage'],
  rate_limits: ['five_hour', 'seven_day', 'spend_limit'],
  effort: ['level'],
  pr: ['number', 'url', 'review_state', 'kind'],
  worktree: ['name', 'path', 'branch', 'original_cwd', 'original_branch'],
};
const UNKNOWN_KEEP = 20;
/** A transcript path longer than this is not one (it is only looked at, for its time: never kept). */
const PATH_MAX = 4096;
/** The largest context window believed (tokens): a bigger number is a mistake, not a window. */
const WINDOW_MAX = 100_000_000;
const PR_STATES = new Set(['approved', 'pending', 'changes_requested', 'draft']);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
/** A string as kept: at most NAME_KEEP characters, never cut through a surrogate pair; null for anything else or nothing. */
function str(v) {
  if (typeof v !== 'string' || !v) return null;
  if (v.length <= NAME_KEEP) return v;
  let out = '';
  for (const ch of v) { if (out.length + ch.length > NAME_KEEP - 1) break; out += ch; }
  return `${out}…`;
}
const pct = (v) => (finite(v) && v >= 0 && v <= 100 ? Math.round(v * 10) / 10 : null);
const whole = (v, max = Number.MAX_SAFE_INTEGER) => (finite(v) && Number.isInteger(v) && v >= 0 && v <= max ? v : null);
const usd = (v) => (finite(v) && v >= 0 && v < 1e7 ? v : null);
/** A time Claude Code gives in epoch seconds, kept in milliseconds as every other time here is. */
const epoch = (v) => (finite(v) && v > 0 && v < 1e11 ? Math.round(v * 1000) : null);
/** A short word: a version, an effort level. */
const word = (v, re) => (typeof v === 'string' && re.test(v) ? v : null);
const httpsUrl = (v) => (typeof v === 'string' && v.length <= NAME_KEEP && /^https:\/\/[^\s"<>\\^`{|}]+$/i.test(v) ? v : null);

/** Every key of `obj` this module does not read, as "section.key". */
function unknownKeys(input) {
  const out = [];
  for (const [section, keys] of Object.entries(KNOWN)) {
    const obj = section ? input[section] : input;
    if (!isObject(obj)) continue;
    for (const k of Object.keys(obj)) if (!keys.includes(k)) out.push(section ? `${section}.${k}` : k);
  }
  return out;
}

/** The record's fields from the parts of an input (or of a record read back): each checked again, whatever wrote it. */
function fields({ version, model, effort, window, usedPct, cost, rate, pr, worktree }) {
  const prOut = pr && (whole(pr.number) !== null || httpsUrl(pr.url) !== null)
    ? { number: whole(pr.number), url: httpsUrl(pr.url), state: PR_STATES.has(pr.state) ? pr.state : null, ...(pr.kind === 'mr' ? { kind: 'mr' } : {}) }
    : null;
  const wt = worktree && (str(worktree.name) || str(worktree.branch)) ? { name: str(worktree.name), branch: str(worktree.branch) } : null;
  return {
    version: word(version, /^[0-9A-Za-z][0-9A-Za-z.+-]{0,31}$/),
    model: str(model),
    effort: word(effort, /^[a-z][a-z0-9_-]{0,15}$/),
    context: { window: whole(window, WINDOW_MAX) || null, usedPct: pct(usedPct) },
    cost: { usd: usd(cost?.usd), linesAdded: whole(cost?.linesAdded), linesRemoved: whole(cost?.linesRemoved) },
    rate: { fiveHourPct: pct(rate?.fiveHourPct), fiveHourResetsAt: rate?.fiveHourResetsAt ?? null, sevenDayPct: pct(rate?.sevenDayPct), sevenDayResetsAt: rate?.sevenDayResetsAt ?? null },
    pr: prOut,
    worktree: wt,
  };
}

/**
 * Reads what Claude Code gave the status line.
 * @param {string|object} json the stdin text, or the object it parses to
 * @param {{at?:number}} [opts] at: the caller's time, written into the record
 * @returns {{sessionId:string|null, transcriptPath:string|null, cwd:string|null, name:string|null, modelName:string|null,
 *   remote:boolean, record:object, unknownKeys:string[]}|null} null when the input is not a JSON object. `record` is the
 *   intake (`centaur.intake/1`); the other fields are for the line printed now and are not kept.
 */
export function intakeOf(json, { at = null } = {}) {
  let input = json;
  if (typeof json === 'string') { try { input = JSON.parse(json); } catch { return null; } }
  if (!isObject(input)) return null;
  const o = (v) => (isObject(v) ? v : {});
  const cw = o(input.context_window);
  const cost = o(input.cost);
  const rl = o(input.rate_limits);
  const five = o(rl.five_hour);
  const seven = o(rl.seven_day);
  const pr = isObject(input.pr) ? input.pr : null;
  const unknown = unknownKeys(input);
  const record = {
    schema: INTAKE_SCHEMA,
    at: finite(at) ? at : null,
    ...fields({
      version: input.version,
      model: o(input.model).id ?? o(input.model).display_name,
      effort: o(input.effort).level,
      window: cw.context_window_size,
      usedPct: cw.used_percentage,
      cost: { usd: cost.total_cost_usd, linesAdded: cost.total_lines_added, linesRemoved: cost.total_lines_removed },
      rate: { fiveHourPct: five.used_percentage, fiveHourResetsAt: epoch(five.resets_at), sevenDayPct: seven.used_percentage, sevenDayResetsAt: epoch(seven.resets_at) },
      pr: pr && { number: pr.number, url: pr.url, state: pr.review_state, kind: pr.kind },
      worktree: isObject(input.worktree) ? input.worktree : null,
    }),
    unknown: unknown.length,
  };
  return {
    sessionId: typeof input.session_id === 'string' && input.session_id.length <= 128 ? input.session_id : null,
    transcriptPath: typeof input.transcript_path === 'string' && input.transcript_path.length > 0 && input.transcript_path.length <= PATH_MAX && !input.transcript_path.includes('\0') ? input.transcript_path : null,
    cwd: str(o(input.workspace).current_dir) ?? str(input.cwd),
    name: str(input.session_name),
    modelName: str(o(input.model).display_name) ?? record.model,
    remote: isObject(input.remote),
    record,
    unknownKeys: unknown.slice(0, UNKNOWN_KEEP).map((k) => (k.length > 64 ? `${k.slice(0, 63)}…` : k)),
  };
}

/**
 * An intake record read back from disk, checked as if it were new: the same fields, each held to the same rules,
 * or null when it is not a record of this schema. What a file says is never trusted further than that.
 * @param {unknown} stored
 */
export function checkIntake(stored) {
  if (!isObject(stored) || stored.schema !== INTAKE_SCHEMA || !finite(stored.at)) return null;
  const o = (v) => (isObject(v) ? v : {});
  const rate = o(stored.rate);
  const ms = (v) => (finite(v) && v > 0 && v < 1e14 ? v : null);
  return {
    schema: INTAKE_SCHEMA,
    at: stored.at,
    ...fields({
      version: stored.version, model: stored.model, effort: stored.effort,
      window: o(stored.context).window, usedPct: o(stored.context).usedPct,
      cost: o(stored.cost),
      rate: { fiveHourPct: rate.fiveHourPct, fiveHourResetsAt: ms(rate.fiveHourResetsAt), sevenDayPct: rate.sevenDayPct, sevenDayResetsAt: ms(rate.sevenDayResetsAt) },
      pr: isObject(stored.pr) ? stored.pr : null,
      worktree: isObject(stored.worktree) ? stored.worktree : null,
    }),
    unknown: whole(stored.unknown) ?? 0,
  };
}

/** The part of a record that says what the session is, without its time: two records with the same are the same news. */
const body = (r) => JSON.stringify({ ...r, at: null });
const prKey = (r) => JSON.stringify(r?.pr ?? null);

/**
 * An intake written this long before its session's last assistant record still speaks for the session. Claude Code
 * runs the status line some 300 ms after an assistant message, and not for a tool result, a prompt, an attachment or a
 * system record (GROUND-TRUTH §5); the intake is written at most every 5 s (intakeDue). So one that is current trails
 * the last assistant record by seconds, however long the transcript is quiet or moves on by other records; one that
 * trails it by more was written before the session went on without a status line (resumed in an editor's panel, under
 * `claude -p`, or after the setting was removed).
 */
export const INTAKE_SLACK_MS = 30_000;
/**
 * When the status line has nothing new to say but the transcript has moved on this far past its intake, the intake is
 * written again, so that it still speaks for the session after an assistant message that brought no news (half the
 * slack: the status line runs some 300 ms after each such message). Over a transcript that has not moved, the same news
 * is not written again.
 */
export const INTAKE_RESTAMP_MS = 15_000;

/**
 * Whether a session's intake speaks for it now: its process is alive, the intake was written by that process (no
 * earlier than it started), and no earlier than the main transcript's last assistant record less INTAKE_SLACK_MS.
 * Otherwise the transcript says what the context is, and the cost the intake holds is only the last one known. An intake
 * written before the live process started is an earlier process's: the session was resumed since, and until its status
 * line runs (if one runs there at all) nothing has said what the new process holds, however few records it has written.
 * An intake stamped later than the reader's now (a clock that was ahead) proves nothing, as a glance or a rate report
 * from the future does not (readGlance, accountRate).
 * @param {object|null} record checkIntake() @param {{alive:boolean, liveSince?:number|null, changedAt?:number|null, now:number}} o
 *   liveSince: when the session's live process started (the registry's `startedAt`; none known, 0, or later than now:
 *   not held against the intake) · changedAt: when the main transcript's last assistant record was written, by its own
 *   time (none known, or later than now: the intake's age is not held against it) · now: the reader's clock (none:
 *   nothing can be judged, and the intake does not apply)
 */
export function intakeApplies(record, { alive, liveSince = null, changedAt = null, now }) {
  if (!isObject(record) || !finite(record.at) || alive !== true || !finite(now) || record.at > now) return false;
  if (finite(liveSince) && liveSince > 0 && liveSince <= now && record.at < liveSince) return false;
  return !finite(changedAt) || changedAt > now || record.at >= changedAt - INTAKE_SLACK_MS;
}

/**
 * Whether a new record is to be written over the last one: at most once per `everyMs` while it says something new,
 * at once when the context window or the pull request changed. When it says nothing new, only once the transcript has
 * moved on INTAKE_RESTAMP_MS past the last one, so that it still speaks for the session (intakeApplies): a status line
 * with nothing new to say about a quiet session writes nothing, however often it runs.
 * @param {object|null} prev the record written last (checkIntake) @param {object} next @param {number} now
 * @param {{everyMs?:number, changedAt?:number|null}} [o] changedAt: when the session's transcript last changed (its
 *   file's time, by the writer's clock); unknown, or later than now, it is no reason to write
 */
export function intakeDue(prev, next, now, { everyMs = 5000, changedAt = null } = {}) {
  if (!prev) return true;
  if (prev.context?.window !== next.context?.window || prKey(prev) !== prKey(next)) return true;
  if (now < prev.at) return true;
  if (body(prev) === body(next)) return finite(changedAt) && changedAt <= now && changedAt - prev.at >= INTAKE_RESTAMP_MS;
  return now - prev.at >= everyMs;
}
