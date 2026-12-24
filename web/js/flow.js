// The Flow tab: a long session read by its turn index (D38). The list on the left is the session's spine — the human's
// turns, automatic runs folded into one row, compactions as thin rows, a bar on what moved since the human last looked;
// the turn selected on the right is read whole, on demand, and read again only when its row in the index changed. The
// decisions ledger (`D`) lists what was decided along the way. The Reports tab lists every report, folded to its first
// section. Nothing here decides anything; the keys only move and fold.
import { html, cx, store, useEffect, useRef, useState } from './lib.js';
import { t, tOr } from './i18n.js';
import { clock, compact, dur, explain, legible, marked } from './format.js';
import { api } from './api.js';
import { lookAtBand } from './approvals.js';
import { Turn } from './story.js';
import { Markdown } from './markdown.js';
import { kindWord as ledgerKind, approvalOutcome, askOutcome, directiveOutcome, followedWords, ledgerWords, onlyLaunched, ranAnyway, restsOnUnseen } from './ledger.js';
import { entryText, outboundWords, turnStateKey, wakeGlyph, wakeLabel, wordlessLabel } from './words.js';
import { stopWords } from './delivery.js';

const sig = (row) => JSON.stringify(row ?? null);
const KINDS_SHOWN = 3;
/** A check in a row is passed, failed or masked (its exit hidden by what came after): masked says neither. */
const CHECK_WORDS = new Set(['pass', 'fail', 'masked']);

/** A row's words: the human's prompt, or what started a turn nobody typed. */
export function rowLabel(row) {
  return (!row.human && wakeLabel(row)) || row.prompt || wordlessLabel(row);
}

/**
 * The list's entries, in turn order: a folded run of automatic turns is one entry until it is opened; with `humanOnly`
 * only the human's turns are listed.
 * @param {object[]} rows the index rows (oldest first) · @param {object[]} folds the lite detail's folds
 * @returns {Array<{row?:object, fold?:object, head?:boolean}>} head: the first row of an opened fold, which carries the fold
 */
export function entriesOf(rows, folds, { opened = new Set(), humanOnly = false } = {}) {
  const byFrom = new Map((folds ?? []).map((f) => [f.from, f]));
  const out = [];
  let skipTo = -Infinity;
  for (const r of rows) {
    if (r.n <= skipTo) continue;
    const fold = byFrom.get(r.n);
    if (fold && !opened.has(fold.from)) {
      if (!humanOnly) out.push({ fold, compactBefore: r.compactBefore ?? null });
      skipTo = fold.to;
      continue;
    }
    if (humanOnly && !r.human) continue;
    out.push({ row: r, fold: fold ?? null });
  }
  return out;
}

/** The fold that holds turn n, if one does. */
const foldOf = (folds, n) => (folds ?? []).find((f) => n >= f.from && n <= f.to) ?? null;

const OPENED_KEY = 'centaur.flow.opened';
const NEWEST_KEY = 'centaur.flow.ledger.newest';
const OPENED_KEPT = 200;

/**
 * The folds of a session's turn list the human opened, as this browser remembers them (the last OPENED_KEPT sessions):
 * the list keeps them open when it is drawn again — another language, another tab, a visit later.
 * With `next`, remembers that set (an empty one forgets the session). Returns the set remembered before.
 * @param {string} id @param {Set<number>} [next] @returns {Set<number>}
 */
export function openedFolds(id, next) {
  let all = {};
  try { all = JSON.parse(store(OPENED_KEY) || '{}') || {}; } catch { all = {}; }
  if (typeof all !== 'object' || Array.isArray(all)) all = {};
  const before = new Set((Array.isArray(all[id]) ? all[id] : []).filter((n) => Number.isInteger(n)));
  if (next instanceof Set) {
    delete all[id];
    if (next.size) all[id] = [...next].filter((n) => Number.isInteger(n));
    const ids = Object.keys(all);
    for (const old of ids.slice(0, Math.max(0, ids.length - OPENED_KEPT))) delete all[old];
    store(OPENED_KEY, JSON.stringify(all));
  }
  return before;
}

/** The text up to its second section: what a folded report shows. */
export function firstSection(text) {
  const lines = String(text ?? '').split('\n');
  let seen = false;
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^#{1,6}\s/.test(lines[i])) { if (lines[i].trim()) seen = true; continue; }
    if (seen && i > 0) return { head: lines.slice(0, i).join('\n').trimEnd(), more: true };
    seen = seen || i > 0;
  }
  return { head: String(text ?? ''), more: false };
}

