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
 * A note row of whole notes: `notes` are `[style, text]` in the order they matter, and a text's parts after its " — " or
 * " · " are notes of their own that follow it. What fits in `max` cells is kept whole and in order; a note that does not
 * fit is left out whole, and the next one is tried (a message's later parts only after its first). Nothing is cut
 * mid-word, unless not even the first note fits: then it is the row's to cut.
 * @param {Array<[string, string]>} notes @param {number} max
 */
export function fitNotes(notes, max) {
  const out = [];
  let used = 0;
  const w = (s) => cells(steady(s));
  for (const [style, text] of notes ?? []) {
    const parts = String(text ?? '').split(/( — | · )/);
    for (let i = 0; i < parts.length; i += 2) {
      const joint = i ? parts[i - 1] : out.length ? ' · ' : '';
      const piece = `${joint}${parts[i]}`;
      if (used + w(piece) <= max) { out.push([style, piece]); used += w(piece); } else if (i === 0) break;
    }
  }
  return out.length ? out : [[notes?.[0]?.[0] ?? '', String(notes?.[0]?.[1] ?? '')]];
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
