// `s`: the sessions the cockpit may follow, one row each with the metadata a person picks by — badge, state, label,
// branch, context, model, permission mode, whether hooks are installed, what is queued. ↑ ↓ move, letters narrow the list
// by label, Backspace widens it again, Enter or a badge digit focuses the session and closes the window. The letters are
// text, not commands (q too, once a search is typed; Esc closes then): the keymap hands them over at typing speed, a
// Hangul syllable among them (keymap.js SEARCH), and keeps a paste or a burst out as it does in every window — but for
// what an IME hands over: a burst of Hangul syllables, and the Enter that committed the last of them, which picks
// (keymap.js IME_COMMIT_MS).
import { t, tOr } from '../../../../web/js/i18n.js';
import { STATE_STYLE, STATE_GLYPH, stateLabel, contextStyle, ago, branchWords } from '../../../../web/js/words.js';
import { cells, fit, steady } from '../../term.js';
import { fitHints, WINDOW_HINTS } from '../hints.js';

const LABEL_CELLS = 24;

export function createSessions(ctx) {
  let filter = '';
  let at = 0;
  let offset = 0;
  const list = () => {
    const all = ctx.sessions();
    const f = filter.toLowerCase();
    return f ? all.filter((e) => String(e.label ?? '').toLowerCase().includes(f) || String(e.id).startsWith(f)) : all;
  };
  const pick = (entry) => { if (!entry) return; ctx.setFocus(entry.id); ctx.close(); };
  return {
    title: () => t('key.overlay.sessions'),
    /** A search is typed: the keymap then hands q over as a letter of it (keymap.js SEARCH). */
    searching: () => filter !== '',
    render({ cols, rows }) {
      const items = list();
      at = Math.max(0, Math.min(at, items.length - 1));
      const body = Math.max(1, rows - 4);
      if (at < offset) offset = at;
      if (at >= offset + body) offset = at - body + 1;
      const head = [['bold', t('ck.ss.title', { n: items.length })], ['dim', filter ? `  ${t('ck.ss.filter', { text: filter })}` : '']];
      const out = [head, ''];
      const now = ctx.now();
      for (let i = offset; i < Math.min(items.length, offset + body); i += 1) {
        const e = items[i];
        const r = e.row ?? {};
        const label = fit(steady(String(e.label ?? '')), LABEL_CELLS);
        const facts = [
          // the state as stateLabel() words it: an inferred one says so
          ['dim', stateLabel(e.state, e.basis).map((p) => p[1]).join('').replace(/^\S+ /, '')],
          ['dim', branchWords(r.branch) ?? ''],
          // the context in its level's colour, as on every surface that shows it
          [contextStyle(e.context?.pct), Number.isFinite(e.context?.pct) ? t('ck.ss.ctx', { n: e.context.pct }) : ''],
          ['dim', r.model ? String(r.model) : ''],
          ['dim', e.mode ? tOr(`mode.${e.mode}`, e.mode) : ''],
          ['dim', r.hooked ? t('ck.ss.hooked') : t('ck.ss.unhooked')],
          ['dim', e.queued ? `⏎${e.queued}` : ''],
          ['dim', Number.isFinite(r.lastTs) ? ago(now - r.lastTs) : ''],
        ].filter((p) => p[1]).flatMap((p, n) => (n ? [['dim', ' · '], p] : [p]));
        out.push([
          [i === at ? 'bold' : 'dim', i === at ? '▶ ' : '  '],
          [STATE_STYLE[e.state] ?? '', `${STATE_GLYPH[e.state] ?? '·'}${e.badge ?? ' '} `],
          [i === at ? 'bold' : '', label], ' '.repeat(Math.max(1, LABEL_CELLS + 1 - cells(label))),
          ...facts,
        ]);
      }
      if (!items.length) out.push([['dim', t('ck.ss.none')]]);
      while (out.length < rows - 1) out.push('');
      out.push([['dim', fitHints(t('ck.ss.keys'), Math.max(1, Math.floor(Number(cols) || 80) - 1), WINDOW_HINTS)]]);
      return out.slice(0, rows);
    },
    key(k) {
      const items = list();
      if (k.name === 'down' || (k.ctrl && k.name === 'n')) { at = Math.min(items.length - 1, at + 1); return true; }
      if (k.name === 'up' || (k.ctrl && k.name === 'p')) { at = Math.max(0, at - 1); return true; }
      if (k.name === 'pagedown') { at = Math.min(items.length - 1, at + 10); return true; }
      if (k.name === 'pageup') { at = Math.max(0, at - 10); return true; }
      if (k.name === 'return') { pick(items[at]); return true; }
      if (k.name === 'backspace') { filter = filter.slice(0, -1); at = 0; return true; }
      if (k.text && /^[1-9]$/.test(k.text) && !filter) { pick(items.find((e) => e.badge === Number(k.text))); return true; }
      if (k.text && !k.ctrl && !k.meta && !k.paste && k.text.length <= 2 && k.name !== 'space') { filter += k.text; at = 0; return true; }
      return false;
    },
  };
}
