// The cockpit's words for what a key is about to do, and the few things it does outside itself. What a key does is
// decided by the keymap (src/core/keymap.js) and carried out by app.js; this module says it — the editor's prompt, when what
// is written would arrive, the confirm line's "what" naming its target and effect. The browser is src/cli/browser.js's.
// While the autopilot is on, the north star editor's Tab moves through the scopes a direction has: the session's own (its
// north star), its project's, and its account's whole one, then the session's again. Tab only moves; a save goes through
// the confirm code, as every send does (D34).
import { t, tOr } from '../../../web/js/i18n.js';
import { deliveryOf, stopOf } from '../../../web/js/delivery.js';
import { wakeRefusal, wakeNotes } from '../../../web/js/ledger.js';
import { LAUNCH_WORDS, REFUSAL_WORDS, launchWhy, reopenLink } from '../../../web/js/deeplink.js';
import { accountLabel } from '../../../web/js/words.js';
import { WHEN } from '../../store/desk.js';
import { safe, paint, cells, steady } from '../term.js';

/** The editors the cockpit opens, and the delivery time each starts with. */
export const EDITORS = Object.freeze({
  directive: { when: 'now', send: 'directive' },
  next: { when: 'turnEnd', send: 'directive' },
  memo: { when: null, send: 'memo' },
  memoAll: { when: null, send: 'memo' },
  northStar: { when: null, send: 'pin' },
  direction: { when: null, send: 'direction' },
  reason: { when: null, send: null },
  ticket: { when: null, send: null },
});
/**
 * The delivery time an editor starts with for a session (its row as the tower sends it): the next-prompt editor (n) of a
 * resting session starts at now — its turn has ended, so a turn-end item would wait for the end of the turn after the
 * next prompt, and now goes with that prompt (D84). Tab still moves it.
 * @param {string} kind an EDITORS key · @param {object|null} session
 */
export function editorWhen(kind, session) {
  const state = session?.status?.state;
  if (kind === 'next' && (state === 'your_turn' || state === 'idle')) return 'now';
  return EDITORS[kind]?.when ?? null;
}
/** The scopes the north star editor's Tab moves through while the autopilot is on, in their order. */
export const EDIT_SCOPES = Object.freeze(['session', 'project', 'all']);
/** The scope after this one: session → project → whole → session. */
export const nextScope = (scope) => EDIT_SCOPES[(EDIT_SCOPES.indexOf(scope) + 1) % EDIT_SCOPES.length];
/** A direction's scope in the page's words (an explicit map: no key is built); the session's has none. */
const SCOPE_WORD = { project: 'ap.dir.scope.project', all: 'ap.dir.scope.all' };
/**
 * "전체", or "프로젝트 <name>": a direction's scope as the page names it; '' for any other. `name` is what the scope names:
 * the project, or — for the whole one, where the tower lists more than one account — the account ("전체 · 회사").
 */
export function scopeWord(scope, name = null) {
  if (scope === 'all' && typeof name === 'string' && name !== '') return t('ck.dir.allOf', { account: name });
  return Object.hasOwn(SCOPE_WORD, scope ?? '') ? t(SCOPE_WORD[scope], { name: name ?? '' }) : '';
}

/**
 * Where a direction of a scope goes for a session, from what the tower answers (GET /api/autopilot/directions): the
 * account and the project whose sessions include it — for the whole account's, where no project lists the session (it
 * started in no folder the tower keys), the account its row is in (`partition`) —, what the scope names (the project as
 * the page names it, its key where it has no name; the account, as every surface names it, where the tower lists more
 * than one), and the direction as it stands: its revision, text and who wrote it — revision 0, no text and no one where
 * there is none yet, which is what a save then names —, and whether it is only shown: read from disk and confirmed by
 * nobody yet, so it leads only once a person confirms it with its whole text on screen, on the page (D112). Null where
 * neither finds the session, or for a scope that is neither a project's nor the whole account's.
 * @param {{partitions?:object[]}|null} directions @param {string} sessionId @param {string} scope
 * @param {{partition?:string|null}} [o] partition: the account the session's row is in
 * @returns {{partition:string, project:string|null, name:string|null, rev:number, text:string, by:string|null, shown:boolean}|null}
 */
