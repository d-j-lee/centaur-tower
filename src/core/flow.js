// What the page reads of a long session without the whole of it (D38): a row per turn, the decisions the human and the
// session made, and a lite detail that carries those instead of every step and every command. The whole of a turn is
// one request away (turnOf). Pure: the story, the commands and the desk's records come in, plain data goes out.
import { EDIT_TOOLS, askKind } from './tools.js';
import { VERIFYING } from './shell.js';
import { asText, clip, firstLine } from './text.js';
import { agentCounts } from './jobs.js';

/** Rows the lite detail carries at once: older ones come a page at a time (`before`). */
export const INDEX_PAGE = 400;
const CHANGED_KEPT = 8;
const PHASES_KEPT = 12;
const PROMPT_HEAD = 300;
/** How much of a report a row carries: enough for its first section, folded, in the Reports tab. */
const REPORT_HEAD = 600;
const TITLE_KEEP = 160;
const DECISION_TEXT = 240;
const DECISIONS_KEPT = 200;
const FILES_KEPT = 50;
const COMMAND_HEAD = 200;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
/** A check's outcome as evidence words it: a masked exit proves nothing either way, so it stays masked. */
const outcomeOf = (c) => (c.masked ? 'masked' : c.ok ? 'pass' : 'fail');
/** A check that finished in the foreground (as src/core/evidence.js counts them). */
const finished = (c) => isObj(c) && VERIFYING.has(c.category) && typeof c.ok === 'boolean' && c.background !== true;

/** A report cut at a line break before `max`, so the head is whole lines of markdown. */
function reportHead(text, max = REPORT_HEAD) {
  const s = asText(text);
  if (s.length <= max) return { text: s, length: s.length, cut: false };
  const at = s.lastIndexOf('\n', max);
  return { text: s.slice(0, at > max / 3 ? at : max), length: s.length, cut: true };
}

/** The leading and trailing compaction phases of a turn: what happened between it and its neighbours. */
function compactEdges(phases) {
  let lead = 0;
  while (lead < phases.length && phases[lead]?.src === 'compact') lead += 1;
  let trail = 0;
  while (trail < phases.length - lead && phases[phases.length - 1 - trail]?.src === 'compact') trail += 1;
  return { lead, trail };
}
const compactOf = (p) => (p ? { line: p.line ?? null, ts: p.start ?? null, preTokens: finite(p.preTokens) ? p.preTokens : null, trigger: asText(p.trigger) || null } : null);

/**
 * One row per turn: what the turn list shows and what tells the page a turn it has open changed.
 * @param {{turns:object[]}} story buildStory()
 * @param {{commands?:object[], seenAt?:number|null}} [o] commands: the session's (src/core/session.js) · seenAt: when the human last looked
 */
