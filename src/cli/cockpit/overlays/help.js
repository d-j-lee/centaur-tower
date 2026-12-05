// `?`: every key of the cockpit, generated from the keymap (src/core/keymap.js bindings()), so the help cannot say what
// the keys do not do. Grouped by where the keys work, each with its class and the rule its class follows.
import { bindings } from '../../../core/keymap.js';
import { t, tOr } from '../../../../web/js/i18n.js';
import { cells, fit } from '../../term.js';

const MODES = ['normal', 'edit', 'approval'];
const KEYS_CELLS = 18;

/** The help's lines, before scrolling. */
function lines() {
  const out = [[['bold', t('ck.help.title')]], ''];
  for (const mode of MODES) {
    out.push([['bold cyan', t(`key.mode.${mode}`)]]);
    for (const row of bindings(mode)) {
      const keys = row.keys.join(' ');
      const shown = fit(keys, KEYS_CELLS);
      out.push(['  ', ['bold', shown], ' '.repeat(Math.max(1, KEYS_CELLS + 1 - cells(shown))), tOr(`key.${row.id}`, row.id), ['dim', `  · ${tOr(`ck.help.cls.${row.cls}`, row.cls)}`]]);
    }
    if (mode === 'normal') out.push(['  ', ['bold', fit('A', KEYS_CELLS)], ' '.repeat(KEYS_CELLS), t('ck.help.reattach')]);
    out.push('');
  }
  out.push([['bold', t('ck.help.classes')]]);
  for (const cls of ['view', 'open', 'outward', 'decide']) out.push(['  ', ['dim', t(`key.class.${cls}`)]]);
  out.push('', ['  ', ['yellow', t('key.never')]], ['  ', ['dim', t('lock.line')]]);
  return out;
}

export function createHelp() {
  const all = lines();
  let offset = 0;
  let page = 10;
  return {
    title: () => t('key.overlay.help'),
    render({ cols, rows }) {
      page = Math.max(1, rows - 2);
      offset = Math.max(0, Math.min(offset, all.length - page));
      const shown = all.slice(offset, offset + page);
      const foot = [['dim', t('ck.help.foot', { from: offset + 1, to: offset + shown.length, n: all.length })]];
      void cols;
      return [...shown, ...Array(Math.max(0, page - shown.length)).fill(''), '', foot];
    },
    key(k) {
      const name = k.text && !k.ctrl ? k.text : k.name;
      if (name === 'j' || name === 'down') offset += 1;
      else if (name === 'k' || name === 'up') offset = Math.max(0, offset - 1);
      else if (name === 'pagedown' || name === 'space' || name === ' ') offset += page;
      else if (name === 'pageup') offset = Math.max(0, offset - page);
      else if (name === 'home') offset = 0;
      else if (name === 'end') offset = all.length;
      else return false;
      return true;
    },
  };
}
