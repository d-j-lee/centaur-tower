// The autopilot's human routes (/api/autopilot/*) and the helper that leaves a person's decision in an account's
// decision journal (D112, D113). The pilot's own routes (/api/pilot/*) come into this module with the part of the
// autopilot that gives the pilot a door; none is here.
//
// Every route here is people's (HUMANS). What widens the autopilot — a level, an account's declaration and the
// confirmation of one read from disk — is this machine's alone (remote false) and refused while authentication is off
// (--no-auth: anything that reaches the port acts as the page). Off and the journal are not. With pilot.enabled off,
// or no autopilot in this tower, every route is 403 pilot_off: src/core/pilot/status.js standing decides, read at every
// request. The desk checks no input (D31): the revision is src/server/validate.js's, the form of an account id
// PARTITION_ID's, and what the desk refuses comes back by its code through REFUSAL. A person's line is written after
// the desk took the decision, and one that cannot be written leaves the decision standing. With authentication off no
// person's line is written at all (noteHuman): anything that reaches the port acts as the page, so the tower cannot tell
// a person from any local process.
//
// The directions — the whole account's and each project's — are read, written and confirmed here, by people from
// anywhere a person is (remote true): a direction widens nothing. They are the desk's, and none is put into a session
// (D105, D112). A project is the folder its sessions started in, as the account's rows give them (projectsOf), or one
// the desk already holds a direction for; a save names one of those, or none for the whole account.
import { HUMANS } from '../auth.js';
import { revIn, seenRevIn, directionText, shownIn } from '../validate.js';
import { PilotError } from '../../store/pilotdesk.js';
import { PARTITION_ID } from '../../core/partition.js';
import { refOfTrigger } from '../../core/refs.js';
import { standing } from '../../core/pilot/status.js';
import { lineBody, textParam, tallyOf } from '../../core/pilot/record.js';
import { DIRECTION_SCOPES, DIRECTION_REV_MAX, directionParams, projectsOf } from '../../core/pilot/direction.js';

const HOUR = 3_600_000;
/** The hours the journal's tally counts back from now: 1–168, a day unless asked (the timeline's bounds). */
const HOURS_DEFAULT = 24;
const HOURS_MAX = 168;

/**
 * Every refusal of these routes, by the code the page words (CLAUDE.md rule 10): the two gates, and each code the desk
 * refuses with (PilotError), which `act` turns into its answer. A code the desk throws that is not here is the tower's
 * error, not a refusal.
 */
const REFUSAL = {
  pilot_off: (ctx, m = 'the autopilot is off: set pilot.enabled in the policy to use it') => new ctx.HttpError(403, m, { code: 'pilot_off' }),
  pilot_needs_auth: (ctx, m = 'with authentication off (--no-auth) the autopilot\'s level and accounts cannot be changed') => new ctx.HttpError(403, m, { code: 'pilot_needs_auth' }),
  unknown_partition: (ctx, m = 'this tower has no such account') => new ctx.HttpError(404, m, { code: 'unknown_partition' }),
  stale: (ctx, m) => new ctx.HttpError(409, m, { code: 'stale' }),
  bad_gauge: (ctx, m) => new ctx.HttpError(400, m, { code: 'bad_gauge' }),
  level_locked: (ctx, m) => new ctx.HttpError(409, m, { code: 'level_locked' }),
  bad_partition_kind: (ctx, m) => new ctx.HttpError(400, m, { code: 'bad_partition_kind' }),
  bad_partition_name: (ctx, m) => new ctx.HttpError(400, m, { code: 'bad_partition_name' }),
  nothing_to_confirm: (ctx, m) => new ctx.HttpError(409, m, { code: 'nothing_to_confirm' }),
  confirm_first: (ctx, m) => new ctx.HttpError(409, m, { code: 'confirm_first' }),
  direction_not_shown: (ctx, m) => new ctx.HttpError(409, m, { code: 'direction_not_shown' }),
  direction_led: (ctx, m) => new ctx.HttpError(409, m, { code: 'direction_led' }),
  state_full: (ctx, m) => new ctx.HttpError(413, m, { code: 'state_full' }),
};

/** Whether the autopilot stands by the policy in force now; a policy that cannot be read stands for nothing. */
function stands(ctx) {
  try { return standing(ctx.policy()); } catch { return false; }
}