export function directionTarget(directions, sessionId, scope, { partition = null } = {}) {
  if (scope !== 'project' && scope !== 'all') return null;
  const parts = (Array.isArray(directions?.partitions) ? directions.partitions : []).filter((p) => typeof p?.id === 'string');
  let part = null;
  let project = null;
  for (const p of parts) {
    project = (Array.isArray(p.projects) ? p.projects : []).find((x) => Array.isArray(x?.sessions) && x.sessions.includes(sessionId) && typeof x.key === 'string') ?? null;
    if (project) { part = p; break; }
  }
  if (!part && scope === 'all' && typeof partition === 'string') part = parts.find((p) => p.id === partition) ?? null;
  if (!part || (scope === 'project' && !project)) return null;
  const dir = scope === 'all' ? part.all : project.direction;
  return {
    partition: part.id,
    project: scope === 'project' ? project.key : null,
    name: scope === 'project' ? project.name ?? project.key : parts.length > 1 ? accountLabel(part, parts) : null,
    rev: Number.isSafeInteger(dir?.rev) ? dir.rev : 0,
    text: typeof dir?.text === 'string' ? dir.text : '',
    by: typeof dir?.by === 'string' ? dir.by : null,
    shown: dir?.fromDisk === true && dir.confirmed !== true,
  };
}

/**
 * The directions read, with a direction the tower saved (its answer to the save) put where it was saved: the whole
 * account's, or a project's of the account. A copy; what was read is not changed. As it was where it is not a read.
 * @param {{partitions?:object[]}|null} directions @param {{partition:string, scope:string, project?:string|null}} where
 * @param {object} dir
 */
export function withDirection(directions, { partition, scope, project = null }, dir) {
  if (!directions || !Array.isArray(directions.partitions) || !dir || typeof dir !== 'object') return directions;
  return {
    ...directions,
    partitions: directions.partitions.map((part) => {
      if (part?.id !== partition) return part;
      if (scope === 'all') return { ...part, all: dir };
      return { ...part, projects: (Array.isArray(part.projects) ? part.projects : []).map((p) => (p?.key === project ? { ...p, direction: dir } : p)) };
    }),
  };
}

/**
 * The editor a window may open in the footer (its ctx.edit): the kind it asks for, a directive for a kind the cockpit has
 * no editor of, and none for a direction — a direction is reached from the north star, by Tab, which knows its target.
 * @param {string} kind @returns {string|null}
 */
export const overlayEditor = (kind) => (kind === 'direction' ? null : Object.hasOwn(EDITORS, kind ?? '') ? kind : 'directive');

/** How many cells of a direction's text row B and a notice show. */
const DIR_HEAD_CELLS = 40;
/** Text made safe (D26) and cut to `max` cells at a unit's edge: a ⟨U+…⟩ mark that does not fit whole is left out. */
const safeCut = (text, max) => paint([String(text ?? '')], { cols: max });
/**
 * A direction's text as one line: its spaces and line breaks one space each. Not a BOM, which JavaScript counts as a
 * space: it stays, to be shown by its code point (D26).
 */
const oneLine = (text) => String(text ?? '').replace(/[^\S\uFEFF]+/g, ' ').replace(/^ | $/g, '');
/** A direction's text as one short line: one line, made safe, cut. */
const dirHead = (text) => safeCut(oneLine(text), DIR_HEAD_CELLS);
/** The cells of row B at a window `cols` wide: the footer cuts every row one cell short of the window (footer.js). */
const rowCells = (cols) => Math.max(1, Math.floor(Number(cols) || 80) - 1);
/**
 * Whether row B, in a window `cols` wide, draws a direction's whole text: its head is not cut — it is the whole line,
 * made safe (D26), no wider than the head's cells — and row B's first piece, "지금 v3: <head>", drawn in the steady
 * alphabet as the footer draws every row (term.js steady(): a character the terminals do not draw alike is a ⟨U+…⟩
 * mark) fits the row. One only shown shows none of its text (dirNow); none at all has none to show. What a stale
 * refusal's notice goes by, before row B has drawn the direction read again; a save goes by what row B drew (rowBDrew).
 * @param {{rev:number, text:string, shown?:boolean}|null} seen @param {number} [cols]
 */
