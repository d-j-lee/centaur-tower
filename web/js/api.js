// Data layer. In server mode it talks to the tower API; in snapshot mode it reads the data that
// was embedded into the page, so the same UI works as a single offline HTML file.
import { store } from './lib.js';
import { getLang } from './i18n.js';

const SNAP = window.__CENTAUR_SNAPSHOT__ || null;

export const isSnapshot = !!SNAP;
export const snapshotMeta = SNAP ? SNAP.meta : null;

/** How long the stream may carry nothing before the page gives it up: the tower ticks every 15 s, so more than two ticks. */
export const STREAM_QUIET_MS = 40_000;
/** How long presence waits for its answer: a tower that hangs answers nothing, and the page says so. */
export const PRESENCE_TIMEOUT_MS = 10_000;
/**
 * A write of the prompt pool that gets no answer within this time is one the tower did not answer: the pool's buttons, off
 * while it is out, are back. It may have reached the tower all the same (notes.js poolRefusal).
 */
const POOL_TIMEOUT_MS = 30_000;

export class ApiError extends Error {
  /**
   * @param {{code?:string, why?:string, limit?:number, decision?:string, decidedBy?:string, stopped?:boolean, note?:string, headless?:boolean}} [said]
   *   what else the tower's answer carried: a code for the refusal, why (a word: the workspace says why a path is not
   *   opened), the limit it is about, and for a request no longer pending (not_pending) what it was decided as, by whom,
   *   whether a stop settled it (C4: a refusal that does not say leaves `stopped` false, and the band asks the record), a
   *   withdrawal's note (null when not said) and whether the request was a headless session's
   */
  constructor(status, message, said) {
    super(message);
    this.status = status;
    this.code = typeof said?.code === 'string' ? said.code : null;
    this.why = typeof said?.why === 'string' ? said.why : null;
    this.limit = typeof said?.limit === 'number' ? said.limit : null;
    this.decision = typeof said?.decision === 'string' ? said.decision : null;
    this.decidedBy = typeof said?.decidedBy === 'string' ? said.decidedBy : null;
    this.stopped = said?.stopped === true;
    this.note = typeof said?.note === 'string' ? said.note : null;
    this.headless = said?.headless === true;
  }
}

const authHeaders = () => { const token = store('centaur.token'); return token ? { 'x-centaur-token': token } : {}; };

/** The writes a human started that have neither been answered nor failed, each with what had the focus as it began. */
const writing = new Set();

/** The controls that started the writes still out: what had the focus as each began. */
export const writesOutFrom = () => [...writing].map((w) => w.from);

/**
 * @param {boolean} [byHuman] a write the human started: from now until it is answered or fails, it belongs to
 *   what has the focus now (taken before anything is awaited, in the task of the click or key that started it)
 * @param {number|null} [timeoutMs] give up when no whole answer came within this time (status 0, as no answer)
 * @throws {ApiError} status 0 when the tower gave no answer at all
 */
async function request(method, path, body, byHuman = false, timeoutMs = null) {
  const write = byHuman ? { from: document.activeElement } : null;
  if (write) writing.add(write);
  try {
    const init = { method, headers: authHeaders() };
    if (method !== 'GET') { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body ?? {}); }
    if (timeoutMs) init.signal = AbortSignal.timeout(timeoutMs);
    let res;
    try { res = await fetch(path, init); } catch (e) { throw new ApiError(0, e.message); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error || res.statusText, data);
    return data;
  } finally {
    if (write) writing.delete(write);
  }
}
/**
 * A write the human started with a click or a key on a control that switches itself off while the write is out
 * (Send, Cancel, Save, Confirm, Allow, Deny): the focus falls from it, and the keys typed meanwhile were meant
 * for it. Seen and Acknowledge stay on, with the focus on them, so their writes are plain requests and leave
 * the keys to the page. (Never a write the page makes by itself, such as presence.)
 */
const byHand = (method, path, body, timeoutMs = null) => request(method, path, body, true, timeoutMs);