/**
 * The tower's autopilot, its desk and journals, while it stands; 403 pilot_off otherwise. What widens it is refused
 * while authentication is off.
 * @param {{widens?:boolean}} [o] @returns {{desk:import('../../store/pilotdesk.js').PilotDesk, journals:Map<string, import('../../store/pilotjournal.js').PilotJournal>}}
 */
function pilotOf(ctx, { widens = false } = {}) {
  if (!ctx.pilot || !stands(ctx)) throw REFUSAL.pilot_off(ctx);
  if (widens && ctx.authOpen === true) throw REFUSAL.pilot_needs_auth(ctx);
  return ctx.pilot;
}

/** An account id in the form the desk gives them; anything else is no account of this tower's (404 unknown_partition). */
function partitionIn(ctx, value) {
  if (typeof value !== 'string' || !PARTITION_ID.test(value)) throw REFUSAL.unknown_partition(ctx);
  return value;
}

/** An account of this tower's, as the desk shows it (partitions()); 404 unknown_partition for any other value. */
function partitionOf(ctx, pilot, value) {
  const id = partitionIn(ctx, value);
  const part = pilot.desk.partitions().find((p) => p.id === id);
  if (!part) throw REFUSAL.unknown_partition(ctx);
  return part;
}

/** What a direction is for: the whole account or a project (DIRECTION_SCOPES); 400 bad_direction_scope otherwise. */
function directionScope(ctx, value) {
  if (!DIRECTION_SCOPES.includes(value)) throw new ctx.HttpError(400, `a direction's scope is one of ${DIRECTION_SCOPES.join(', ')}`, { code: 'bad_direction_scope' });
  return value;
}

/** The rows of the tower's overview: each says the account its root is in (partition), none where it is in none. */
const rowsOf = (ctx) => ctx.index?.overview?.().sessions ?? [];

/**
 * An account and its directions as the routes answer them: the whole account's (null where it has none), its projects —
 * one per folder its rows started in, then those the desk holds a direction for with no session left (projectsOf), each
 * with its direction or null — and what a restart can say of its directions read from disk (null where none was read and
 * none recorded is missing). The writes look a project's key up in the same list.
 */
function partitionView(ctx, part, rows) {
  const { desk } = ctx.pilot;
  const dirs = desk.directions(part.id);
  const projects = projectsOf(rows.filter((r) => r.partition === part.id), { win: desk.win, directions: dirs.projects });
  return { id: part.id, name: part.name, kind: part.kind, root: part.root, all: dirs.all, projects, restart: desk.restart(part.id) };
}

/**
 * Where a save or a confirmation goes: the whole account (no project's key, whatever the body says), or a project of
 * the account's view; 404 unknown_project for a key that is none of them, or none given.
 * @returns {{scope:string, key:string|null, name:string|null}}
 */
function directionTarget(ctx, part, body) {
  const scope = directionScope(ctx, body.scope);
  if (scope === 'all') return { scope, key: null, name: null };
  const project = partitionView(ctx, part, rowsOf(ctx)).projects.find((p) => p.key === body.project);
  if (!project) throw new ctx.HttpError(404, 'no session in this account started in that folder', { code: 'unknown_project' });
  return { scope, key: project.key, name: project.name };
}

/**
 * A person's direction line: the scope, the project's key and the direction as the desk now holds it, its text only as
 * directionParams keeps it (rule 7). Reversible: a person writes it again.
 */
function noteDirection(ctx, id, action, { scope, key }, dir) {
  noteHuman(ctx, () => ({ kind: 'direction', partition: id, trigger: { kind: 'direction', ref: scope === 'all' ? 'all' : `project:${key}` }, action, params: directionParams({ scope, key, rev: dir.rev, text: dir.text }), cls: 'scope', reversible: true }), { tell: false });
}

/**
 * The name the door gives its actor, null for a caller with none: the one a person's line names (noteHuman) and a
 * direction's `by` says, so the two never differ. Never a body's.
 */
const actorLabel = (ctx) => ctx.actor?.label || ctx.actor?.kind || null;

/** Runs a desk call and turns what the desk refuses into the answer the door sends. */
function act(ctx, run) {
  try { return run(); } catch (err) {
    if (err instanceof PilotError && Object.hasOwn(REFUSAL, err.code)) throw REFUSAL[err.code](ctx, err.message);
    throw err;
  }
}