/**
 * Folds (or opens) every markdown section inside `root`, one press at a time as a reader would: each press redraws
 * its document, so the next is looked up afresh. A section folded away hides its own; opening may show more to open.
 */
export async function foldAllIn(root, fold) {
  for (let i = 0; i < 400 && root; i += 1) {
    const next = [...root.querySelectorAll('[data-md-fold]')].find((el) => el.getAttribute('aria-expanded') === (fold ? 'true' : 'false'));
    if (!next) return;
    next.click();
    await new Promise((resolve) => { requestAnimationFrame(() => setTimeout(resolve, 0)); });
  }
}

/**
 * The glyph of a turn nobody typed, by what woke it (src/core/normalize.js wakeKind): the one every surface draws for it
 * (words.js WAKE_GLYPH); the generic one for any other kind.
 */
export const kindIcon = (wake) => wakeGlyph(wake);

/** What a row's counts mark at its end: an error's dot, then an open ring for calls that did not run; each says how many in its title. */
const countMarks = (st) => html`${st.errors > 0 && html`<i class="trow-dot" title=${t('turn.errors', { n: st.errors })}></i>`}${st.denied > 0 && html`<i class="trow-dot is-not-run" title=${t('turn.notRun', { n: st.denied })}></i>`}`;

/** d: the session, for what its last turn is when it has no report (words.js turnStateKey). */
function Row({ row, d, selected, unread, onPick }) {
  const state = row.state && row.state !== 'done' ? turnStateKey(row, d) : null;
  const st = row.stats ?? {};
  const label = rowLabel(row);
  return html`<button class=${cx('trow', row.human ? 'is-human' : 'is-auto', selected && 'is-selected', unread && 'is-unread', st.errors > 0 && 'has-error')}
      data-turn=${row.n} aria-current=${selected ? 'true' : undefined} onClick=${() => onPick(row.n)}>
    <span class="trow-n">${row.n}</span>
    <span class="trow-main">
      ${!row.human && html`<span class="trow-icon" aria-hidden="true">${kindIcon(row.wake)}</span>`}<span class=${cx('trow-label', !row.human && 'is-wake')} translate=${row.human ? false : undefined}>${marked(label)}</span>
      <span class="trow-meta"><span>${clock(row.start)}</span>${row.end > row.start && html`<span>${dur(row.end - row.start)}</span>`}
        ${st.edits > 0 && html`<span>✎${st.edits}</span>`}${st.tools > 0 && html`<span>${t('turn.tools', { n: st.tools })}</span>`}
        ${state && html`<span class="trow-state">${t(state)}</span>`}</span>
    </span>
    <span class="trow-marks">${countMarks(st)}${row.final && html`<b class="trow-report" title=${t('report.label')}>◆</b>`}</span>
  </button>`;
}

/** holds: the turn shown on the right is inside this closed fold, so the fold is marked where its row would be. */
function FoldRow({ fold, unread, open, holds = false, onToggle }) {
  const kinds = Object.entries(fold.byKind ?? {}).sort((a, b) => b[1] - a[1]);
  const shown = kinds.slice(0, KINDS_SHOWN).map(([k, n]) => `${tOr(`flow.kind.${k}`, k)} ${n}`).join(' · ');
  const st = fold.stats ?? {};
  return html`<button class=${cx('trow', 'is-fold', holds && 'is-selected', unread && 'is-unread', st.errors > 0 && 'has-error')} data-fold=${fold.from} aria-expanded=${open} onClick=${onToggle}>
    <span class="trow-n">⟲</span>
    <span class="trow-main"><span class="trow-label">${open ? t('flow.fold.open', { n: fold.count }) : t('flow.fold', { n: fold.count })}</span>
      <span class="trow-meta"><span>${fold.from}–${fold.to}</span>${shown && html`<span>${shown}</span>`}${st.edits > 0 && html`<span>✎${st.edits}</span>`}</span></span>
    <span class="trow-marks">${countMarks(st)}</span>
  </button>`;
}

const CompactRow = ({ c }) => html`<div class="trow-compact" role="separator">${c.preTokens ? t('flow.compact', { n: compact(c.preTokens) }) : t('flow.compact.plain')}</div>`;