const snap = (value) => (value === undefined ? Promise.reject(new ApiError(404, 'not in snapshot')) : Promise.resolve(value));
/** In a snapshot nothing can be written and nothing outside the embedded data can be read: the answer is 404, at once. */
const absent = () => Promise.reject(new ApiError(404, 'not in snapshot'));
const enc = encodeURIComponent;
const q = (params) => {
  const parts = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${enc(k)}=${enc(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
};
/** The tower answers a search with a list of hits, or with { hits, truncated } when it can say that it stopped early. */
const searchResult = (r) => (Array.isArray(r) ? { hits: r, truncated: false } : { hits: Array.isArray(r?.hits) ? r.hits : [], truncated: r?.truncated === true });

// ── the snapshot's answers, made from the full detail it embeds ─────────────────────────────────
const PAGE = 400;
/** The files subagents changed a lite detail carries: as many as the tower's (src/core/flow.js FILES_KEPT). */
const FILES_KEPT = 50;
const snapDetail = (id) => (SNAP && SNAP.sessions && Object.hasOwn(SNAP.sessions, id) ? SNAP.sessions[id] : undefined);
/** A row of the turn index from a whole turn, for a snapshot made before it carried the index. */
const rowOf = (t) => ({
  n: t.n, line: t.line, start: t.start, end: t.end, state: t.state, human: t.human, wake: t.wake, status: t.status, prompt: t.prompt, final: t.final ? { text: t.final.text } : null,
  stats: { tools: t.stats?.tools ?? 0, edits: t.stats?.edits ?? 0, errors: t.stats?.errors ?? 0 }, phases: (t.phases ?? []).map((p) => ({ title: p.title, src: p.src, errors: p.errors })),
});
/** The lite detail of a snapshot's session: what the tower's /lite answers, from the detail the snapshot embeds (D38). */
function snapLite(id, before) {
  const d = snapDetail(id);
  if (!d) return undefined;
  const turns = d.story?.turns ?? [];
  const all = d.flow?.index ?? turns.map(rowOf);
  const below = Number.isInteger(before) && before > 0 ? all.filter((r) => r.n < before) : all;
  const index = below.slice(-PAGE);
  const { story, commands, flow, evidenceDetail, agents, ...rest } = d;
  const rows = Array.isArray(agents) ? agents : [];
  const first = index[0]?.n ?? Infinity;
  return {
    ...rest,
    // At work as the core counts it (src/core/jobs.js agentCounts): its atWork where the detail carries one, else its status.
    agents: { total: rows.length, running: rows.filter((a) => (typeof a?.atWork === 'boolean' ? a.atWork : a?.status === 'running')).length },
    story: { index, folds: (flow?.folds ?? []).filter((f) => f.from >= first), last: turns.at(-1) ?? null, total: turns.length, more: below.length > index.length },
    decisions: flow?.decisions ?? [], evidence: evidenceDetail ?? null, commandsTotal: (commands ?? []).length, filesTotal: (d.files ?? []).length,
    filesByAgents: (d.filesByAgents ?? []).slice(0, FILES_KEPT), filesByAgentsTotal: (d.filesByAgents ?? []).length,
  };
}
function snapTurn(id, n) {
  const turn = snapDetail(id)?.story?.turns?.find((t) => t.n === Number(n));
  return turn ? Promise.resolve(turn) : Promise.reject(new ApiError(404, 'no such turn in this session', { code: 'turn_unknown' }));
}
function snapAgents(id) {
  const d = snapDetail(id);
  return d ? { agents: Array.isArray(d.agents) ? d.agents : [], background: Array.isArray(d.background) ? d.background : [] } : undefined;
}
const memoBase = (id) => (id === '*' ? 'api/memos' : `api/sessions/${enc(id)}/memos`);

/** The most sessions the page asks the overview for by id (the tower answers more with the whole overview). */
export const OVERVIEW_IDS_MAX = 64;
/** The board's order, as the tower sorts it: the state, then how much the session calls for the human, then the latest activity. */
const STATE_ORDER = { needs_you: 0, working: 1, your_turn: 2, idle: 3 };
const byBoard = (a, b) => (STATE_ORDER[a?.status?.state] ?? 9) - (STATE_ORDER[b?.status?.state] ?? 9) || (b?.score ?? 0) - (a?.score ?? 0) || (b?.lastTs ?? 0) - (a?.lastTs ?? 0);

/**
 * The board after the overview answered: the whole overview as it came, or, for an answer about some sessions (`only`),
 * the board it had with those sessions' rows in place of theirs. A session asked about and not in the answer has left
 * the board. What waits at the gate and the counts are the answer's own, and so is the accounts' skeleton (`plan`): an
 * answer about some sessions carries the whole of it, so it takes the place of the one before, never merged with it, and
 * an answer without one (the autopilot off) leaves the board none.
 * @param {object|null} was the board before · @param {object} next the answer
 */
export function mergeOverview(was, next) {
  if (!next || !Array.isArray(next.only)) return next;
  const { only, ...rest } = next;
  if (!was || !Array.isArray(was.sessions)) return { ...rest, sessions: [...(next.sessions ?? [])].sort(byBoard) };
  const asked = new Set(only);
  const fresh = Array.isArray(next.sessions) ? next.sessions : [];
  return { ...rest, sessions: [...was.sessions.filter((s) => !asked.has(s.id)), ...fresh].sort(byBoard) };
}

/**
 * Whether an answer about some sessions leaves the board to be read whole: it is the first to tell accounts apart
 * (`accounts`), or the first that no longer does. The rows it did not bring then name no account yet, or still name one.
 * @param {object|null} was the board before · @param {object} next the answer
 */
export function boardOutdated(was, next) {
  return !!was && Array.isArray(next?.only) && Array.isArray(was.accounts) !== Array.isArray(next.accounts);
}

/** The turn rows a lite detail carries on its newest page: the tower's INDEX_PAGE (src/core/flow.js). */
export const LITE_PAGE = 400;
/** The commands a page of the Commands tab asks for (the tower's own default, src/server/routes/flow.js). */
export const COMMANDS_PAGE = 200;

/**
 * The lite detail after a read since a revision (`asked`, the `rev` of the lite the page held: D68). A reply that
 * echoes it (`story.since`) carries only the rows that changed since: they replace theirs by number, new ones are added,
 * the rest are kept, and the page holds the newest LITE_PAGE rows as a whole read would; everything else is the reply's.
 * A reply that does not (another tower, the transcript read again from its start, the stamps let go) is the whole lite:
 * it replaces what was held, and since line numbers may have started again, the Commands list starts again from its
 * newest page (`commandsEpoch` moves).
 * @param {object|null} was the lite the page held · @param {object} next the reply · @param {string|undefined} asked
 */
export function mergeLite(was, next, asked) {
  if (!next || typeof next !== 'object') return next;
  const same = !!was && was.id === next.id;
  const epoch = same && Number.isInteger(was.commandsEpoch) ? was.commandsEpoch : 0;
  if (!same || !asked || next.story?.since !== asked || !Array.isArray(was.story?.index)) {
    return { ...next, commandsEpoch: epoch + (same && asked ? 1 : 0) };
  }
  const rows = new Map(was.story.index.map((r) => [r.n, r]));
  for (const r of Array.isArray(next.story.index) ? next.story.index : []) rows.set(r.n, r);
  const index = [...rows.values()].sort((a, b) => a.n - b.n).slice(-LITE_PAGE);
  return { ...next, story: { ...next.story, index }, commandsEpoch: epoch };
}

/**
 * The commands the Commands tab holds after a page came (D68): the `newest` page, a page `before` the first one
 * held (it goes before), or a page `after` the last line read (`through`): it leads with the commands at or before that
 * line that ended since, which replace theirs by id, and the rest — the lines after it — are added. An ended command the
 * tab does not hold lies in an older page not read: it is left to come with that page, in its place. A page that leaves
 * the newest end unheld (an `after` page with more beyond it) cannot be joined: null, and the tab reads its newest page
 * again. A tower that answers with the whole list (an array) gave the list.
 * @param {{commands:object[], total:number, older:number, newer:number, through:number|null}|null} held
 * @param {object|object[]} page @param {'newest'|'before'|'after'} how
 */
export function mergeCommands(held, page, how) {
  if (Array.isArray(page)) return { commands: page, total: page.length, older: 0, newer: 0, through: null };
  const list = Array.isArray(page?.commands) ? page.commands : [];
  const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  if (how === 'newest' || !held) return { commands: list, total: num(page?.total, list.length), older: num(page?.older, 0), newer: num(page?.newer, 0), through: num(page?.through, null) };
  if (how === 'before') {
    const have = new Set(held.commands.map((c) => c.id));
    return { ...held, commands: [...list.filter((c) => !have.has(c.id)), ...held.commands], older: num(page.older, 0), total: num(page.total, held.total) };
  }
  if (num(page.newer, 0) > 0) return null;
  const fresh = new Map(list.map((c) => [c.id, c]));
  const kept = held.commands.map((c) => fresh.get(c.id) ?? c);
  const known = new Set(held.commands.map((c) => c.id));
  const last = num(held.through, held.commands.length ? num(held.commands.at(-1).line, -1) : -1);
  const came = list.filter((c) => !known.has(c.id) && num(c.line, Infinity) > last);
  return { ...held, commands: [...kept, ...came], total: num(page.total, held.total), newer: 0, through: num(page.through, held.through) };
}

/**
 * The reader of the Commands tab's pages for one session and one start of its list (D68). `ask()` on each
 * change of the session: the newest page when nothing is held, else what came after the last line read. `older()` when
 * the human asks for the page before the first command held. One page is asked at a time, older ones included: a
 * command of an older page that ends while that page is on its way then comes with the after-page asked once it has
 * landed, never in one that lands before it and finds the command not held. A change while a page is on its way is not
 * lost — once it lands, merged onto what the tab holds then (`get()`), the next is asked at once if the session changed
 * meanwhile (`rev()`). An older page asked meanwhile is read before what came after; refused, it is said (`fail`) and
 * settles, and a change due before it or come while it was on its way is still asked. `stop()` when the tab closes or
 * the list starts again: what is on its way then is not merged, and an older page asked is let go.
 * @param {{read:(page:object)=>Promise<any>, get:()=>object|null, put:(held:object)=>void, rev:()=>unknown, fail:(e:Error)=>void}} io
 * @returns {{ask:()=>void, older:()=>Promise<void>, stop:()=>void}} older: settles once that page is merged, refused or let go
 */
export function commandsReader({ read, get, put, rev, fail }) {
  let live = true;
  let busy = false;
  let want = false;                                           // a change asked for: the newest page, or what came after
  let waiting = [];                                           // older pages asked: each one's settle
  let reading = [];                                           // the older pages the request on its way answers
  const settle = (list) => { for (const done of list) done(); };
  const run = async () => {
    if (busy || !live) return;
    busy = true;
    let whole = false;                                        // an after-page that could not be joined: the newest again
    try {
      for (;;) {
        const at = rev();
        const h = get();
        // An older page before what came after (a page the human waits for is not put off by a session that keeps changing).
        if (waiting.length && h && !whole) {
          reading = waiting;
          waiting = [];
          if (h.older > 0 && h.commands.length) {
            try {                                             // refused: said, and what came after is still asked
              const page = await read({ before: h.commands[0].line, limit: COMMANDS_PAGE });
              if (!live) return;
              put(mergeCommands(get() ?? h, page, 'before'));
            } catch (e) {
              if (!live) return;
              fail(e);
            }
          }
          settle(reading);
          reading = [];
          if (rev() !== at) want = true;
          continue;
        }
        if (!want && !whole) break;
        want = false;
        const newest = whole || !h || h.through === null || h.newer > 0;
        const page = await read(newest ? { limit: COMMANDS_PAGE } : { after: h.through, limit: COMMANDS_PAGE });
        if (!live) return;
        const next = newest ? mergeCommands(null, page, 'newest') : mergeCommands(get() ?? h, page, 'after');
        whole = next === null;
        if (whole) continue;
        put(next);
        if (rev() !== at && next.through !== null) want = true;   // a tower that answers with the whole list: asked again on the next change
      }
    } catch (e) {
      want = false;
      settle(waiting);
      waiting = [];
      if (live) fail(e);
    } finally {
      busy = false;
      settle(reading);
      reading = [];
      if (!get()) { settle(waiting); waiting = []; }          // nothing held: there is no page before it
    }
  };
  return {
    ask: () => { if (busy || !live) return; want = true; run(); },
    older: () => new Promise((resolve) => { if (!live) { resolve(); return; } waiting.push(resolve); run(); }),
    stop: () => { live = false; settle(waiting); settle(reading); waiting = []; reading = []; },
  };
}

export const api = {
  /** The board; with `ids` (at most OVERVIEW_IDS_MAX), the rows of those sessions only: merge it with mergeOverview(). */
  overview: (ids) => (SNAP ? snap(SNAP.overview)
    : request('GET', Array.isArray(ids) && ids.length && ids.length <= OVERVIEW_IDS_MAX && !ids.some((id) => String(id).includes(',')) ? `api/overview?ids=${ids.map(enc).join(',')}` : 'api/overview')),
  weave: () => (SNAP ? absent() : request('GET', 'api/weave', undefined, false, 3000)),
  offerWeave: () => (SNAP ? absent() : byHand('POST', 'api/weave/offer', {}, 3000)),
  openWeave: (ref, rev, view) => (SNAP ? absent() : byHand('POST', 'api/weave/open', { ref, rev, view }, 3000)),
  leaveWeave: () => (SNAP ? absent() : byHand('DELETE', 'api/weave', {}, 3000)),
  health: () => (SNAP ? snap(SNAP.health) : request('GET', 'api/health')),
  timeline: (hours) => (SNAP ? snap(SNAP.timeline) : request('GET', `api/timeline?hours=${hours}`)),
  archive: () => (SNAP ? snap([]) : request('GET', 'api/archive')),
  /** The whole detail, every turn and every command: read once, on demand, where nothing lighter says enough. */
  session: (id) => (SNAP ? snap(snapDetail(id)) : request('GET', `api/sessions/${enc(id)}`)),
  /** What the page reads on every change (D38): the summary, a page of the turn index, the last turn, the ledger. */
  lite: (id, before, since) => (SNAP ? snap(snapLite(id, before)) : request('GET', `api/sessions/${enc(id)}/lite${q({ before, since })}`)),
  /** One whole turn (404 turn_unknown). */
  turn: (id, n) => (SNAP ? snapTurn(id, n) : request('GET', `api/sessions/${enc(id)}/turns/${enc(String(n))}`)),
  /** A page of the commands ({limit, before | after}: {commands, total, older, newer, through}); a snapshot gives the whole list. */
  commands: (id, page = null) => (SNAP ? snap(snapDetail(id)?.commands) : request('GET', `api/sessions/${enc(id)}/commands${page ? q(page) : ''}`)),
  /** The subagents and the background work of a session: { agents, background }. */
  agents: (id) => (SNAP ? snap(snapAgents(id)) : request('GET', `api/sessions/${enc(id)}/agents`)),
  agent: (id, agentId) => (SNAP ? snap(SNAP.agents?.[`${id}/${agentId}`]) : request('GET', `api/sessions/${enc(id)}/agents/${enc(agentId)}`)),
  raw: (id, from, to, agentId) => (SNAP ? snap(undefined) : request('GET', `api/sessions/${enc(id)}/raw?from=${from}&to=${to}${agentId ? `&agent=${enc(agentId)}` : ''}`)),
  search: (text) => (SNAP ? snap([]) : request('GET', `api/search?q=${enc(text)}`)).then(searchResult),
  seen: (id) => (SNAP ? absent() : request('POST', `api/sessions/${enc(id)}/seen`)),
  northStar: (id, text) => (SNAP ? absent() : byHand('PUT', `api/sessions/${enc(id)}/northstar`, { text })),
  confirmNorthStar: (id) => (SNAP ? absent() : byHand('POST', `api/sessions/${enc(id)}/northstar/confirm`)),

  // Items for a session (D35). Every change names the revision the page showed (`rev`): the desk refuses words that changed since.
  /**
   * @param {{when?:'now'|'turnEnd'|'hold', origin?:string, wake?:boolean, ack?:boolean}} [o] wake: send it by waking the
   *   resting session (D93; the tower answers with the item handed to the waiter, or refuses wake_off · wake_not_ready ·
   *   wake_question · wake_when) · ack: the human read the turn's end the waiter's Stop asked about (D35)
   */
  directive: (id, text, o = {}) => (SNAP ? absent() : byHand('POST', `api/sessions/${enc(id)}/directives`, { text, ...(o.when ? { when: o.when } : {}), ...(o.origin ? { origin: o.origin } : {}),
    ...(o.wake === true ? { wake: true } : {}), ...(o.ack === true ? { ack: true } : {}) })),
  /** Wakes the session with an item already at the desk (D93: a now item left before the rest began, or one whose wake was not confirmed). */
  wakeDirective: (id, did, { rev, ack } = {}) => (SNAP ? absent() : byHand('POST', `api/sessions/${enc(id)}/directives/${enc(did)}/wake`, { rev, ...(ack === true ? { ack: true } : {}) })),
  /** @param {{text?:string, when?:string, rev:number}} change a `when` sends a draft or a held item again */
  editDirective: (id, did, change) => (SNAP ? absent() : byHand('PATCH', `api/sessions/${enc(id)}/directives/${enc(did)}`, change)),
  cancelDirective: (id, did, rev) => (SNAP ? absent() : byHand('DELETE', `api/sessions/${enc(id)}/directives/${enc(did)}${q({ rev })}`)),
  release: (id, did, rev) => (SNAP ? absent() : byHand('POST', `api/sessions/${enc(id)}/directives/${enc(did)}/release`, { rev })),
  copied: (id, did, rev) => (SNAP ? absent() : byHand('POST', `api/sessions/${enc(id)}/directives/${enc(did)}/copied`, { rev })),

  // Stopping a turn (D85, design-truth §4.5): the tower answers {stop} — 201 when it was asked now, 200 when one already
  // stood — or refuses with a code (no_hook, nothing_to_stop, waits_terminal; already_applied for a cancel that came late).
  stop: (id) => (SNAP ? absent() : byHand('POST', `api/sessions/${enc(id)}/stop`, {})),
  unstop: (id, sid) => (SNAP ? absent() : byHand('DELETE', `api/sessions/${enc(id)}/stop/${enc(sid)}`)),

  // Memos: a session's (its id), or every session's ('*').
  memos: (id) => (SNAP ? absent() : request('GET', memoBase(id))),
  memo: (id, text) => (SNAP ? absent() : byHand('POST', memoBase(id), { text })),
  editMemo: (id, mid, change) => (SNAP ? absent() : byHand('PATCH', `${memoBase(id)}/${enc(mid)}`, change)),
  dropMemo: (id, mid, rev) => (SNAP ? absent() : byHand('DELETE', `${memoBase(id)}/${enc(mid)}${q({ rev })}`)),

  // The prompt pool. Each write gives up after POOL_TIMEOUT_MS.
  pool: () => (SNAP ? absent() : request('GET', 'api/pool')),
  poolAdd: (text, o = {}) => (SNAP ? absent() : byHand('POST', 'api/pool', { text, ...o }, POOL_TIMEOUT_MS)),
  poolEdit: (pid, change) => (SNAP ? absent() : byHand('PATCH', `api/pool/${enc(pid)}`, change, POOL_TIMEOUT_MS)),
  poolDrop: (pid, rev) => (SNAP ? absent() : byHand('DELETE', `api/pool/${enc(pid)}${q({ rev })}`, undefined, POOL_TIMEOUT_MS)),
  poolAssign: (pid, sessionId, when, rev) => (SNAP ? absent() : byHand('POST', `api/pool/${enc(pid)}/assign`, { sessionId, when, rev }, POOL_TIMEOUT_MS)),

  // Approval requests (D41): the overview carries heads; the band fetches each record whole. A head names its kind
  // (design-answer §5.1: gate — or none, an older tower's —, question, plan, permission); the whole record of a question,
  // a plan or a permission check carries its `text` (and a question its `questions`) where the gate's carries `command`.
  approvals: () => (SNAP ? snap({ pending: SNAP.overview?.approvals ?? [], decided: [] }) : request('GET', 'api/approvals')),
  approval: (aid) => (SNAP ? absent() : request('GET', `api/approvals/${enc(aid)}`)),
  /**
   * A decision on a request: allow · deny for the gate's and a permission check (D91); answer · handback for a question;
   * approve · reject · handback for a plan; handback for a permission check too.
   * @param {number} shownLength how much of the record was on screen: all of it for an allow, an answer or an approval,
   *   what was shown for the rest
   * @param {{picks?:Array<{options:number[], other:string|null}>, interrupt?:boolean}} [extra] a question's answer
   *   (approvals.js picksOf) · a permission denial that stops the turn too: each sent only where given
   */
  decide: (approvalId, decision, note, shownLength, { picks, interrupt } = {}) => (SNAP ? absent() : byHand('POST', `api/approvals/${enc(approvalId)}`,
    { decision, note, shownLength, ...(Array.isArray(picks) ? { picks } : {}), ...(interrupt === true ? { interrupt: true } : {}) })),

  // Background work: a session's jobs, and the fleet's.
  jobs: (id) => (SNAP ? snap(snapDetail(id)?.jobs) : request('GET', `api/sessions/${enc(id)}/jobs`)),
  fleetJobs: (since) => (SNAP ? absent() : request('GET', `api/jobs${q({ since })}`)),

  // The workspace reader: never in a snapshot.
  workspace: (id) => (SNAP ? absent() : request('GET', `api/sessions/${enc(id)}/workspace`)),
  list: (id, root, path) => (SNAP ? absent() : request('GET', `api/sessions/${enc(id)}/workspace/list${q({ root, path })}`)),
  /** @param {{root?:string, path?:string, touched?:string}} where */
  file: (id, where) => (SNAP ? absent() : request('GET', `api/sessions/${enc(id)}/workspace/file${q(where ?? {})}`)),
  output: (id, taskId) => (SNAP ? absent() : request('GET', `api/sessions/${enc(id)}/jobs/${enc(taskId)}/output`)),
  fileEdits: (id, path) => (SNAP ? absent() : request('GET', `api/sessions/${enc(id)}/files/edits${q({ path })}`)),

  // The assisting session: a preview of exactly what would be sent, then a run of that preview. The digest is in the
  // page's language unless another is given; the human's memos go along (masked) only when asked for.
  /** @param {{lang?:'ko'|'en', memos?:boolean}} [o] */
  assistPreview: (id, kind, ask, { lang, memos } = {}) => (SNAP ? absent()
    : request('GET', `api/sessions/${enc(id)}/assist/preview${q({ kind, ask, lang: lang ?? getLang(), memos: memos ? 1 : undefined })}`)),
  assistRun: (id, sha) => (SNAP ? absent() : byHand('POST', `api/sessions/${enc(id)}/assist`, { sha })),
  assistList: (id) => (SNAP ? absent() : request('GET', `api/sessions/${enc(id)}/assist`)),
  /** @param {{lang?:'ko'|'en'}} [o] */
  fleetPreview: (ask, { lang } = {}) => (SNAP ? absent() : request('GET', `api/assist/fleet/preview${q({ ask, lang: lang ?? getLang() })}`)),
  fleetRun: (sha) => (SNAP ? absent() : byHand('POST', 'api/assist/fleet', { sha })),
  fleetList: () => (SNAP ? absent() : request('GET', 'api/assist/fleet')),

  // Who is connected: a link for another tab or a terminal ticket, the clients, revoking one, rotating the run token.
  tickets: (kind, label, next) => (SNAP ? absent() : byHand('POST', 'api/tickets', { kind, label, ...(next ? { next } : {}) })),
  clients: () => (SNAP ? absent() : request('GET', 'api/clients')),
  revoke: (clientId) => (SNAP ? absent() : byHand('DELETE', `api/clients/${enc(clientId)}`)),
  rotate: () => (SNAP ? absent() : byHand('POST', 'api/rotate')),

  /**
   * Says the human is here; an answer that does not come within its time (timeoutMs) is no answer (status 0). A hidden tab
   * with notifications on says so (`{hidden:true, notify:true}`, D90: notify.js presenceOf): the tower counts it as watching
   * only while gate.waitForNotified is on.
   */
  presence: (timeoutMs = PRESENCE_TIMEOUT_MS, body = undefined) => (SNAP ? absent() : request('POST', 'api/presence', body, false, timeoutMs)),
  ackPolicy: () => (SNAP ? absent() : request('POST', 'api/policy/ack')),

  // The autopilot (D112): every account to AP 0 at once, with no confirmation; a person's declaration of an account, and
  // their confirmation of the one read from disk — each naming the account's revision the page showed (`rev`): the desk
  // refuses one that changed since (409 stale).
  autopilotOff: () => (SNAP ? absent() : byHand('POST', 'api/autopilot/off', {})),
  /** @param {{name?:string|null, kind:'personal'|'work', rev:number}} body */
  declarePartition: (pid, body) => (SNAP ? absent() : byHand('PUT', `api/autopilot/partitions/${enc(pid)}`, body)),
  confirmPartition: (pid, rev) => (SNAP ? absent() : byHand('POST', `api/autopilot/partitions/${enc(pid)}/confirm`, { rev })),
  /**
   * An account's decision journal, a page at a time from the newest, and the tally of its last `hours` (D113). `before`
   * is a place in the journal as a page names its lines — 'c<first seq>:<index>' in the current file, '<n>:<index>' in
   * journal-<n>.jsonl — never a seq: the `next` of the page before. Each line carries its `place`, and `after` or `below`
   * where the chain does not vouch for it; `brokenPlace` is where those lines began ('*': every line), null while the
   * chain holds. A snapshot carries none.
   * @param {{partition:string, hours?:number, before?:string, limit?:number, who?:string}} o
   * @returns {Promise<{partition:string, lines:object[], more:boolean, next:string|null, brokenPlace:string|null, tally:object}>}
   */
  autopilotJournal: (o) => (SNAP ? absent() : request('GET', `api/autopilot/journal${q(o)}`)),
  /**
   * Every account's directions — the whole account's and each project's, what is in effect and what was read from disk
   * and is only shown (D112) — and the projects a direction may be written for. A snapshot carries none.
   * @returns {Promise<{partitions:{id:string, name:string|null, kind:string, root:string, all:object|null,
   *   projects:{key:string, name:string|null, sessions:string[], direction:object|null}[], restart:object|null}[]}>}
   */
  directions: () => (SNAP ? absent() : request('GET', 'api/autopilot/directions')),
  /**
   * A person's direction for an account (`scope` 'all') or a project of it (`project`, its key), at the revision they
   * saw (`rev`, 0 where there was none): one that changed since is refused, 409 stale. `shown`: made from an editor
   * opened empty on a revision only shown, so saved only while it still is (409 direction_led once it leads).
   * @param {{partition:string, scope:'all'|'project', project:string|null, text:string, rev:number, shown?:boolean}} body
   */
  setDirection: (body) => (SNAP ? absent() : byHand('PUT', 'api/autopilot/direction', body)),
  /**
   * A person's confirmation of a direction read from disk, its whole text on screen: `shownLength` is the length of the
   * text the page was given (D112).
   * @param {{partition:string, scope:'all'|'project', project:string|null, rev:number, shownLength:number}} body
   */
  confirmDirection: (body) => (SNAP ? absent() : byHand('POST', 'api/autopilot/direction/confirm', body)),
};

/**
 * Subscribes to server-sent events. Uses fetch rather than EventSource so the access token can
 * travel in a header; reconnects with a short back-off.
 * @param {(event:{type:string, ids?:string[]}) => void} onEvent change {ids} · approval {id, sessionId} · alarm (an
 *   authority alarm: what, kind, times…) · notes {scope} · pool · assist {sessionId, runId, state: running|done|failed}
 *   (a run of the assisting session started or ended; sessionId null for the fleet's) · pilot {ids} (the autopilot's
 *   accounts changed: the health says how) · found {found} (hooks lost the tower or find it again: the health says why) ·
 *   tick
 * @param {(link:'live'|'down'|'locked') => void} onLink
 *   live: the stream is open · down: the tower does not answer, and is asked again ·
 *   locked: the tower answers but does not know this page's token. A restarted tower has a new
 *   one, as has one whose token was rotated, so asking again cannot help and the stream stops.
 * @returns {() => void} unsubscribe
 */
export function subscribe(onEvent, onLink, { quietMs = STREAM_QUIET_MS } = {}) {
  if (SNAP) return () => {};
  let stopped = false;
  let controller = null;
  let quiet = null;
  const run = async () => {
    while (!stopped) {
      controller = new AbortController();
      // The tower ticks every 15 s: a stream silent for longer than two ticks is a tower that does not answer (stopped,
      // or a tunnel open at one end only), whatever the connection says. It is given up, and asked again.
      const mine = controller;
      const watch = () => { clearTimeout(quiet); quiet = setTimeout(() => mine.abort(), quietMs); };
      try {
        watch();
        const res = await fetch('api/stream', { headers: authHeaders(), signal: controller.signal });
        if (!res.ok || !res.body) throw new ApiError(res.status, 'stream refused');
        onLink('live');
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          watch();
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let cut;
          while ((cut = buffer.indexOf('\n\n')) !== -1) {
            const frame = buffer.slice(0, cut); buffer = buffer.slice(cut + 2);
            const type = /^event: (.+)$/m.exec(frame)?.[1];
            const data = /^data: (.+)$/m.exec(frame)?.[1];
            if (type === 'change' || type === 'approval' || type === 'alarm' || type === 'notes' || type === 'pool' || type === 'assist' || type === 'pilot' || type === 'found') {
              let said = {};
              try { said = JSON.parse(data ?? '{}'); } catch { /* a frame that is not JSON carries nothing */ }
              onEvent({ ...(said && typeof said === 'object' ? said : {}), type });
            } else if (type === 'tick') onEvent({ type: 'tick' });
          }
        }
      } catch (e) {
        if (stopped) return;
        if (e instanceof ApiError && e.status === 401) { clearTimeout(quiet); onLink('locked'); return; }
      }
      clearTimeout(quiet);
      if (stopped) return;
      onLink('down');
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }
  };
  run();
  return () => { stopped = true; clearTimeout(quiet); controller?.abort(); };
}