/** A person's gauge line for an account: what its gauge holds now that they set it, or turned it off. */
function noteGauge(ctx, id, action, gauge) {
  noteHuman(ctx, { kind: 'gauge', partition: id, trigger: { kind: 'gauge' }, action, params: { level: gauge.level, lower: gauge.lower, sessions: gauge.sessions }, cls: 'scope', reversible: true }, { tell: false });
}

/**
 * A person's line for a declaration or its confirmation: the account as the desk holds it after, not the body — a body
 * without a name keeps the name it had. The next run sets a declaration read from disk beside this line
 * (src/core/partition.js declarationFacts). Reversible: a person replaces it by declaring again, as a gauge's (D113).
 */
function noteDeclaration(ctx, part, action) {
  noteHuman(ctx, () => ({ partition: part.id, trigger: { kind: 'partition', ref: part.id }, action, params: { name: part.name == null ? null : textParam(part.name), kind: part.declared }, cls: 'scope', reversible: true }), { tell: false });
}

/**
 * Leaves a person's decision in the journal of the account it was taken in: the account named, or the one the session's
 * config folder is (a session whose folder the tower does not know, or that is no account, is in none). The line names
 * the door's actor, never a body's `by`; whether a person watches is the tower's word, whatever `facts` says; the level
 * is the account's own, on the desk. Nothing where there is no autopilot, it does not stand, or no account is found —
 * nor where the door's actor is no person (a pilot, a hook): a person's line is a person's alone. Nor with
 * authentication off (--no-auth): anything that reaches the port acts as the page there, so the tower cannot tell a
 * person from any local process — as the routes that widen the autopilot rule. A caller with no actor is let through:
 * its line names nobody.
 * The fields may come from a function, called only once none of those has ruled the line out: with the autopilot off
 * it is never called, so a text's mask and hash (textParam) are not worked out for a line nobody writes.
 * What the decision touched is named with its kind (refs.js, D116); an id no reference can hold leaves the line without one.
 * A line written is told to open screens as a 'pilot' event naming its account, so a page reads [결정] again at once —
 * unless the caller tells them itself (`tell` false: the autopilot's routes tell what they changed, line or not).
 * Never throws: the decision stands whether the line is written or not, and a line the calling code got wrong is said
 * in the tower's log.
 * @param {object} ctx a route's (src/server/http.js run())
 * @param {LineFields|(() => LineFields)} [fields]
 *   kind: the line's (record.js LINE_KINDS), 'human' unless given; trigger.kind: the line's trigger.kind, its sessionId
 *   the session's; reversible: whether `cls` is 'reversible', unless given
 * @param {{tell?:boolean}} [o]
 * @returns {object|null} the line as written, or null where none was
 * @typedef {{kind?:string, partition?:string|null, sessionId?:string|null, trigger?:{kind?:string, ref?:string|null},
 *   action?:string, params?:object, facts?:object, cls?:string, reversible?:boolean}} LineFields
 */
export function noteHuman(ctx, fields = {}, { tell = true } = {}) {
  try {
    if (!ctx?.pilot || !stands(ctx)) return null;
    if (ctx.authOpen === true) return null;
    if (ctx.actor != null && !HUMANS.includes(ctx.actor.kind)) return null;
    const { kind = 'human', partition = null, sessionId = null, trigger: { kind: triggerKind, ref = null } = {}, action, params = {}, facts = {}, cls, reversible = cls === 'reversible' } = typeof fields === 'function' ? fields() : fields;
    const { desk, journals } = ctx.pilot;
    const root = sessionId ? ctx.index?.entries?.get(sessionId)?.root : undefined;
    const id = partition ?? (typeof root === 'string' ? desk.partitionFor(root) : null);
    const journal = id === null ? undefined : journals.get(id);
    if (!journal) return null;
    const own = refOfTrigger({ kind: triggerKind, sessionId, ref }, id);   // id: the line's partition
    const line = journal.append(lineBody({
      kind,
      partition: id,
      actor: { kind: 'human', label: actorLabel(ctx), runtime: null },
      trigger: { kind: triggerKind, sessionId, ref },
      situation: { refs: own ? [own] : [], facts: { ...facts, watching: ctx.desk?.watching?.() === true }, gauge: { level: desk.gauge(id)?.level ?? null, cls } },
      choice: { action, params },
      impact: { reversible, sessions: sessionId ? [sessionId] : [], spend: null },
    }));
    if (line && tell) ctx.broadcast?.('pilot', { ids: [id] });
    return line;
  } catch (err) {
    ctx?.log?.('[centaur] a person\'s line was not written to the decision journal:', err?.message ?? err);
    return null;
  }
}