/**
 * A ledger entry's kind in a word: an approval request that was Claude Code's own permission check (`apKind`, D91) is
 * named as one; every other by its kind — the words the cockpit's flow window says them in (web/js/ledger.js, D46).
 */
export function kindWord(x) {
  return ledgerKind(x);
}

/**
 * What a ledger entry came to, in words; never a code. An approval request, a question and a plan in the words every
 * surface shares (web/js/ledger.js, D46): in a headless session a request given back to the terminal had none to ask in
 * and was denied (GROUND-TRUTH §3); one that expired ended with no terminal to ask, as the watch line and the cockpit's
 * away recap say it; one nobody answered at the tower — its session's turn or process ended first (ENDED), or, headless,
 * Claude Code settled it as the session went on (K5) — says so; a question or a plan the tower decided says it was
 * (AT_TOWER). A directive a wake waiter holds is waking, as the composer and the watch say it (directiveOutcome, D93);
 * one the record shows read says what followed it too. A stop says what became of it (stopWords); an approval a stop
 * denied, that (`stopped`, C4) — an outcome of a shape not known here claims nothing.
 * @param {object} x the entry · @param {boolean} [headless] the session is headless
 */
export function ledgerOutcome(x, headless = false) {
  if (x.kind === 'stop') return stopWords(x);
  if (x.kind === 'approval') return approvalOutcome(x, headless);
  if (x.kind === 'directive' || x.kind === 'queued') return directiveOutcome(x);
  if (x.kind === 'question' || x.kind === 'plan') return askOutcome(x);
  if (x.kind === 'compact' && x.n > 1) return t('flow.compact.run', { n: x.n, from: clock(x.ts), to: clock(x.to) });
  if (x.kind === 'compact') return x.tokens ? t('flow.compact', { n: compact(x.tokens) }) : t('flow.compact.plain');
  return outboundWords(x);
}
/**
 * The decisions that stand in a turn, for its in-turn row: those whose turn it is and, of those with no turn of their own
 * (a directive not yet read, one pasted by hand), those of its time — said to be inferred, as any turn matched by a time
 * is (`refBy`, src/core/flow.js decisionsOf). Its prompt is its head, not a decision in it.
 * @param {object[]} decisions the lite detail's · @param {{n:number, start:number, end?:number}|null} row the turn's
 * @returns {object[]}
 */
export function decisionsIn(decisions, row) {
  if (!row || !Array.isArray(decisions)) return [];
  const own = decisions.filter((x) => x.kind !== 'prompt' && (x.ref === row.n || (x.ref == null && x.ts >= row.start && x.ts <= (row.end ?? row.start))));
  return own.map((x) => (x.ref == null ? { ...x, refBy: 'time' } : x));
}
/**
 * The words of a turn's in-turn decisions row: each decision's kind and, when it has any, what it came to in the ledger's
 * words (ledgerOutcome), then that its turn is inferred where it is (`refBy`), joined by " · ". In a headless session an
 * approval given back says it was denied, as the ledger does (D84). What followed a directive (`after`) is left to the ledger: the turn's own files and checks stand
 * beside this row.
 * @param {object[]} decisions the turn's decisions · @param {boolean} [headless] the session is headless
 * @returns {string}
 */
export function inTurnDecisions(decisions, headless = false) {
  return decisions.map((x) => {
    const outcome = ledgerOutcome(x.after ? { ...x, after: null } : x, headless);
    return `${kindWord(x)}${outcome ? ` · ${outcome}` : ''}${x.refBy ? ` ${t('flow.inTurn.inferred')}` : ''}`;
  }).join(' · ');
}
/**
 * What an entry's words leave out, as its title: that an approval's say how the whole call ended, or, of a call that only
 * started work in the background (onlyLaunched), that they say no more, and the tab that says how the work went if it is
 * listed there; that what followed a directive is the order in the record, not what the directive caused, and, where its
 * words rest on what was not seen (restsOnUnseen), what may not show — each only where the row says such words
 * (followedWords); and that a push or a pull request read from a command or a tool call says nothing of the remote. Null
 * for any other, and for a push or a pull request whose call was cut off (`cut`): the title says its call ended.
 * @param {object} x the entry @returns {string|null}
 */