export function turnIndex(story, { commands = [], seenAt = null } = {}) {
  const turns = list(story?.turns);
  // Commands in line order, walked once alongside the turns: a turn owns the lines from its own to the next turn's.
  const runs = list(commands).filter(finished).sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  let k = 0;
  const looked = finite(seenAt) && seenAt > 0 ? seenAt : null;
  const rows = [];
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    const next = turns[i + 1];
    const phases = list(turn.phases);
    const { lead, trail } = compactEdges(phases);
    const prev = i > 0 ? list(turns[i - 1].phases) : [];
    const prevTrail = i > 0 ? compactEdges(prev).trail : 0;
    // A compaction between two turns is shown before the later one: the one the turn before ended on, or the one it opened with.
    const between = prevTrail ? prev[prev.length - 1] : lead ? phases[lead - 1] : null;
    const own = phases.slice(lead && !prevTrail ? lead : 0, next && trail ? phases.length - trail : phases.length);

    const checks = [];
    const end = next ? next.line : Infinity;
    while (k < runs.length && (runs[k].line ?? 0) < turn.line) k += 1;
    for (; k < runs.length && (runs[k].line ?? 0) < end; k += 1) {
      const c = runs[k];
      const at = checks.findIndex((x) => x.cat === c.category && !!x.elsewhere === (c.elsewhere === true));
      const check = c.elsewhere === true ? { cat: c.category, outcome: outcomeOf(c), elsewhere: true } : { cat: c.category, outcome: outcomeOf(c) };
      if (at >= 0) checks[at] = check; else checks.push(check);      // the latest run of a kind in this turn says how it stands
    }

    const changed = [];
    let changedMore = 0;
    const seen = new Set();
    for (const p of phases) for (const step of list(p.steps)) {
      if (step.cls !== 'edit') continue;
      for (const item of list(step.items)) {
        const file = asText(item.detail);
        if (item.err || !file || seen.has(file)) continue;
        seen.add(file);
        if (changed.length < CHANGED_KEPT) changed.push(file); else changedMore += 1;
      }
    }

    const stats = turn.stats ?? {};
    const final = turn.final && typeof turn.final === 'object' ? { line: turn.final.line ?? null, ...reportHead(turn.final.text) } : null;
    const prompt = asText(turn.prompt);
    const row = {
      n: turn.n, line: turn.line, start: turn.start, end: turn.end, human: turn.human === true, wake: turn.wake ?? null, state: turn.state,
      ms: finite(turn.ms) ? turn.ms : null,
      stats: { tools: stats.tools ?? 0, edits: stats.edits ?? 0, errors: stats.errors ?? 0 },
      prompt: prompt.length > PROMPT_HEAD ? clip(prompt, PROMPT_HEAD) : prompt, final,
      phases: own.slice(0, PHASES_KEPT).map((p) => ({ title: p.title == null ? null : clip(p.title, TITLE_KEEP), src: p.src, errors: p.errors ?? 0 })),
      changed, checks, compactBefore: compactOf(between),
      unread: looked !== null && finite(turn.end ?? turn.start) && (turn.end ?? turn.start) > looked,
    };
    if (turn.slash) row.slash = true;
    if (typeof turn.status === 'string' && turn.status) row.status = turn.status;      // how a task that woke the session ended
    if (prompt.length > PROMPT_HEAD) row.promptLength = prompt.length;
    if (own.length > PHASES_KEPT) row.phasesMore = own.length - PHASES_KEPT;
    if (changedMore) row.changedMore = changedMore;
    if (stats.compactions) row.compactions = stats.compactions;
    rows.push(row);
  }
  return rows;
}

/**
 * Consecutive automatic turns (two or more) as one row: what started them, by kind, and what a reader must not miss —
 * their errors and edits, and whether any moved since the human last looked. Human turns and a lone automatic turn stay.
 * @returns {object[]} rows, some of them { auto: true, from, to, count, byKind, stats, unread, start, end, state, turns }
 */
export function foldAuto(rows) {
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length >= 2) {
      const byKind = {};
      const stats = { tools: 0, edits: 0, errors: 0 };
      for (const r of run) {
        const kind = r.wake ?? 'other';
        byKind[kind] = (byKind[kind] ?? 0) + 1;
        for (const key of Object.keys(stats)) stats[key] += r.stats?.[key] ?? 0;
      }
      const last = run.at(-1);
      out.push({
        auto: true, from: run[0].n, to: last.n, count: run.length, byKind, stats, unread: run.some((r) => r.unread),
        start: run[0].start, end: last.end, state: last.state, line: run[0].line, turns: run.map((r) => r.n),
        compactBefore: run[0].compactBefore ?? null,
      });
    } else out.push(...run);
    run = [];
  };
  for (const r of list(rows)) {
    // A compaction before a turn is a row of its own on the page: an automatic run does not swallow it.
    if (!r.human && !(r.compactBefore && run.length)) { run.push(r); continue; }
    flush();
    if (!r.human) run.push(r); else out.push(r);
  }
  flush();
  return out;
}