export function rowBHolds(seen, cols = Infinity) {
  if (!Number.isSafeInteger(seen?.rev) || seen.rev < 1 || seen.shown === true) return false;
  const line = paint([oneLine(seen.text)]);
  return dirHead(seen.text) === line && cells(steady(t('ck.dir.now', { rev: seen.rev, head: line }))) <= rowCells(cols);
}
/**
 * Whether row B, as it was drawn — its pieces as the footer cut them (footer.js clip: each in the steady alphabet, the
 * one the row cannot hold cut with "…") —, drew the whole text of the direction `seen`: its first piece is "지금 v3:
 * <head>" uncut, and the head is the whole line. The cockpit writes a direction over a revision on row B's word only
 * where this held as row B was painted (app.js directionRefusal): no save goes over a text row B never drew whole.
 * @param {Array|null} row row B's pieces as drawn @param {{rev:number, text:string, shown?:boolean}|null} seen
 */
export function rowBDrew(row, seen) {
  if (!Number.isSafeInteger(seen?.rev) || seen.rev < 1 || seen.shown === true) return false;
  const line = paint([oneLine(seen.text)]);
  const first = Array.isArray(row) ? row[0] : null;
  return dirHead(seen.text) === line && Array.isArray(first) && first[1] === steady(t('ck.dir.now', { rev: seen.rev, head: line }));
}
/**
 * The direction an editor was made from, in words: "지금 v3: <head>", or that there is none yet. One only shown — read
 * from disk, confirmed by nobody — by its revision and that it is only shown, never its text: the cockpit does not show
 * it whole, and only the page's confirmation with the whole text on screen lets it lead (D112).
 */
function dirNow(seen) {
  if (!Number.isSafeInteger(seen?.rev) || seen.rev < 1) return t('ck.dir.none');
  return seen.shown === true ? t('ck.dir.shown', { rev: seen.rev }) : t('ck.dir.now', { rev: seen.rev, head: dirHead(seen.text) });
}

/**
 * What a direction's save refused as stale says, once the directions are read again: that it changed elsewhere, who
 * wrote it, and what it is now, as row B says it (dirNow). Whose whole text row B holds in a window `cols` wide
 * (rowBHolds): its head, and that a save writes over it. One only shown — the tower started again meanwhile and read it
 * from disk — by its revision and that it is only shown, never its head; one row B cannot hold, by its revision and that
 * it is too long to show here: a save over either is refused here, and both say where to read it whole and write over
 * it, the page (D112). None there any more — the tower lost what it held —: that it is now empty, as row B says it, and
 * neither a revision nor that a save writes over one. The cockpit says the same when such a save is asked for, and when
 * a draft typed over another revision is to be saved over one of these, changed elsewhere since.
 * @param {{rev:number, text:string, by:string|null, shown?:boolean}|null} seen the direction as read again
 * @param {{cols?:number}} [o] cols: the window's width, row B's
 */
export function staleWords(seen, { cols = Infinity } = {}) {
  if (!Number.isSafeInteger(seen?.rev) || seen.rev < 1) return t('ck.dir.staleNone');
  const by = typeof seen.by === 'string' && seen.by !== '' ? safeCut(seen.by, 20) : t('ck.dir.byUnknown');
  if (seen.shown === true) return t('ck.dir.staleShown', { by, rev: seen.rev });
  if (!rowBHolds(seen, cols)) return t('ck.dir.staleLong', { by, rev: seen.rev });
  return t('ck.dir.stale', { by, rev: seen.rev, head: dirHead(seen.text) });
}
/**
 * What a cockpit that started the tower tells of what waits for the human since a restart, in groups; null: nothing does.
 * @param {{directives:number, northStars:number}|null|undefined} out Index#takenOut @returns {[string,string][]|null}
 */
