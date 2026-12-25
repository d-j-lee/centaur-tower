// `h`: the focused session's flow, one row a turn (src/core/flow.js turnIndex), automatic turns that ran one after another
// folded into one row (foldAuto), under the session's north star and its latest intentions. Enter opens a turn (its
// intentions, its report's head, what it changed) or a fold (its turns); what is open is kept for the session while the
// cockpit runs (ctx.kept). `r` reads the selected turn's raw records through the port, `d` lists what was decided
// (decisionsOf). A record is drawn in the steady alphabet: what a transcript holds never reaches the terminal as a control.
import { t, tOr } from '../../../../web/js/i18n.js';
import { entryText, hhmm, outboundWords, wakeGlyph, wakeLabel, wordlessLabel, STATE_STYLE, STATE_GLYPH } from '../../../../web/js/words.js';
import { stopWords } from '../../../../web/js/delivery.js';
import { kindWord, approvalOutcome, askOutcome, directiveOutcome, followedWords, ledgerWords, onlyLaunched, ranAnyway, restsOnUnseen } from '../../../../web/js/ledger.js';
import { turnIndex, foldAuto, decisionsOf } from '../../../core/flow.js';
import { wrap } from '../../brief.js';
import { aside, whole } from '../../term.js';
import { createList, loader, refusal, letter, fitRow } from './frame.js';

/** A raw view reads at most this many records from where the turn starts. */
const RAW_LINES = 40;
/** A record is drawn up to this many characters of its JSON. */
const RAW_CHARS = 4000;
/** How many intentions the head shows. */
const INTENTS = 3;
/**
 * The note under the decisions, by the words on the screen that need one: how a call ended (`came`), what followed a
 * directive (`after`). Under it, on as many rows as each needs: where a call only started work in the background
 * (web/js/ledger.js onlyLaunched), that its row says no more, and this terminal's window that says how the work went if it
 * lists it; and where words rest on what was not seen (restsOnUnseen), what may not show, in the page's words.
 */
const FOOT = { came: 'ov.fl.came', after: 'ov.fl.after', both: 'ov.fl.both' };
/** The rows of the decisions' list that no sentence at the foot takes: its heading and three more, a decision with what it came to. */
const LIST_KEPT = 4;
const HUMAN = new Set(['steer', 'directive', 'compact']);
/** The rows whose outcome is words of the interface's own, which cut may say the opposite. A stop's is a sentence, a push's and a pull request's are names. */
const OUTCOME_WHOLE = new Set(['directive', 'queued', 'approval', 'question', 'plan']);

const list = (v) => (Array.isArray(v) ? v : []);
const firstLine = (text) => String(text ?? '').split(/\r?\n/).find((l) => l.trim()) ?? '';
/**
 * A turn nobody typed (a turn index row): the glyph of what woke it (words.js WAKE_GLYPH) and its words (words.js
 * wakeLabel: a background task's by how it ended), the page's and every terminal's.
 */
const wakeWord = (r) => `${wakeGlyph(r.wake)} ${wakeLabel(r) ?? t('turn.wake.other')}`;
/** "실행되지 않음 1": how many of the calls did not run; nothing where none. */
const notRun = (x) => (x?.denied ? t('turn.notRun', { n: x.denied }) : '');
const statsOf = (s) => [t('ov.fl.stats', { tools: s?.tools ?? 0, edits: s?.edits ?? 0, errors: s?.errors ?? 0 }), notRun(s)].filter(Boolean).join(' · ');
const checksOf = (checks) => list(checks).map((c) => [c.outcome === 'pass' ? 'green' : c.outcome === 'fail' ? 'red' : 'yellow',
  ` ${c.outcome === 'pass' ? '✓' : c.outcome === 'fail' ? '✗' : '?'}${c.cat ?? ''}`]);

/** The head's second and third rows: the north star with where it came from, and the latest intentions. */
function leadOf(d, flat) {
  const north = d?.northStarFull;
  const northRow = north?.text
    ? [['bold', `★ ${t('deck.north')}: `], ['', firstLine(north.text)], ['dim', ` · ${north.source === 'first-prompt' ? t('deck.north.first') : t('deck.north.human')}`]]
    : [['dim', `★ ${t('ov.fl.noNorth')}`]];
  // The latest turn that stated any: its last few intentions, in order.
  let titles = [];
  for (let i = flat.length - 1; i >= 0 && !titles.length; i -= 1) {
    titles = list(flat[i].phases).filter((p) => p?.title && !HUMAN.has(p.src)).map((p) => firstLine(p.title)).slice(-INTENTS);
  }
  return [northRow, [['bold', `▸ ${t('ov.fl.intent')}: `], ['', titles.join(' → ') || '—']]];
}