export function ledgerTip(x) {
  const followed = followedWords(x) !== '';
  if (x.kind === 'approval') return followed ? t(onlyLaunched(x) ? 'flow.came.launched.tip' : 'flow.came.tip') : null;
  if (followed) {
    const order = t('flow.after.tip');
    return restsOnUnseen(x) ? `${order}\n${x.after.none ? `${t('flow.after.none.tip')} ` : ''}${t('flow.after.unseen.tip')}` : order;
  }
  if (x.cut === true) return null;
  return x.kind === 'push' || (x.kind === 'pr' && x.linked !== true) ? t('flow.sent.tip') : null;
}

/**
 * The ledger's entries: the human's prompts from the index rows the list holds (the lite detail's page and every page
 * read back with '이전 턴'), and every decision the lite detail carries — less a prompt the list already holds as a row.
 * The lite detail leaves out only the prompts of its own page, so after paging back its decisions still carry the
 * prompts of the rows read back. A prompt is known by where it is — its line, or its turn when it has no line — never
 * by its words: two prompts can say the same, and a row and a decision clip one prompt at different lengths.
 */
export function ledgerOf(decisions, rows) {
  const human = (rows ?? []).filter((r) => r.human);
  const lines = new Set(human.map((r) => r.line).filter(Number.isFinite));
  const turns = new Set(human.map((r) => r.n));
  const held = (x) => x?.kind === 'prompt' && (Number.isFinite(x.line) ? lines.has(x.line) : turns.has(x.ref));
  const prompts = human.map((r) => ({ ts: r.start, kind: 'prompt', line: r.line, text: r.prompt, ref: r.n }));
  return [...(Array.isArray(decisions) ? decisions : []).filter((x) => !held(x)), ...prompts].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
}

/**
 * The ledger's entries with each run of compactions — one after another, nothing decided between them — as one entry:
 * `n` of them, from the first's time (`ts`) to the last's (`to`), with the last one's tokens. A lone compaction stays as it was.
 * @param {object[]} entries in time order @returns {object[]}
 */
export function foldCompactions(entries) {
  const out = [];
  for (const x of entries ?? []) {
    const last = out.at(-1);
    if (x?.kind === 'compact' && last?.kind === 'compact') out[out.length - 1] = { ...last, n: (last.n ?? 1) + 1, to: x.ts, tokens: x.tokens ?? last.tokens };
    else out.push(x);
  }
  return out;
}

/**
 * The decisions ledger: the human's prompts (from the index rows) and every other decision the lite detail carries. An
 * approval's command is drawn as it runs (legible()); every other entry is words — a prompt, an item queued at the desk
 * (an assistant's draft among them), a plan — drawn with the marks of its hidden characters in its own direction (marked()).
 * The button to an entry's turn says that the turn is inferred where it is (`refBy`).
 */
export function Ledger({ d, rows, onPick }) {
  // Newest first unless the human asks for the old order: a long session's latest decisions are on its first screen.
  const [newest, setNewest] = useState(() => store(NEWEST_KEY) !== '0');
  const flip = () => { store(NEWEST_KEY, newest ? '0' : '1'); setNewest(!newest); };
  const folded = foldCompactions(ledgerOf(d.decisions, rows));
  const all = newest ? [...folded].reverse() : folded;
  if (!all.length) return html`<p class="muted">${t('flow.ledger.none')}</p>`;
  return html`<button class="ghost ledger-order" aria-pressed=${newest} onClick=${flip}>${t('flow.ledger.newest')}</button>
    <ol class="ledger flow-ledger">${all.map((x, i) => {
    const said = ledgerWords(x, ledgerOutcome, d.headless === true);
    return html`<li key=${`${x.kind}-${x.line ?? i}-${i}`} data-kind=${x.kind}>
      <span class="muted">${clock(x.ts, true)}</span>
      <span class="flag">${kindWord(x)}</span>
      <span class="text"><span class=${cx(x.kind === 'approval' && 'mono')} translate=${false}>${x.kind === 'approval' ? legible(x.text ?? '') : marked(entryText(x))}</span>
        ${said && html`<span class=${cx('ledger-out', ranAnyway(x) && 'ev-failing')} title=${ledgerTip(x)}>${marked(said)}</span>`}</span>
      ${x.ref && onPick ? html`<button class="linkish" onClick=${() => onPick(x.ref)}>${t(x.refBy ? 'flow.goto.inferred' : 'flow.goto', { n: x.ref })}</button>` : html`<span></span>`}
    </li>`;
  })}</ol>`;
}