export function waitingWords(out) {
  const what = [out?.directives > 0 && t('ck.waiting.directives', { n: out.directives }), out?.northStars > 0 && t('ck.waiting.north', { n: out.northStars })].filter(Boolean);
  if (!what.length) return null;
  return [['yellow', t('ck.waiting')], ...[...what, t('ck.waiting.where')].flatMap((w) => [['dim', ' · '], ['', w]])];
}
/**
 * What a save from an empty editor opened on a direction only shown says once that direction was confirmed elsewhere
 * meanwhile — it leads now —: so, and what it is now, as staleWords says a direction read again: its head and that a
 * save writes over it where row B holds it whole, else that it is too long to show here and is written over on the page.
 * @param {{rev:number, text:string}} seen the direction as read again @param {{cols?:number}} [o]
 */
export function ledWords(seen, { cols = Infinity } = {}) {
  return rowBHolds(seen, cols) ? t('ck.dir.led', { rev: seen.rev, head: dirHead(seen.text) }) : t('ck.dir.ledLong', { rev: seen.rev });
}

/** The command that opens each editor. */
export const EDITOR_OF = Object.freeze({ 'edit.directive': 'directive', 'edit.next': 'next', 'edit.memo': 'memo', 'edit.memoAll': 'memoAll', 'edit.northStar': 'northStar' });

/**
 * Why a text is not put on the clipboard, or null when it may be: a paste would read it as more than its words. A
 * control character other than its line breaks and tabs (which safe() draws as spaces) does that: an ESC that ends a
 * bracketed paste and makes the rest typed keys, a lone CR that is an Enter, a bidi override. The line breaks are a
 * directive's own, and copying it at the door is how a session without hooks gets it, so they stay; the files window
 * refuses them in a path, where a break is a second command. The queue's c asks here, in its words (the default),
 * and the cockpit's y h and y l in the cockpit's (`words`), which name where the cockpit shows the text.
 * @param {string} text @param {string|null} [words] @returns {string|null}
 */
export const pasteRefusal = (text, words = null) => (String(text ?? '').split(/\r?\n/).some((line) => safe(line) !== line.replace(/\t/g, ' ')) ? words ?? t('ov.q.copyControl') : null);

/** The next delivery time: 지금 → 턴 끝 → 보류 → 지금. */
export const nextWhen = (when) => WHEN[(WHEN.indexOf(when) + 1) % WHEN.length];
const whenWord = (when) => tOr(`f.when.${when}`, String(when ?? ''));

/**
 * Why an act was refused, in the cockpit's words: the port's own reason (`why`: revoked, unreachable, read-only, ...) as
 * the footer says it, else a wake the tower would not take now by the reason its answer gave (`extra.why`, as the page
 * says it: web/js/ledger.js wakeRefusal; `row` is the session as the cockpit has it, for a reason's figure), else the
 * tower's refusal by its code, else what the error says. Every refusal the cockpit shows — the C row and the approval
 * window alike — is worded here. `raw` draws text that came from outside (the error's own message, an unknown code):
 * the approval window passes its exact().
 */
export function refusalOf(err, raw = String, row = null) {
  if (err?.why) return tOr(`ck.why.${err.why}.short`, raw(err.message ?? err.why));
  const woke = wakeRefusal(err?.code, err?.extra?.why, row?.wake);
  if (woke) return woke;
  if (err?.code) return tOr(`err.code.${err.code}`, raw(err.message ?? err.code));
  return raw(err?.message ?? err);
}

/** "▶2 shop-api": a session as the cockpit names it, by its badge and label. */
export const named = (entry) => (entry ? `▶${entry.badge ?? ''} ${entry.label ?? ''}`.trim() : '');