/**
 * What a decision came to, in the page's words (web/js/flow.js ledgerOutcome): never a code. An approval request, a
 * question and a plan in the words the page's ledger takes from the same place (web/js/ledger.js, D46): in a headless
 * session nobody sits at the terminal, so a request given back to it was denied, and one that expired ended with no
 * terminal to ask (D84); one nobody answered at the tower says so (ENDED, K5); a question or a plan the tower answered
 * says it was (AT_TOWER, K7); a directive a wake waiter holds is waking (directiveOutcome, D93).
 */
function outcomeWords(x, headless = false) {
  const o = x.outcome;
  if (x.kind === 'approval') return approvalOutcome(x, headless);
  if (x.kind === 'directive' || x.kind === 'queued') return directiveOutcome(x);
  if (x.kind === 'question' || x.kind === 'plan') return askOutcome(x);
  if (x.kind === 'compact') return Number.isFinite(x.tokens) && x.tokens > 0 ? t('flow.compact', { n: x.tokens.toLocaleString() }) : t('flow.compact.plain');
  if (x.kind === 'north') return o === 'first-prompt' ? t('deck.north.first') : o ? t('deck.north.human') : '';
  if (x.kind === 'stop') return stopWords(x);
  return outboundWords(x);
}

/** "◆ 새로": a turn read after the human last looked, in your turn's glyph and colour (D78). */
const unread = (r) => (r.unread ? [[STATE_STYLE.your_turn, ` ${STATE_GLYPH.your_turn} ${t('ov.fl.unread')}`]] : []);

function turnPieces(r) {
  const what = r.human ? [r.prompt ? ['', firstLine(r.prompt)] : ['dim', wordlessLabel(r)]] : [['dim', wakeWord(r)]];
  return [['bold', `T${r.n} `], ['dim', `${hhmm(r.start)} `], ...what, aside('dim', ` · ${statsOf(r.stats)}`), ...checksOf(r.checks), ...unread(r)];
}