/**
 * The report of the selected turn, as markdown, with what its evidence says when it is the session's latest: where the
 * deck says a finished turn's words (wave C, page density), the status line referring to it by its turn. Clamped to
 * eighteen lines with "더 보기" — whole once the human asked for all of it (the status line's turn, "전체 보기").
 * @param {{whole?:boolean, arrive?:boolean, onArrived?:Function|null}} props arrive: the human asked to read it just now:
 *   it is brought into view, and the keyboard's focus with it
 */
function ReportBlock({ d, n, final, latest, onRaw, whole = false, arrive = false, onArrived = null }) {
  const ev = d.evidence;
  const box = useRef(null);
  useEffect(() => {
    const el = box.current;
    if (!arrive || !el) return;
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.top > window.innerHeight - 120) el.scrollIntoView?.({ block: 'start' });
    el.focus?.({ preventScroll: true });
    onArrived?.();
  }, [arrive]);
  // A region named by its label: where the focus lands (arrive), a screen reader hears the report, not the label line's
  // verdict and its raw-record button, which a section with no name of its own is read by.
  return html`<section class="report is-top" ref=${box} tabindex="-1" role="region" aria-label=${t('report.label')}>
    <div class="report-label">${t('report.label')}
      ${latest && ev?.state && html`<span class=${`ev-${ev.state}`} title=${ev.state === 'unclear' ? t('ev.unclear.tip') : t('ev.tip')}>${t('g.evidence')}: ${t(`ev.${ev.state}`)}</span>`}
      ${onRaw && final.line !== null && final.line !== undefined && html`<button class="linkish" onClick=${() => onRaw(final.line, final.line)}>${t('act.raw')}</button>`}</div>
    <${Markdown} text=${final.text ?? ''} clamp=${whole ? 0 : 18} memoryKey=${`report:${d.id}:${n}`} />
  </section>`;
}

/**
 * What this turn touched: the files it changed (paths the session chose, drawn with the marks of their hidden characters,
 * marked()), the checks it ran (a hidden result stays hidden), what was decided in it.
 */
export function InThisTurn({ row, decisions, headless = false }) {
  const checks = row?.checks ?? [];
  const changed = row?.changed ?? [];
  if (!checks.length && !changed.length && !decisions.length) return null;
  return html`<section class="in-turn">
    <h3>${t('flow.inTurn')}</h3>
    ${changed.length > 0 && html`<div class="in-turn-row"><b>${t('flow.inTurn.files')}</b><span class="mono" translate=${false}>${changed.map((file, i) => [i > 0 && ', ', marked(file)])}</span>${row.changedMore > 0 && html` <span class="muted">${t('items.more', { n: row.changedMore })}</span>`}</div>`}
    ${checks.length > 0 && html`<div class="in-turn-row"><b>${t('flow.inTurn.checks')}</b>${checks.map((c) => html`<span class=${cx('chk', `ck-${c.outcome}`)}>${t(`ev.check.${CHECK_WORDS.has(c.outcome) ? c.outcome : 'masked'}`, { what: tOr(`ev.what.${c.cat}`, tOr(`cat.${c.cat}`, c.cat)) })}${c.elsewhere ? ` (${t('flow.elsewhere')})` : ''}</span>`)}</div>`}
    ${decisions.length > 0 && html`<div class="in-turn-row"><b>${t('flow.inTurn.decisions')}</b><span>${marked(inTurnDecisions(decisions, headless))}</span></div>`}
  </section>`;
}

/**
 * The rows a list holds: those it held before, below the lite detail's own, and the lite detail's own, which are the
 * freshest of their turns. `held` is what the list held last time, so a row the detail's window has moved past stays.
 * @param {{rows:object[], folds:object[]}} held · @param {object[]} own the lite detail's rows · @param {object[]} ownFolds
 * @returns {{rows:object[], folds:object[]}}
 */
export function pageRows(held, own, ownFolds = []) {
  const first = own[0]?.n ?? Infinity;
  return {
    rows: [...(held?.rows ?? []).filter((r) => r.n < first), ...own],
    folds: [...(held?.folds ?? []).filter((f) => f.to < first), ...(ownFolds ?? [])],
  };
}

/**
 * The rows of every page loaded so far: older pages (read as the reader asks) before the lite detail's own. Once the
 * reader has paged back, every row the list held is kept: a new turn moves the lite detail's window on, and the row
 * that started it is then in neither the window nor the page read before.
 */