/** The number of the turn a record line falls in (turns are in line order). */
function turnAtLine(turns, line) {
  if (!finite(line)) return null;
  let lo = 0;
  let hi = turns.length - 1;
  let found = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((turns[mid].line ?? 0) <= line) { found = turns[mid].n; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}
/** The number of the turn that was running at a time. */
function turnAtTime(turns, ts) {
  if (!finite(ts)) return null;
  let found = null;
  for (const t of turns) { if (finite(t.start) && t.start <= ts) found = t.n; else if (finite(t.start)) break; }
  return found;
}

const askOutcome = (kind, item) => (item.err ? 'rejected' : item.done || item.orphan === false && item.rl != null ? (kind === 'plan' ? 'approved' : 'answered') : 'open');

/**
 * What was decided in this session, in time order: the human's prompts and steers, the items they queued (with what
 * became of them), the approval requests they settled or that went back to the terminal (with the reason, as a code
 * the page words), north stars they pinned, the questions and plans the session put to them, and compactions.
 * @param {{intents?:object[], story?:{turns:object[]}, directives?:object[], approvalsDecided?:object[], northStar?:object|null}} o
 * @returns {{ts:number|null, kind:string, line:number|null, text:string|null, outcome:string|null, ref:number|null, reason?:string|null, id?:string}[]}
 */
export function decisionsOf({ intents = [], story = null, directives = [], approvalsDecided = [], northStar = null } = {}) {
  const turns = list(story?.turns);
  const out = [];
  for (const i of list(intents)) {
    if (!isObj(i)) continue;
    out.push({ ts: finite(i.ts) ? i.ts : null, kind: i.queued ? 'steer' : 'prompt', line: finite(i.line) ? i.line : null, text: clip(i.text, DECISION_TEXT), outcome: null, ref: turnAtLine(turns, i.line) });
  }
  // A directive the story shows delivered: where it landed, by its id.
  const landed = new Map();
  for (const t of turns) for (const p of list(t.phases)) {
    if (p.src === 'directive') {
      const id = list(p.directives)[0] ?? null;
      const entry = { ts: finite(p.start) ? p.start : null, line: finite(p.line) ? p.line : null, ref: t.n, text: p.text ?? p.title ?? null };
      if (id && !landed.has(id)) landed.set(id, entry);
      else if (!id) out.push({ ...entry, kind: 'directive', text: clip(entry.text, DECISION_TEXT), outcome: 'delivered' });
    }
    if (p.src === 'compact') out.push({ ts: finite(p.start) ? p.start : null, kind: 'compact', line: finite(p.line) ? p.line : null, text: null, outcome: asText(p.trigger) || null, ref: t.n, tokens: finite(p.preTokens) ? p.preTokens : null });
    for (const step of list(p.steps)) for (const item of list(step.items)) {
      const kind = askKind(item.name);
      if (!kind) continue;
      const text = kind === 'plan' ? firstLine(item.detail, DECISION_TEXT) : clip(item.label, DECISION_TEXT);
      out.push({ ts: finite(item.t) ? item.t : null, kind, line: finite(item.l) ? item.l : null, text, outcome: askOutcome(kind, item), ref: t.n });
    }
  }
  for (const d of list(directives)) {
    if (!isObj(d)) continue;
    const at = landed.get(d.id);
    landed.delete(d.id);
    const ts = finite(d.deliveredAt) ? d.deliveredAt : finite(d.queuedAt) ? d.queuedAt : at?.ts ?? null;
    out.push({ ts, kind: d.when === 'turnEnd' ? 'queued' : 'directive', line: at?.line ?? null, text: clip(d.text, DECISION_TEXT), outcome: asText(d.status) || null, ref: at?.ref ?? null, reason: asText(d.heldWhy) || null, id: d.id });
  }
  for (const [id, at] of landed) out.push({ ts: at.ts, kind: 'directive', line: at.line, text: clip(at.text, DECISION_TEXT), outcome: 'delivered', ref: at.ref, id });
  for (const a of list(approvalsDecided)) {
    if (!isObj(a)) continue;
    const ts = finite(a.decidedAt) ? a.decidedAt : finite(a.requestedAt) ? a.requestedAt : null;
    // A withdrawal's note is the tower's or the hook's reason (a code the page words); a denial's is the human's own words.
    const back = a.decision === 'withdrawn' || a.decision === 'expired';
    out.push({ ts, kind: 'approval', line: null, text: clip(a.head ?? a.command, DECISION_TEXT), outcome: asText(a.decision) || null, ref: turnAtTime(turns, a.requestedAt ?? ts), reason: back ? asText(a.note) || null : null, id: a.id ?? undefined, rule: a.rule ?? null, by: a.decidedBy ?? null });
  }
  if (isObj(northStar) && northStar.source !== 'first-prompt' && asText(northStar.text)) {
    const ts = finite(northStar.updatedAt) ? northStar.updatedAt : null;
    out.push({ ts, kind: 'north', line: null, text: clip(northStar.text, DECISION_TEXT), outcome: asText(northStar.source) || null, ref: turnAtTime(turns, ts) });
  }
  // In time order; what has no time keeps its place among its own kind, at the start.
  return out.map((d, i) => [d, i]).sort((a, b) => (a[0].ts ?? -Infinity) - (b[0].ts ?? -Infinity) || a[1] - b[1]).map(([d]) => d);
}

/** What an approval request of this session shows outside the band: its head (D41), never the whole command. */
function approvalHead(a) {
  const command = asText(a.command);
  return {
    id: a.id ?? null, sessionId: a.sessionId ?? null, rule: a.rule ?? null, why: a.why ?? null, tool: a.tool ?? null, agentId: a.agentId ?? null,
    requestedAt: a.requestedAt ?? null, deadline: a.deadline ?? null, head: command.slice(0, COMMAND_HEAD), length: command.length,
    lines: command ? command.split('\n').length : 0,
  };
}

/**
 * A job as a list shows it: what it is, how it stands, on what basis, since when — no phases, no agents, no output. A
 * monitor says how many events it reported and when the last came (not what it said), a shell how many bytes its
 * output holds as the store last asked the disk (`outputBytes`, not what it says): the Jobs tab reads again when those
 * move.
 */
const jobHead = (j) => {
  if (!isObj(j)) return null;
  const head = { taskId: j.taskId ?? null, status: j.status ?? null, basis: j.basis ?? null, startTs: j.startTs ?? null, endTs: j.endTs ?? null };
  if (j.runId !== undefined) Object.assign(head, { runId: j.runId, label: clip(j.label, TITLE_KEEP), lostInRestart: j.lostInRestart === true });
  if (j.cmd !== undefined) Object.assign(head, { cmd: clip(j.cmd, COMMAND_HEAD), desc: clip(j.desc, TITLE_KEEP), exit: j.exit ?? null, outputBytes: Number.isSafeInteger(j.outputBytes) ? j.outputBytes : null });
  else if (j.desc !== undefined) head.desc = clip(j.desc, TITLE_KEEP);
  if (j.events !== undefined) Object.assign(head, { events: Number.isInteger(j.events) ? j.events : 0, lastEventTs: j.lastEventTs ?? null });
  return head;
};

/** The story's plain-English words for a task wake that finished (src/core/story.js): the page's default reading of one. */
const TASK_DONE = 'background task finished';

/**
 * A row as the lite detail sends it: what is null, false, zero or empty is left out (the page reads a missing field as
 * that), so a long session's index costs what its turns say, not what they could say. `unread` is left to the page,
 * which compares `end` with the detail's `seenAt` and with when it last showed the session itself.
 */
function slimRow(r) {
  const out = { n: r.n, line: r.line, start: r.start, end: r.end };
  if (r.state !== 'done') out.state = r.state;
  // A turn nobody typed has no words of its own: the page words it from `wake` — a task's from how it ended, which only
  // the tower's plain-English fallback says when the turn carries no `status`.
  if (r.human || !r.wake || (r.wake === 'task' && !r.status && r.prompt !== TASK_DONE)) out.prompt = r.prompt;
  if (r.human) out.human = true;
  if (r.wake) out.wake = r.wake;
  if (r.status) out.status = r.status;
  if (r.slash) out.slash = true;
  const stats = {};
  for (const [k, v] of Object.entries(r.stats ?? {})) if (v) stats[k] = v;
  if (Object.keys(stats).length) out.stats = stats;
  if (r.final) out.final = r.final.cut ? { text: r.final.text, length: r.final.length, cut: true } : { text: r.final.text };
  // A turn of one plain intention is its prompt and its report; a row names the phases of a turn that had several, and
  // always the human's words inside it (a steer, a directive) and a phase that failed — at most three.
  const telling = (p) => p.errors || p.src === 'steer' || p.src === 'directive';
  const named = r.phases.length > 1 ? r.phases : r.phases.filter(telling);
  const phases = named.slice(0, 3).map((p) => Object.fromEntries(Object.entries({ title: p.title, src: p.src, errors: p.errors }).filter(([, v]) => v !== null && v !== undefined && v !== 0)));
  if (phases.length) out.phases = phases;
  if (r.phases.length > 1 && (r.phases.length > phases.length || r.phasesMore)) out.phasesMore = r.phases.length - phases.length + (r.phasesMore ?? 0);
  if (r.changed.length) out.changed = r.changed;
  if (r.changedMore) out.changedMore = r.changedMore;
  if (r.checks.length) out.checks = r.checks;
  if (r.compactBefore) out.compactBefore = r.compactBefore;
  if (r.compactions) out.compactions = r.compactions;
  if (r.promptLength) out.promptLength = r.promptLength;
  return out;
}
/** A file as the deck's lists show it: the path and what was done to it. */
const fileHead = (f) => {
  if (!isObj(f)) return null;
  const out = { path: f.path };
  for (const key of ['reads', 'edits', 'writes', 'added', 'removed']) if (f[key]) out[key] = f[key];
  out.last = f.last ?? null;
  return out;
};
/** The latest check run of each kind, in the order they ran. */
function latestRuns(runs) {
  const all = list(runs).filter(isObj);
  const last = new Map(all.map((r, i) => [r.category, i]));
  return all.filter((r, i) => last.get(r.category) === i);
}
/** A decision as the lite detail sends it: no null fields. */
/** A clipped text without the mark clip() ends it with. */
const unclipped = (s) => { const t = asText(s); return t.endsWith('…') ? t.slice(0, -1) : t; };
/** Two clippings of one prompt (the row's and the ledger's): the shorter starts the longer. */
function samePrompt(a, b) {
  const x = unclipped(a);
  const y = unclipped(b);
  if (!x || !y) return x === y;
  return x.length <= y.length ? y.startsWith(x) : x.startsWith(y);
}

const slimDecision = (d) => Object.fromEntries(Object.entries(d).filter(([, v]) => v !== null && v !== undefined));

/**
 * How many of the session's edit and write calls wait for no result any more: its result came, an error or not, or the
 * session stopped waiting for it. The story's steps of edit calls count their calls and the ones still open: a call
 * leaves the open ones once, and none comes back, so this only grows.
 */
const settledEdits = (turns) => {
  let n = 0;
  for (const turn of turns) for (const phase of list(turn?.phases)) for (const step of list(phase?.steps)) {
    if (step?.cls === 'edit' && finite(step.count) && finite(step.open)) n += step.count - step.open;
  }
  return n;
};

/**
 * The detail a page reads on every change: the summary and the deck's facts, the turn index (a page of it), the last
 * turn whole, the decisions, the evidence without every run, job heads, the top files — and no commands, no steps of
 * older turns, no subagent rows (the full detail, one request away, has those).
 * @param {object} detail Index.detail()
 * @param {{before?:number, limit?:number}} [o] before: rows of turns numbered below this · limit: rows at most
 */
export function liteOf(detail, { before = null, limit = INDEX_PAGE } = {}) {
  if (!isObj(detail)) return null;
  // Left out besides: what the page does not read of the summary (the tool counts, the board's score, the headlines of
  // the intent and the pin) or reads elsewhere here (usage holds the tokens, northStarFull the pin).
  const { story, commands, files, intents, evidenceDetail, jobs, approvals, taskLog, agents, background, tools, tokens: _tokens, intent: _intent, northStar: _northStar, score: _score, ...rest } = detail;
  const turns = list(story?.turns);
  const all = turnIndex(story, { commands, seenAt: detail.seenAt });
  const below = finite(Number(before)) && Number(before) > 0 ? all.filter((r) => r.n < Number(before)) : all;
  const size = Number.isInteger(limit) && limit > 0 ? limit : INDEX_PAGE;
  const index = below.slice(-size);
  const folds = foldAuto(index).filter((r) => r.auto).map(({ turns: _t, compactBefore: _c, line: _l, ...fold }) => fold);
  const shown = new Map(index.map((r) => [r.n, r.prompt]));
  // A prompt whose row is on this page is in the ledger as that row (the page puts the human rows in it): the ledger
  // carries the prompts of older turns only, and everything else. The row and the ledger clip a prompt at different
  // lengths, so the two are the same prompt when one clipped text starts the other.
  const decisions = decisionsOf({ intents, story, directives: detail.directives, approvalsDecided: detail.approvalsDecided, northStar: detail.northStarFull })
    .filter((d) => !(d.kind === 'prompt' && d.ref !== null && shown.has(d.ref) && samePrompt(shown.get(d.ref), d.text))).map(slimDecision);
  const ev = isObj(evidenceDetail) ? evidenceDetail : {};
  const filesList = list(files);
  // Counted as every line counts them (agentCounts): running is what keeps the session at work (atWork, D-L3).
  const counted = agentCounts(list(agents), { since: detail.lastPromptTs });
  const lite = {
    ...rest,
    agents: { total: counted.total, running: counted.running },
    story: { index: index.map(slimRow), folds, last: turns.at(-1) ?? null, total: turns.length, more: below.length > index.length },
    decisions: decisions.slice(-DECISIONS_KEPT),
    // Of the check runs, the latest of each kind, in the order they ran (the deck's table of checks), and the run the
    // state rests on as evidenceFor names it (`restsOn`, src/core/evidence.js restingRun): the deck's gauge names that
    // one. An unclear state's is also `unclearRun`, the run the deck asks to run again.
    evidence: {
      state: ev.state ?? null, checks: ev.checks ?? {}, passed: ev.passed ?? [], last: ev.last ?? null, editsAfter: ev.editsAfter ?? 0, runs: latestRuns(ev.runs),
      restsOn: ev.restsOn ?? null,
      unclearRun: ev.state === 'unclear' ? ev.unclearRun ?? null : null,
    },
    files: filesList.slice(0, FILES_KEPT).map(fileHead),
    filesTotal: filesList.length,
    // Two counts that only grow, kept apart so that neither takes back what the other adds: the edit and write calls the
    // session made, those whose result was an error included (the tool tally counts a call when it is made and takes
    // none back, where a file's own counts take back one that failed; without a tally, the files' own counts), and how
    // many of them have their result (settledEdits()). The Workspace tab reads an open file again when either moves: when
    // a call of it is made, below the top FILES_KEPT too, and when its result comes, in the same scan or a later one,
    // failed or done (its edits panel then says so, where it said the call waited for its result).
    fileCalls: isObj(tools) ? [...EDIT_TOOLS].reduce((sum, name) => sum + (finite(tools[name]) ? tools[name] : 0), 0)
      : filesList.reduce((sum, f) => sum + (finite(f?.edits) ? f.edits : 0) + (finite(f?.writes) ? f.writes : 0), 0),
    fileSettled: settledEdits(turns),
    commandsTotal: list(commands).length,
    approvals: list(approvals).filter(isObj).map(approvalHead),
  };
  if (decisions.length > DECISIONS_KEPT) lite.decisionsMore = decisions.length - DECISIONS_KEPT;
  if (isObj(jobs)) {
    // Counts and heads: the Jobs tab reads the whole of them from its own route.
    const open = (j) => j?.status === 'running' || j?.status === 'unknown';
    lite.jobs = {
      counts: jobs.counts ?? null, restartAt: jobs.restartAt ?? null,
      runs: list(jobs.runs).map(jobHead),
      shells: list(jobs.shells).filter(open).map(jobHead),
      monitors: list(jobs.monitors).filter(open).map(jobHead),
    };
  }
  return lite;
}

/**
 * One whole turn, by its number, or null. Turn 0 is the work before the first prompt (a resumed or continued session's,
 * src/core/story.js): the turns are numbered from 1 otherwise, so a turn sits at its number less one, or at its number.
 */
export function turnOf(detail, n) {
  const k = typeof n === 'string' && /^\d+$/.test(n) ? Number(n) : n;
  if (!isObj(detail) || !Number.isInteger(k) || k < 0) return null;
  const turns = list(detail.story?.turns);
  for (const at of [turns[k - 1], turns[k]]) if (at && at.n === k) return at;
  return turns.find((t) => t.n === k) ?? null;
}