export function createFlow(ctx) {
  const sid = ctx.focus();
  const kept = ctx.kept?.(`flow:${sid}`) ?? {};
  kept.open ??= new Set();
  const view = createList();
  const scroll = createList({ selectable: false });
  let mode = 'turns';                  // turns · raw · decisions
  let raw = null;                      // { from, to, records, error, loaded }
  const d = loader(ctx, () => (sid ? ctx.port.detail(sid) : null));
  d.load();

  const rowsOf = () => {
    const flat = turnIndex(d.value?.story, { commands: d.value?.commands ?? [], seenAt: d.value?.seenAt ?? null });
    return { flat, rows: foldAuto(flat) };
  };
  const idOf = (r) => (r.auto ? `a${r.from}` : `t${r.n}`);

  function turnsBody(flat, rows) {
    const body = [];
    const byN = new Map(flat.map((r) => [r.n, r]));
    for (const r of rows) {
      const id = idOf(r);
      const open = kept.open.has(id);
      if (r.auto) {
        body.push({ id, pieces: [['bold', `${open ? '▾' : '▸'} `], ['', t('ov.fl.auto', { count: r.count, from: r.from, to: r.to })], aside('dim', ` · ${statsOf(r.stats)}`), ...unread(r)] });
        if (open) for (const n of list(r.turns)) { const m = byN.get(n); if (m) body.push({ pieces: [['', '      '], ...turnPieces(m)] }); }
        continue;
      }
      body.push({ id, pieces: [['bold', `${open ? '▾' : '▸'} `], ...turnPieces(r)] });
      if (!open) continue;
      // What did not run stands before a phase's title: a narrow row cuts the title.
      for (const p of list(r.phases)) body.push({ pieces: [['dim', `      · ${p.denied ? `${notRun(p)} · ` : ''}`], [p.errors ? 'red' : '', firstLine(p.title) || '—']] });
      if (r.phasesMore) body.push({ pieces: [['dim', `      … +${r.phasesMore}`]] });
      if (r.final?.text) body.push({ pieces: [[STATE_STYLE.your_turn, `      ${STATE_GLYPH.your_turn} ${t('w.report')}: `], ['', firstLine(r.final.text)]] });
      if (list(r.changed).length) body.push({ pieces: [['dim', `      ${t('ov.fl.changed', { files: r.changed.join(', ') })}${r.changedMore ? ` +${r.changedMore}` : ''}`]] });
    }
    if (!body.length) body.push({ pieces: [['dim', t('ov.fl.empty')]] });
    return body;
  }

  function rawBody(cols) {
    if (!raw.loaded) return [{ pieces: [['dim', t('ov.loading')]] }];
    if (raw.error) return [{ pieces: [['red', t('raw.err', { why: refusal(raw.error) })]] }];
    if (!raw.records.length) return [{ pieces: [['dim', t('raw.none')]] }];
    const body = [];
    for (const { line, record } of raw.records) {
      body.push({ pieces: [['bold', t('raw.line', { n: line })]] });
      let json = '';
      try { json = JSON.stringify(record); } catch { json = String(record); }
      if (json.length > RAW_CHARS) json = `${json.slice(0, RAW_CHARS)}…`;
      for (const w of wrap(json, Math.max(8, cols - 5), { even: true })) body.push({ pieces: [['dim', '  '], ['', w]] });
    }
    return body;
  }

  /**
   * What was decided, a row each; and, where a row says how its call ended or what followed a directive, the note at the
   * foot of the window (FOOT) and the sentences under it (`under`, each its rows): what those words leave out, which the
   * page says in their title (web/js/flow.js ledgerTip).
   * What such a row came to, with its reason and what followed, stands under it, on lines of its own: after a long
   * command it would be the first to be cut.
   */
  function decisionsBody(cols) {
    const v = d.value ?? {};
    // The page's ledger from the same inputs (liteOf, D46): what left the machine comes from the commands, the subagents'
    // sending commands and the PR links.
    const all = decisionsOf({ intents: v.intents ?? [], story: v.story ?? null, directives: v.directives ?? [], directivesAfter: v.directivesAfter ?? [], approvalsDecided: v.approvalsDecided ?? [], northStar: v.northStarFull ?? null,
      commands: v.commands ?? [], prs: v.prs ?? [], sentByAgents: v.sentByAgents ?? [], stop: v.stop ?? null });
    const body = [{ pieces: [['bold', t('ov.fl.decisions', { n: all.length })]] }];
    let came = false;                                  // whether some row says how its call ended,
    let launched = false;                              // …some row only that its call started work in the background,
    let after = false;                                 // …some row what followed a directive,
    let unseen = false;                                // …and some such row in words that rest on what was not seen
    for (const x of all) {
      // The page's words for the row (web/js/ledger.js ledgerWords), its reason said without a terminal in a headless session (K5).
      const said = ledgerWords(x, outcomeWords, v.headless === true);
      const followed = followedWords(x) !== '';
      // A reason with nothing before it brings its own dash.
      const beside = followed || !said ? '' : said.startsWith(' ') ? said : ` · ${said}`;
      // What it came to is whole or not there on a narrow row, and its reason, a piece of its own, is cut at its end. Cut,
      // "깨움(추정)" says that it woke, "전달 확인 실패" that the hand-over was seen, "관제탑이 결정하지 않음" that the tower decided.
      const own = beside && OUTCOME_WHOLE.has(x.kind) ? ` · ${outcomeWords(x, v.headless === true)}` : '';
      const out = own && beside.startsWith(own) ? [whole('dim', own), ['dim', beside.slice(own.length)]] : [['dim', beside]];
      // The turn with what says it is inferred, the same.
      const turn = whole('dim', Number.isFinite(x.ref) ? ` · T${x.ref}${x.refBy ? ` ${t('wd.inferred')}` : ''}` : '');
      const text = entryText(x);
      body.push({ pieces: [['dim', `${hhmm(x.ts)} `], ['bold', kindWord(x)], ['', text ? ` ${firstLine(text)}` : ''], ...out, turn] });
      if (!followed) continue;
      if (onlyLaunched(x)) launched = true;
      else if (x.kind === 'approval') came = true;
      else after = true;
      if (restsOnUnseen(x)) unseen = true;
      const style = ranAnyway(x) ? 'red' : 'dim';
      for (const line of wrap(said, Math.max(8, cols - 7), { even: true })) body.push({ pieces: [['', '      '], [style, line]] });
    }
    const foot = came && after ? FOOT.both : came ? FOOT.came : after ? FOOT.after : null;
    const under = [launched ? t('ov.fl.launched') : '', unseen ? t('flow.after.unseen.tip') : ''].filter(Boolean).map((said) => wrap(said, Math.max(8, cols - 1), { even: true }));
    return { body, note: foot ? [['dim', t(foot)]] : null, under };
  }

  function openRaw() {
    const { flat, rows } = rowsOf();
    const r = rows.find((x) => idOf(x) === view.selected);
    if (!r || !sid) return;
    const at = flat.findIndex((x) => x.n === (r.auto ? r.to : r.n));
    const next = flat[at + 1]?.line;
    const from = Number.isFinite(r.line) ? r.line : 0;
    const to = Math.max(from, Math.min(from + RAW_LINES - 1, Number.isFinite(next) ? next - 1 : from + RAW_LINES - 1));
    raw = { from, to, records: [], error: null, loaded: false };
    const mine = raw;
    mode = 'raw';
    ctx.track?.(Promise.resolve().then(() => ctx.port.raw(sid, { from, to })).then((res) => { mine.records = list(res); }, (err) => { mine.error = err; })
      .finally(() => { mine.loaded = true; ctx.redraw?.(); }));
  }

  return {
    title: () => t('key.overlay.flow'),
    render({ cols, rows }) {
      const label = ctx.label?.(sid) ?? String(sid ?? '').slice(0, 8);
      const head = [['bold', t('ov.fl.title', { label })]];
      if (!sid) return view.layout({ cols, rows, head, body: [{ pieces: [['dim', t('ck.noFocus')]] }], keys: t('ov.fl.keys') });
      if (d.error) return view.layout({ cols, rows, head, body: [{ pieces: [['red', t('ov.failed', { why: refusal(d.error) })]] }], keys: t('ov.fl.keys') });
      if (!d.loaded) return view.layout({ cols, rows, head, body: [{ pieces: [['dim', t('ov.loading')]] }], keys: t('ov.fl.keys') });
      const { flat, rows: folded } = rowsOf();
      // The north star and the latest intentions stay under the title, whatever the body below shows.
      const lead = leadOf(d.value, flat).map((p) => fitRow(p, cols));
      const room = Math.max(1, rows - lead.length);
      let out;
      if (mode === 'raw') out = scroll.layout({ cols, rows: room, head: [['bold', t('raw.h')], ['dim', ` · ${t('raw.line', { n: `${raw.from}–${raw.to}` })}`]], body: rawBody(cols), keys: t('ov.fl.keys.raw') });
      else if (mode === 'decisions') {
        const { body, note, under } = decisionsBody(cols);
        // Each whole or not at all, in what the title, the first rows of the list, the note and the keys leave.
        const left = room - (note ? 3 : 2) - Math.min(body.length, LIST_KEPT);
        const foot = [];
        for (const said of under) if (foot.length + said.length <= left) foot.push(...said);
        out = scroll.layout({ cols, rows: room - foot.length, head, body, note, keys: t('ov.fl.keys.decisions') });
        out.splice(-1, 0, ...foot.map((line) => [['dim', line]]));
      }
      else out = view.layout({ cols, rows: room, head, body: turnsBody(flat, folded), keys: t('ov.fl.keys') });
      return [out[0], ...lead, ...out.slice(1)].slice(0, Math.max(1, rows));
    },
    key(k) {
      const ch = letter(k);
      if (mode === 'raw') { if (ch === 'r') { mode = 'turns'; return true; } return scroll.key(k); }
      if (mode === 'decisions') { if (ch === 'd') { mode = 'turns'; return true; } return scroll.key(k); }
      if (k?.name === 'return') {
        const id = view.selected;
        if (id) { if (kept.open.has(id)) kept.open.delete(id); else kept.open.add(id); }
        return true;
      }
      if (ch === 'r') { openRaw(); return true; }
      if (ch === 'd') { mode = 'decisions'; return true; }
      return view.key(k);
    },
    refresh() { if (sid) d.load(); },
  };
}