function useRows(d) {
  const [older, setOlder] = useState(null);           // null until the reader paged back; then { more } of the last page
  const held = useRef(null);                          // every row the list held since then, with its folds
  const [error, setError] = useState('');
  const own = d.story?.index ?? [];
  const ownFolds = d.story?.folds ?? [];
  const { rows, folds } = held.current ? pageRows(held.current, own, ownFolds) : { rows: own, folds: ownFolds };
  if (held.current) held.current = { rows, folds };
  const more = older ? older.more : !!d.story?.more;
  const loadMore = async () => {
    setError('');
    const from = rows[0]?.n;
    try {
      const page = await api.lite(d.id, from);
      const now = held.current ?? { rows, folds };
      const before = now.rows[0]?.n ?? Infinity;
      held.current = {
        rows: [...(page?.story?.index ?? []).filter((r) => r.n < before), ...now.rows],
        folds: [...(page?.story?.folds ?? []).filter((f) => f.to < before), ...now.folds],
      };
      setOlder({ more: !!page?.story?.more });
    } catch (e) { setError(explain(e)); }
  };
  return { rows, folds, more, loadMore, error };
}

/**
 * @param {{d:object, now:number, lookedAt:number, onRaw:Function|null, keys:{current:any}, reportWhole?:number|null,
 *   goTo?:{n:number, at:number}|null, onGone?:Function|null}} props
 *   d: the lite detail · lookedAt: rows that ended after this are new to the human (a bar marks them) · keys: where the
 *   deck sends `[ ] { } h o O D z x` · reportWhole: the turn whose report the human asked to read whole (kept by the deck)
 *   · goTo: the status line's turn ("전체 보기"), to show it with the report in view; onGone once done
 */