/** The editor's prompt, as pieces: a direction's names its scope (scopeWord). */
export function promptOf(kind, when, { scope = null, name = null } = {}) {
  if (kind === 'direction') return [['bold', `${t('ck.ed.direction', { scope: scopeWord(scope, name) })}> `]];
  const word = when ? t(`ck.ed.${kind}`, { when: whenWord(when) }) : t(`ck.ed.${kind}`);
  return [['bold', `${word}> `]];
}

/** The general words of each delivery time, where how the session stands is not known (an explicit map: no key is built). */
const WHEN_UNKNOWN = { now: 'item.when.now.tip', turnEnd: 'item.when.turnEnd.tip', hold: 'item.when.hold.tip' };

/**
 * Row B while an editor is open: to whom, and when what is written would arrive. For a directive or a next prompt that
 * is the page's own sentence for the session (web/js/delivery.js deliveryOf, D84, D46) — from the tower's row, since the
 * fleet's entry carries no status — in the warning colour when no hook was seen and nothing would go. With no row for
 * the session (it left the tower's overview meanwhile) how it stands is not known: the general words of the delivery
 * time, never the no-hook alarm. A direction says what it is now (dirNow: its revision and the head of its text, that it
 * is only shown, or that there is none yet), its scope, and that it never goes into a session — in this version nothing
 * reads it but the screens; the north star, while Tab moves through the scopes, says so.
 * @param {string} kind an EDITORS key · @param {string|null} when · @param {object|null} entry the fleet's entry (badge, label)
 * @param {{session?:object|null, now?:number, scope?:string|null, name?:string|null, scopes?:boolean, seen?:object|null,
 *   note?:string|null, unfound?:boolean}} [o] session: the
 *   tower's row for it (status, hooked, alive, …), null when it has none; the entry when not given · now: the cockpit's
 *   clock (the minutes left to wake) · scope, name: a direction's scope and what it names (scopeWord) · scopes: Tab moves
 *   the north star editor through the scopes (the autopilot is on, and the tower listed the session's account) · seen:
 *   the direction a direction's editor was made from ({ rev, text, by, shown }) · note: a refusal said after what it is
 *   now, in the place of what it is for (app.js: a save over a revision row B had not drawn yet) · unfound: no hook finds
 *   the tower, so a directive or a next prompt goes nowhere until one does
 */
export function deliverOf(kind, when, entry, { session = entry, now = NaN, scope = null, name = null, scopes = false, seen = null, note = null, unfound = false } = {}) {
  const who = entry?.badge || entry?.label ? [['bold', named(entry)], ['dim', ' · ']] : [];
  if (kind === 'directive' || kind === 'next') {
    // No hook finds the tower: nothing takes it, whenever it was to go. A held one waits for the human all the same.
    if (unfound && when !== 'hold') return [...who, ['yellow', t('state.notFound')]];
    if (!session || typeof session !== 'object') return [...who, ['dim', t(WHEN_UNKNOWN[when] ?? WHEN_UNKNOWN.now)]];
    const dl = deliveryOf(session, when, { now });
    // Where it goes first, as the page's line says it (D84): what it adds about waking follows, so the row's cut at its
    // end takes that, never where the directive goes — at 80 columns the sentence is still there.
    const wake = when === 'now' ? wakeWords(session) : [];
    return [...who, [dl.alarm ? 'yellow' : 'dim', t(dl.key, dl.vars)], ...(wake.length ? [['dim', ' · '], ...wake] : [])];
  }
  // A direction leads with what it is now — what a save writes over —, then what it is for. The session is not its target.
  // A refusal said beside it (`note`) takes the place of what it is for: row B still leads with what a save writes over.
  if (kind === 'direction') return [['dim', dirNow(seen)], ['dim', ' · '], note ? ['yellow', String(note)] : ['dim', t('ck.deliver.direction', { scope: scopeWord(scope, name) })]];
  const key = `ck.deliver.${kind}`;
  if (kind === 'memoAll') return [['dim', t(key)]];
  if (kind === 'northStar' && scopes) return [...who, ['dim', t(key)], ['dim', ' · '], ['dim', t('ck.dir.tab')]];
  return [...who, ['dim', t(key)]];
}