export function routes() {
  return [{
    // Every account at AP 0, at once and with no confirmation: from anywhere a person is, a tunnel and --no-auth too.
    name: 'autopilot.off', method: 'POST', path: '/api/autopilot/off', scope: 'act', actors: HUMANS, remote: true,
    run: async (ctx) => {
      const pilot = pilotOf(ctx);
      await ctx.readJson();             // a body's `by` is not read: the lines name the door's actor
      const ids = pilot.desk.off();
      for (const id of ids) noteGauge(ctx, id, 'off', pilot.desk.gauge(id));
      if (ids.length) ctx.broadcast('pilot', { ids });
      return { status: 200, body: { ids } };
    },
  }, {
    // A person's gauge for an account: its level and what it holds below it. The rest is not the body's to change.
    name: 'autopilot.gauge', method: 'PUT', path: '/api/autopilot/gauge', scope: 'admin', actors: HUMANS, remote: false,
    run: async (ctx) => {
      const pilot = pilotOf(ctx, { widens: true });
      const body = await ctx.readJson();
      const id = partitionIn(ctx, body.partition);
      const rev = revIn(ctx, body.rev);
      const next = { level: body.level, lower: body.lower ?? {}, sessions: body.sessions ?? {}, rest: pilot.desk.gauge(id)?.rest ?? null, by: 'human', at: ctx.now(), why: 'set' };
      const gauge = act(ctx, () => pilot.desk.setGauge(id, next, { rev }));
      noteGauge(ctx, id, 'set', gauge);
      ctx.broadcast('pilot', { ids: [id] });
      return { status: 200, body: gauge };
    },
  }, {
    // A person's declaration of an account: its kind, and its name where the body gives one.
    name: 'autopilot.declare', method: 'PUT', path: '/api/autopilot/partitions/:pid', scope: 'admin', actors: HUMANS, remote: false,
    run: async (ctx, req) => {
      const pilot = pilotOf(ctx, { widens: true });
      const id = partitionIn(ctx, req.params.pid);
      const body = await ctx.readJson();
      const rev = revIn(ctx, body.rev);
      const part = act(ctx, () => pilot.desk.declare(id, { name: body.name, kind: body.kind, rev }));
      noteDeclaration(ctx, part, 'declare');
      ctx.broadcast('pilot', { ids: [id] });
      return { status: 200, body: part };
    },
  }, {
    // A person's confirmation of the declaration read from disk at the start: from now on it holds.
    name: 'autopilot.confirm', method: 'POST', path: '/api/autopilot/partitions/:pid/confirm', scope: 'admin', actors: HUMANS, remote: false,
    run: async (ctx, req) => {
      const pilot = pilotOf(ctx, { widens: true });
      const id = partitionIn(ctx, req.params.pid);
      const body = await ctx.readJson();
      const rev = revIn(ctx, body.rev);
      const part = act(ctx, () => pilot.desk.confirm(id, { rev }));
      noteDeclaration(ctx, part, 'confirm_partition');
      ctx.broadcast('pilot', { ids: [id] });
      return { status: 200, body: part };
    },
  }, {
    // An account's journal a page at a time from the newest, and the tally of its last `hours` (S38): both from one read
    // of the current file of the one journal the tower keeps for that account, reading on into the files moved aside
    // where the page or the window reaches them (PilotJournal#pageOver, #tallyOver) — a page reads three of them at
    // most. Each line carries its place in the journal, `next` is the place to ask the next page `before`, and
    // `brokenPlace` is where the lines the chain does not vouch for began as the page's marks were set (`after`). A line
    // holds no text a person wrote (CLAUDE.md rule 7).
    name: 'autopilot.journal', method: 'GET', path: '/api/autopilot/journal', scope: 'read-sensitive', actors: HUMANS, remote: true,
    run: async (ctx, req) => {
      const pilot = pilotOf(ctx);
      const q = req.query;
      const id = partitionIn(ctx, q.get('partition'));
      if (pilot.desk.gauge(id) === null) throw REFUSAL.unknown_partition(ctx);
      const hours = Math.min(HOURS_MAX, Math.max(1, Number(q.get('hours') ?? HOURS_DEFAULT) || HOURS_DEFAULT));
      // A parameter left empty is one not given: Number('') would be 0.
      const given = (name) => { const raw = q.get(name); return raw !== null && raw.trim() !== '' ? raw.trim() : undefined; };
      const since = ctx.now() - hours * HOUR;
      const journal = pilot.journals.get(id);
      if (!journal) return { status: 200, body: { partition: id, lines: [], more: false, next: null, brokenPlace: null, tally: tallyOf([], { since }) } };
      journal.verify();
      const all = journal.lines();
      const limit = given('limit');
      const { lines, more, next } = journal.pageOver(all, { before: given('before'), limit: limit === undefined ? undefined : Number(limit), who: q.get('who') === 'human' ? 'human' : null });
      const brokenPlace = journal.brokenPlace();
      return { status: 200, body: { partition: id, lines, more, next, brokenPlace, tally: journal.tallyOver(all, { since }) } };
    },
  }, {
    // Every account's directions, in the desk's order of the accounts: what is in effect, what was read from disk and is
    // only shown, and the projects a direction may be written for.
    name: 'autopilot.directions', method: 'GET', path: '/api/autopilot/directions', scope: 'read-sensitive', actors: HUMANS, remote: true,
    run: async (ctx) => {
      const pilot = pilotOf(ctx);
      const rows = rowsOf(ctx);
      return { status: 200, body: { partitions: pilot.desk.partitions().map((part) => partitionView(ctx, part, rows)) } };
    },
  }, {
    // A person's direction for an account or a project in it, at the revision they saw (0 where there was none; none
    // above DIRECTION_REV_MAX). A direction read from disk and not confirmed is not saved again as it is: only its
    // confirmation, its whole text on screen, lets it lead (409 confirm_first, from the desk). A save from an editor
    // opened empty on such a revision says so (`shown: true`), and goes only while it is still only shown: confirmed
    // meanwhile, it leads, and the person has not seen its whole text there (409 direction_led, from the desk).
    name: 'autopilot.direction.set', method: 'PUT', path: '/api/autopilot/direction', scope: 'act', actors: HUMANS, remote: true,
    run: async (ctx) => {
      const pilot = pilotOf(ctx);
      const body = await ctx.readJson();
      const part = partitionOf(ctx, pilot, body.partition);
      const target = directionTarget(ctx, part, body);
      const text = directionText(ctx, body.text);
      const rev = seenRevIn(ctx, body.rev, { max: DIRECTION_REV_MAX });
      const shown = shownIn(ctx, body.shown);
      const dir = act(ctx, () => pilot.desk.setDirection(part.id, { scope: target.scope, key: target.key, name: target.name, text, rev, shown, by: actorLabel(ctx) }));
      noteDirection(ctx, part.id, 'set_direction', target, dir);
      ctx.broadcast('pilot', { ids: [part.id] });
      return { status: 200, body: dir };
    },
  }, {
    // A person's confirmation of a direction read from disk, its whole text on screen: from now on it leads (D112). A
    // length that is no whole number from 0 is no length shown.
    name: 'autopilot.direction.confirm', method: 'POST', path: '/api/autopilot/direction/confirm', scope: 'act', actors: HUMANS, remote: true,
    run: async (ctx) => {
      const pilot = pilotOf(ctx);
      const body = await ctx.readJson();
      const part = partitionOf(ctx, pilot, body.partition);
      const target = directionTarget(ctx, part, body);
      const rev = revIn(ctx, body.rev, { max: DIRECTION_REV_MAX });
      const shownLength = Number.isInteger(body.shownLength) && body.shownLength >= 0 ? body.shownLength : -1;
      const dir = act(ctx, () => pilot.desk.confirmDirection(part.id, { scope: target.scope, key: target.key, rev, shownLength }));
      noteDirection(ctx, part.id, 'confirm_direction', target, dir);
      ctx.broadcast('pilot', { ids: [part.id] });
      return { status: 200, body: dir };
    },
  }];
}
