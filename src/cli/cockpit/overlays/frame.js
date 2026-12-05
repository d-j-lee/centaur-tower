// What the inspection windows share: a window is a title row, a body that scrolls (some of its rows selectable, the
// selected one marked ▶), an optional note row (what the last key did) and a row of keys with the position (the keys by
// whole items, hints.js: what does not fit gives way from the right, Esc and q stay). Every row is
// cut one cell short of the window in the steady alphabet (footer.js clip(), term.js steady()), so a row is measured as it
// is drawn and nothing from a transcript reaches the terminal as a control character. The selection follows an item's
// id, so a reload under the window keeps it on the same item. Refusals are worded here: by the code the tower gave,
// with the numbers it gave (err.extra), never as the code itself.
import { t, tOr } from '../../../../web/js/i18n.js';
import { clip } from '../footer.js';
import { cells, steady } from '../../term.js';
import { fitHints, WINDOW_HINTS } from '../hints.js';
import { refusalOf } from '../commands.js';

/** A row as drawn: pieces in the steady alphabet, at most cols − 1 cells. */
export function fitRow(pieces, cols) {
  return clip(Array.isArray(pieces) ? pieces : [['', String(pieces ?? '')]], Math.max(1, Math.floor(Number(cols) || 80) - 1));
}

/**
 * A note row. `notes` stand in the order they are drawn, each `{ style, text, joint, rank, cut, needs }`: `joint` joins
 * it to the note drawn before it (" — ", " · "; the first one drawn has none) and `rank` says how much it matters (1
 * most). Where they do not all fit in `max` cells the lowest rank gives way first: each note, by its rank, gets only the
 * room the notes ranked above it leave — whole; or, when its `cut` is 'words', its first words (at least one) and "…"
 * cut at a word boundary; or not at all. A note that `needs` another (its index) is drawn only with it. The first note
 * of rank 1 is always drawn: where not even it fits, it is the row's to cut, last (fitRow).
 * @param {Array<{style?:string, text:string, joint?:string, rank?:number, cut?:'whole'|'words', needs?:number}>} notes
 * @param {number} max @returns {Array<[string, string]>}
 */
export function fitNotes(notes, max) {
  const all = (notes ?? []).map((n, i) => ({ style: '', joint: '', rank: 1, cut: 'whole', ...n, text: String(n?.text ?? ''), i }));
  const w = (s) => cells(steady(s));
  const shown = new Map();                        // index → what is drawn of it
  const row = (m) => {
    const out = [];
    for (const n of all) if (m.has(n.i)) out.push([n.style, `${out.length ? n.joint : ''}${m.get(n.i)}`]);
    return out;
  };
  const fits = (n, text) => row(new Map([...shown, [n.i, text]])).reduce((sum, [, s]) => sum + w(s), 0) <= max;
  for (const n of [...all].sort((a, b) => a.rank - b.rank || a.i - b.i)) {
    if (n.needs !== undefined && !shown.has(n.needs)) continue;
    if (!shown.size || fits(n, n.text)) { shown.set(n.i, n.text); continue; }
    if (n.cut !== 'words') continue;
    const words = n.text.split(' ');
    for (let k = words.length - 1; k >= 1; k -= 1) {
      const cut = `${words.slice(0, k).join(' ').replace(/[,;:]+$/, '')}…`;
      if (fits(n, cut)) { shown.set(n.i, cut); break; }
    }
  }
  return row(shown);
}

/** A message as notes: its parts after " — " or " · " are notes of their own, each whole and ranked after the one before. */
export function messageNotes(style, text, rank = 1) {
  const parts = String(text ?? '').split(/( — | · )/);
  const out = [];
  for (let i = 0; i < parts.length; i += 2) out.push({ style, text: parts[i], joint: i ? parts[i - 1] : '', rank: rank + i / 2 });
  return out;
}

/** The letter a key types, when it types one (not with Ctrl or Alt, not a paste). */
export const letter = (k) => (k && !k.ctrl && !k.meta && !k.paste && typeof k.text === 'string' && [...k.text].length === 1 ? k.text : null);

/** Why an act or a read was refused, in the cockpit's words, with the numbers the tower gave (assist_rate's {limit}). */
export function refusal(err) {
  if (err?.why) return refusalOf(err);
  if (err?.code) return tOr(`err.code.${err.code}`, String(err.message ?? err.code), { ...(err.extra ?? {}) });
  return String(err?.message ?? err ?? '');
}