/**
 * What the composer's line adds about waking the session (web/js/ledger.js wakeNotes, D46), as row B says it: whole,
 * since a terminal has no hover — "cannot be woken" and why, that waking is off and the key that turns it on, a long run
 * of wakes in the warning colour. Nothing where the composer says nothing.
 * @param {object} session the tower's row
 */
function wakeWords(session) {
  const note = wakeNotes(session);
  if (!note) return [];
  if (note.kind === 'off') return [['dim', t(note.key)]];
  if (note.kind === 'streak') return [['yellow', t(note.key, note.vars)]];
  return [['yellow', `${t('wake.no')}: ${t(note.key, note.vars)}`]];
}

/** The ack an editor's waking send carries, by what the waiter's Stop said of the turn's end (an explicit map, C7). */
const WAKE_ACK = { question: true, unknown: true };
/**
 * Whether what an editor sends goes by waking the session (D93), and with the question read (D35): a directive or a next
 * prompt sent now to a hooked session the tower says can be woken (its row's `wake.ready`) — the conditions the tower's
 * route takes a wake on (lesson 7), as the page's send row asks them (web/js/delivery.js composeActions). The confirm
 * line says so (whatOf), and the code typed is the human's word that the question was read.
 * @param {{kind:string, when?:string|null}|null} editor @param {object|null} session the tower's row
 * @returns {{ack:boolean}|null}
 */
export function editorWakes(editor, session) {
  if (!editor || (editor.kind !== 'directive' && editor.kind !== 'next') || editor.when !== 'now') return null;
  if (!session || typeof session !== 'object' || session.hooked !== true || session.wake?.ready !== true) return null;
  return { ack: Object.hasOwn(WAKE_ACK, session.wake.ask ?? '') };
}

/** What t says where launchWhy finds no link the page would draw words for: the cockpit's own words (an explicit map). */
const OPEN_WORDS = { none: 'launch.ck.none', switch: 'launch.ck.attached', open: 'launch.ck.open' };

/**
 * The link t opens for a session (D89): Claude Code with `/resume <id>` in the folder it is in now — the row's
 * resume.cwd, the folder the page's reopen link takes from the same field of the detail (web/js/deck.js; D46: one source,
 * src/store/index.js summary) —, else where it started (an older tower's row carries no resume).
 * @param {object} session the tower's row @returns {{url:string}|{error:string}}
 */
export function reopenOf(session) {
  return reopenLink({ cwd: session?.resume?.cwd ?? session?.cwd ?? '', id: session?.id });
}

/**
 * Why t opens no terminal for this session, in words, or null when it may (D89): the page's predicate for its reopen
 * link (web/js/deeplink.js launchWhy, lesson 7). "The same computer" is known only to a cockpit that hosts the tower: one
 * attached to it — over loopback through ssh -L too — cannot tell, as a browser cannot (review-truth 6). A read-only
 * cockpit hosts none and is attached to none — a tower runs elsewhere and no ticket was given, or one frame —: its own
 * words, never what an older tower would say (its reader's health carries no launch). Then the link itself (reopenOf: the
 * folder, the id).
 * @param {object|null} session the tower's row for the focused session
 * @param {object|null|undefined} launch the health's `launch` (I4)
 * @param {{host?:boolean, platform?:string|null, readOnly?:boolean}} [o] host: this cockpit hosts the tower · platform:
 *   this computer's system · readOnly: this cockpit reads the transcripts itself, with no tower behind it
 * @returns {string|null}
 */
export function openRefusal(session, launch, { host = false, platform = null, readOnly = false } = {}) {
  if (!session || typeof session !== 'object') return t('ck.noFocus');
  if (readOnly === true) return t('launch.ck.readOnly');
  const why = launchWhy(launch, { session, sameComputer: host === true, platform });
  if (why !== null) return t(Object.hasOwn(LAUNCH_WORDS, why) ? LAUNCH_WORDS[why] : OPEN_WORDS[why] ?? 'launch.ck.none');
  const link = reopenOf(session);
  return link.url ? null : t(REFUSAL_WORDS[link.error] ?? REFUSAL_WORDS.cwd_relative);
}