export function FlowTab({ d, lookedAt, onRaw, keys, reportWhole = null, goTo = null, onGone = null }) {
  const { rows, folds, more, loadMore, error: moreError } = useRows(d);
  const last = d.story?.last ?? null;
  const lastN = rows.at(-1)?.n ?? last?.n ?? null;
  const [picked, setPicked] = useState(null);         // null: the latest turn, whichever it is
  const [opened, setOpenedNow] = useState(() => openedFolds(d.id));
  const setOpened = (next) => { openedFolds(d.id, next); setOpenedNow(next); };
  const [humanOnly, setHumanOnly] = useState(false);
  const [ledger, setLedger] = useState(false);
  const [unfolded, setUnfolded] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [turn, setTurn] = useState(null);             // { n, sig, whole } the selected turn as read
  const [arrive, setArrive] = useState(null);         // the turn whose report comes into view next, as asked
  const [error, setError] = useState('');
  const panel = useRef(null);
  const list = useRef(null);
  const mine = useRef(null);                          // this list's key handler, while it is the one in place
  const n = picked ?? lastN;
  const row = rows.find((r) => r.n === n) ?? null;
  const rowSig = sig(row);

  // The latest turn comes whole with the lite detail. Any other is read once, and again only when its row changed.
  const whole = n !== null && last && last.n === n ? last : turn && turn.n === n ? turn.whole : null;
  useEffect(() => {
    if (n === null || (last && last.n === n)) return undefined;
    if (turn && turn.n === n && turn.sig === rowSig) return undefined;
    let live = true;
    setError('');
    api.turn(d.id, n).then((x) => { if (live) setTurn({ n, sig: rowSig, whole: x }); }, (e) => { if (live) setError(explain(e)); });
    return () => { live = false; };
  }, [d.id, n, rowSig, last?.n]);

  // keep: the turn's phases stay as they are unfolded (it is the one on screen already)
  const pick = (to, { keep = false } = {}) => {
    const fold = foldOf(folds, to);
    if (fold && !opened.has(fold.from)) setOpened(new Set([...opened, fold.from]));
    setPicked(to === lastN ? null : to);
    setLedger(false);
    if (!keep) { setUnfolded(false); setStepsOpen(false); }
    requestAnimationFrame(() => {
      list.current?.querySelector(`[data-turn="${to}"]`)?.scrollIntoView?.({ block: 'nearest' });
      lookAtBand();                          // the page may have moved with it, and the band of requests with the page (D19)
    });
  };
  // The status line's turn ("전체 보기"): that turn, from whatever turn or view was on screen, its row in the list (one
  // already on screen keeps its phases as they are), its report brought into view; the deck has asked for it whole. A turn
  // the human-only filter hides (one nobody typed) turns the filter off: its row is shown, and selected.
  useEffect(() => {
    if (!goTo) return;
    if (humanOnly && !rows.find((r) => r.n === goTo.n)?.human) setHumanOnly(false);
    pick(goTo.n, { keep: goTo.n === n && !ledger });
    setArrive(goTo.n);
    onGone?.();
  }, [goTo]);
  const toggleFold = (from) => { const next = new Set(opened); if (next.has(from)) next.delete(from); else next.add(from); setOpened(next); };

  const entries = entriesOf(rows, folds, { opened, humanOnly });
  const order = rows.filter((r) => !humanOnly || r.human).map((r) => r.n);
  const humans = rows.filter((r) => r.human).map((r) => r.n);
  const step = (list, dir) => {
    if (!list.length) return;
    const at = list.indexOf(n);
    const to = at === -1 ? (dir > 0 ? list.find((x) => x > n) ?? list.at(-1) : [...list].reverse().find((x) => x < n) ?? list[0]) : list[Math.max(0, Math.min(list.length - 1, at + dir))];
    if (to !== undefined && to !== n) pick(to);
  };
  // The keys act on what is on screen: the handler is the one of the drawing now committed, put in place as it is
  // drawn — not after the frame, when an effect would run, so a key pressed right after h or a step reads the new list.
  if (keys) {
    keys.current = mine.current = (k) => {
      if (k === '[') step(order, -1);
      else if (k === ']') step(order, 1);
      else if (k === '{') step(humans, -1);
      else if (k === '}') step(humans, 1);
      // (Toggled from what is current, not from this drawing: two presses before the page draws again are two toggles.)
      else if (k === 'h') setHumanOnly((v) => !v);
      else if (k === 'o') setUnfolded((v) => !v);
      else if (k === 'O') { setUnfolded(true); setStepsOpen((v) => !v); }
      else if (k === 'D') setLedger((v) => !v);
      else if (k === 'z' || k === 'x') foldAllIn(panel.current, k === 'z');
      else return false;
      return true;
    };
  }
  // A deck or list drawn in its place may already have put its own handler there: only this one's is taken away.
  useEffect(() => () => { if (keys && keys.current === mine.current) keys.current = null; }, []);

  const looked = Number.isFinite(lookedAt) ? lookedAt : Infinity;
  const isNew = (r) => (r.end ?? r.start ?? 0) > looked;
  // Opened, the list shows where the human is: the first row new to them, else the turn selected (the latest) — centred in
  // the list, which scrolls by itself; the page does not move.
  useEffect(() => {
    const box = list.current;
    if (!box) return;
    const target = box.querySelector('.trow.is-unread') ?? box.querySelector('.trow.is-selected');
    if (!target) return;
    // A list taller than what is left of the window below its top ends where the window ends, so the row it opens at is on
    // the first screen (the latest turn is the list's last row); then the row is centred in it.
    const a = box.getBoundingClientRect();
    const room = Math.floor(window.innerHeight - Math.max(a.top, 0) - 8);
    if (room >= 200 && box.clientHeight > room) box.style.maxHeight = `${room}px`;
    const b = target.getBoundingClientRect();
    box.scrollTop += (b.top - a.top) - (box.clientHeight - b.height) / 2;
  }, [d.id]);
  const inTurn = decisionsIn(d.decisions, row);
  const fresh = rows.filter(isNew).length;

  return html`<div class="flow" data-flow=${d.id}>
    <nav class="flow-list" ref=${list} aria-label=${t('flow.list')}>
      <div class="flow-tools">
        <button class="ghost" aria-pressed=${humanOnly} onClick=${() => setHumanOnly(!humanOnly)} title=${t('flow.key.h')}>${t('flow.humanOnly')}</button>
        <button class="ghost" aria-pressed=${ledger} onClick=${() => setLedger(!ledger)} title=${t('flow.key.D')}>${t('flow.ledger')}</button>
        ${fresh > 0 && html`<span class="flow-fresh" title=${t('flow.fresh.tip')}>${t('flow.fresh', { n: fresh })}</span>`}
      </div>
      ${more && html`<button class="linkish flow-more" onClick=${loadMore}>${t('flow.older')}</button>`}
      ${moreError && html`<p class="form-error" role="alert">${moreError}</p>`}
      ${!rows.length && html`<p class="muted">${t('intent.empty')}</p>`}
      ${entries.map((e) => {
        const c = e.row ? e.row.compactBefore : e.compactBefore;
        const head = e.row && e.fold && e.fold.from === e.row.n;
        return html`${c && html`<${CompactRow} c=${c} />`}
          ${head && html`<${FoldRow} fold=${e.fold} open=${true} unread=${false} onToggle=${() => toggleFold(e.fold.from)} />`}
          ${e.row
            ? html`<${Row} key=${e.row.n} row=${e.row} d=${d} selected=${e.row.n === n && !ledger} unread=${isNew(e.row)} onPick=${pick} />`
            : html`<${FoldRow} key=${`f${e.fold.from}`} fold=${e.fold} open=${false} holds=${!ledger && n !== null && n >= e.fold.from && n <= e.fold.to}
                unread=${(e.fold.end ?? 0) > looked} onToggle=${() => toggleFold(e.fold.from)} />`}`;
      })}
    </nav>
    <div class="flow-panel" ref=${panel}>
      ${ledger
        ? html`<section class="flow-ledger-pane"><h3>${t('flow.ledger')}</h3><${Ledger} d=${d} rows=${rows} onPick=${pick} /></section>`
        : n === null ? html`<p class="muted">${t('intent.empty')}</p>`
          : html`${error && html`<p class="form-error" role="alert">${error}</p>`}
            ${whole
              ? html`<${Turn} key=${`${n}-${unfolded}`} turn=${whole} d=${d} defaultOpen=${true} onRaw=${onRaw} unfolded=${unfolded} stepsOpen=${stepsOpen}
                  report=${whole.final ? html`<${ReportBlock} d=${d} n=${n} final=${whole.final} latest=${n === lastN} onRaw=${onRaw}
                    whole=${reportWhole === n} arrive=${arrive === n} onArrived=${() => setArrive(null)} />` : null} />`
              : html`<div class="turn is-loading" aria-busy="true"><p class="turn-prompt" translate=${false}>${row ? marked(rowLabel(row)) : ''}</p><p class="muted">${t('pg.loading')}</p></div>`}
            <${InThisTurn} row=${row} decisions=${inTurn} headless=${d.headless === true} />`}
    </div>
  </div>`;
}