/**
 * A port read the window waits on: loaded once on open, again on refresh(); one at a time. A load that ends redraws the
 * cockpit; the cockpit's settle() waits for it (ctx.track).
 * @param {object} ctx the window's ctx @param {() => Promise<any>} read
 */
export function loader(ctx, read) {
  const s = { value: undefined, error: null, loaded: false, busy: null };
  s.load = () => {
    if (s.busy) return s.busy;
    const run = Promise.resolve().then(read).then((v) => { s.value = v; s.error = null; }, (err) => { s.error = err; })
      .finally(() => { s.loaded = true; s.busy = null; ctx.redraw?.(); });
    s.busy = run;
    ctx.track?.(run);
    return run;
  };
  return s;
}

/**
 * A scrolling body. Rows are `{ pieces, id? }`; a row with an id can be selected. Without any, the keys scroll the view.
 * key() answers whether it moved; layout() draws the window.
 */
export function createList({ selectable = true } = {}) {
  let sel = null;        // the selected row's id
  let index = 0;         // its place among the selectable rows, kept when its id goes away
  let top = 0;
  let last = { ids: [], room: 1, length: 0 };
  const move = (delta) => {
    const { ids, room, length } = last;
    if (selectable && ids.length) {
      index = Math.max(0, Math.min(ids.length - 1, index + delta));
      sel = ids[index];
    } else top = Math.max(0, Math.min(Math.max(0, length - room), top + delta));
    return true;
  };
  return {
    get selected() { return sel; },
    select(id) { sel = id; },
    key(k) {
      const page = Math.max(1, last.room - 1);
      switch (k?.name) {
        case 'down': return move(1);
        case 'up': return move(-1);
        case 'pagedown': return move(selectable && last.ids.length ? Math.max(1, Math.round(page / 2)) : page);
        case 'pageup': return move(selectable && last.ids.length ? -Math.max(1, Math.round(page / 2)) : -page);
        case 'home': return move(-Infinity);
        case 'end': return move(Infinity);
        default:
          if (k?.ctrl && k.name === 'n') return move(1);
          if (k?.ctrl && k.name === 'p') return move(-1);
          return false;
      }
    },
    /**
     * The window's rows: the head, the body around the selection, the note, the keys with the position.
     * @param {{cols:number, rows:number, head:Array, body:Array<{pieces:Array, id?:string}>, keys:string, note?:Array|null}} o
     */
    layout({ cols, rows, head, body, keys, note = null }) {
      const n = Math.max(1, Math.floor(rows));
      const room = Math.max(1, n - 2 - (note ? 1 : 0));
      const ids = selectable ? body.filter((r) => r.id !== undefined && r.id !== null).map((r) => r.id) : [];
      let cur = -1;
      if (ids.length) {
        if (!ids.includes(sel)) { index = Math.max(0, Math.min(ids.length - 1, index)); sel = ids[index]; } else index = ids.indexOf(sel);
        cur = body.findIndex((r) => r.id === sel);
        if (cur < top) top = cur;
        if (cur >= top + room) top = cur - room + 1;
      }
      top = Math.max(0, Math.min(top, Math.max(0, body.length - room)));
      last = { ids, room, length: body.length };
      const out = [fitRow(head, cols)];
      for (let i = top; i < Math.min(body.length, top + room); i += 1) {
        const r = body[i];
        const gutter = selectable ? [[i === cur ? 'bold' : '', i === cur ? '▶ ' : '  ']] : [];
        out.push(fitRow([...gutter, ...(r.pieces ?? [])], cols));
      }
      while (out.length < n - 1 - (note ? 1 : 0)) out.push([]);
      if (note) out.push(fitRow(note, cols));
      const pos = body.length > room ? `${t('ov.pos', { from: top + 1, to: Math.min(body.length, top + room), n: body.length })} · ` : '';
      const max = Math.max(1, Math.floor(Number(cols) || 80) - 1);
      out.push(fitRow([['dim', pos], ['dim', fitHints(keys, max - cells(steady(pos)), WINDOW_HINTS)]], cols));
      return out.slice(0, n);
    },
  };
}