/**
 * Why X cannot stop this session's turn, in the words the page says it with (web/js/delivery.js stopOf, D46): the tower's
 * own refusal where nothing runs that a stop would reach — stopOf()'s answer for the session as if its hook were seen,
 * as the deck draws no button there (web/js/deck.js stopRuns) —, else no hook seen, or a question or a permission prompt
 * answered in its terminal; null when a stop can be asked for. The confirm line is not opened for a session that has a reason.
 * @param {object|null} session the tower's row for it
 * @returns {string|null}
 */
export function stopRefusal(session) {
  if (!session || typeof session !== 'object' || stopOf({ ...session, hooked: true }) === null) return refusalOf({ code: 'nothing_to_stop' });
  const st = stopOf(session);
  return st.can ? null : t(st.key);
}

/**
 * What a confirm line names: the act, its target, its effect. A stop (X) names where it reaches the session — the page's
 * words for it (stopOf), from the tower's row (`session`); an editor's send that wakes the session says so (editorWakes);
 * a direction's save names its scope, and the revision it writes over.
 * @param {string} id the command id
 * @param {{entry?:object|null, editor?:{kind:string, when?:string, scope?:string, name?:string|null, seen?:{rev:number}|null}|null, host?:boolean, approvals?:number, queued?:number, session?:object|null}} ctx
 */
export function whatOf(id, { entry = null, editor = null, host = false, approvals = 0, queued = 0, session = null } = {}) {
  const label = named(entry);
  switch (id) {
    case 'edit.send': {
      const kind = editor?.kind ?? 'directive';
      // Decided as the confirm line opened (app.js keeps it on the editor), else from the row now.
      const wakes = editor && Object.hasOwn(editor, 'wake') ? editor.wake : editorWakes(editor, session);
      if (wakes) return t(wakes.ack ? 'ck.do.wake.ack' : 'ck.do.wake', { label });
      if (kind === 'directive' || kind === 'next') return t(`ck.do.send.${kind}`, { label, when: whenWord(editor?.when) });
      if (kind === 'direction') {
        const scope = scopeWord(editor.scope, editor.name);
        const rev = editor.seen?.rev;
        return Number.isSafeInteger(rev) && rev > 0 ? t('ck.do.send.directionOver', { label, scope, rev }) : t('ck.do.send.direction', { label, scope });
      }
      return t(`ck.do.send.${kind}`, { label });
    }
    case 'quit':
      if (!host) return t('ck.do.quit');
      return [t('ck.do.quit.host'), approvals ? t('ck.do.quit.approvals', { n: approvals }) : '', queued ? t('ck.do.quit.queued', { n: queued }) : ''].filter(Boolean).join(' · ');
    case 'seen': return t('ck.do.seen', { label });
    case 'page': case 'approve.page': return t('ck.do.page', { label });
    case 'policy.ack': return t('ck.do.policy');
    case 'ticket': return t('ck.do.ticket');
    case 'brief': return t('ck.do.brief', { label });
    case 'session.stop': { const st = stopOf(session); return t('ck.do.stop', { label, where: st ? t(st.key) : refusalOf({ code: 'nothing_to_stop' }) }); }
    case 'session.open': return t('ck.do.open', { label });
    default: return tOr(`key.${id}`, id);
  }
}

/**
 * How many keys a set the cockpit or `watch` keeps per request may hold (approvals heard, problems told, waits told): a
 * request adds one, so the set is kept to the newest, as `told` is (I11).
 */
export const KNOWN_MAX = 1000;

/**
 * Adds `key` to a set that keeps at most `max` keys, the oldest going first.
 * @returns {boolean} true when the key was new
 */
export function remember(set, key, max = KNOWN_MAX) {
  if (set.has(key)) return false;
  set.add(key);
  while (set.size > max) set.delete(set.values().next().value);
  return true;
}