/**
 * Every report of the session, newest first, each folded to its first section; the whole of one is read on request.
 * @param {{d:object, onRaw:Function|null}} props
 */
export function ReportsTab({ d }) {
  const { rows, more, loadMore, error } = useRows(d);
  const [whole, setWhole] = useState({});             // n → full text, once asked for
  const [failed, setFailed] = useState('');
  const reports = rows.filter((r) => r.final && r.final.text).reverse();
  const readAll = async (r) => {
    setFailed('');
    const last = d.story?.last;
    if (last && last.n === r.n && last.final) { setWhole({ ...whole, [r.n]: last.final.text }); return; }
    try { const x = await api.turn(d.id, r.n); setWhole({ ...whole, [r.n]: x?.final?.text ?? r.final.text }); } catch (e) { setFailed(explain(e)); }
  };
  if (!reports.length && !more) return html`<p class="muted">${t('flow.reports.none')}</p>`;
  return html`<div class="reports">
    ${failed && html`<p class="form-error" role="alert">${failed}</p>`}
    ${reports.map((r) => {
      const all = whole[r.n];
      const part = firstSection(r.final.text);
      const cut = !all && (part.more || r.final.cut);
      return html`<article class="report-item" key=${r.n} data-turn=${r.n}>
        <header class="report-item-head"><b>${t('flow.turn', { n: r.n })}</b> <span class="muted">${clock(r.end ?? r.start, true)}</span>
          <span class="report-item-prompt" translate=${r.human ? false : undefined}>${marked(rowLabel(r))}</span></header>
        <${Markdown} text=${all ?? part.head} memoryKey=${`reports:${d.id}:${r.n}${all ? ':all' : ''}`} />
        ${cut && html`<button class="linkish" onClick=${() => readAll(r)}>${t('flow.reports.all')}</button>`}
      </article>`;
    })}
    ${more && html`<button class="linkish flow-more" onClick=${loadMore}>${t('flow.older')}</button>`}
    ${error && html`<p class="form-error" role="alert">${error}</p>`}
  </div>`;
}
