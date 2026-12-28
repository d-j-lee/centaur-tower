// The view (D97): one popover in the page's head, in the place of 0.4.0's ◑ button, for what the viewer changes about how
// the page looks — its brightness (follow the system, light, dark) and its faces (D95: on unless turned off) — and whether
// this browser is on the tower's computer, which alone lets links that open a terminal stand (D89: off by default; a
// link opens on the computer it is clicked on, and loopback does not prove that is the tower's). All three are this
// browser's, kept in its storage; none is a policy key. The language keeps its own button. Not modal: Esc, a click outside
// and the button again close it, the focus back on the button. While it is open it holds the keyboard wherever the focus
// is (a click on its words takes none): Esc closes the popover only, never the open deck behind it, and the page's single
// keys stand down (main.js keysAreTaken). A snapshot draws no face, and has no face switch either.
import { html, useLayoutEffect, useRef, useState } from './lib.js';
import { t } from './i18n.js';
import { holdConfirms } from './approvals.js';

/** This browser's key for the face switch (D95): '0' off; anything else, nothing stored or no storage, on. */
export const FACES_KEY = 'centaur.faces';
/** This browser's key for the brightness: 'light' or 'dark'; nothing stored follows the system (boot.js applies it before paint). */
export const THEME_KEY = 'centaur.theme';
/** The brightness choices, in the popover's order. */
export const THEME_CHOICES = ['system', 'light', 'dark'];
/** Each choice's words: an explicit map, no key built at run time. */
const THEME_WORDS = { system: 'view.theme.system', light: 'view.theme.light', dark: 'view.theme.dark' };
/** This browser's key for "this browser is on the tower's computer" (D89, D97): '1' on; anything else, or nothing, off. */
export const SAME_COMPUTER_KEY = 'centaur.sameComputer';

/** Whether the viewer said this browser is on the tower's computer, from what this browser keeps: off unless said. */
export function sameComputerFrom(stored) {
  return stored === '1';
}

/** Whether faces are on, from what this browser keeps (D95). */
export function facesOnFrom(stored) {
  return stored !== '0';
}

/** The brightness chosen, from what this browser keeps. */
export function themeChoiceFrom(stored) {
  return stored === 'light' || stored === 'dark' ? stored : 'system';
}

// An offline HTML viewer can deny access to the property itself.
function preferences() {
  try { return globalThis.localStorage; } catch { return null; }
}

/** Takes a key out of this browser's storage (lib.js store() cannot); storage that refuses says nothing. */
export function forget(key, storage = preferences()) {
  try { storage?.removeItem(key); } catch { /* storage unavailable */ }
}

/** What this browser keeps under `key`, or null where storage refuses. */
const kept = (key, storage = preferences()) => { try { return storage?.getItem(key) ?? null; } catch { return null; } };

/**
 * Keeps the "same computer" switch: on writes '1', off forgets the key (nothing stored reads as off). Storage that
 * refuses keeps nothing, and the choice still holds for this page. @returns {boolean} the choice
 */
export function keepSameComputer(on, storage = preferences()) {
  if (on === true) { try { storage?.setItem(SAME_COMPUTER_KEY, '1'); } catch { /* storage unavailable: for this page only */ } return true; }
  forget(SAME_COMPUTER_KEY, storage);
  return false;
}

/** The switch's state as this browser keeps it. */
export const sameComputerKept = (storage = preferences()) => sameComputerFrom(kept(SAME_COMPUTER_KEY, storage));

/**
 * Applies a brightness: light or dark set the page's data-theme and keep the choice; following the system takes data-theme
 * away and forgets the choice, so that the stylesheet follows prefers-color-scheme now and boot.js applies none on the
 * next load. The page changes even where storage refuses. @returns {string} the choice applied
 */
export function applyTheme(choice, root = globalThis.document?.documentElement, storage = preferences()) {
  const c = themeChoiceFrom(choice);
  if (c === 'system') {
    if (root) delete root.dataset.theme;
    forget(THEME_KEY, storage);
  } else {
    if (root) root.dataset.theme = c;
    try { storage?.setItem(THEME_KEY, c); } catch { /* storage unavailable: the page changes for now */ }
  }
  return c;
}

/**
 * The head's view button and its popover.
 * The button is the ◑ alone, as 0.4.0's was: its word ("보기") is read out, never drawn — drawn on the widest windows it cost
 * the account's band whole groups (test/e2e/view.test.js), and the head adds no item (D80).
 * @param {{faces:boolean, onFaces:(on:boolean)=>void, snapshot?:boolean, local?:boolean|null, onLocal?:(on:boolean)=>void}} props
 *   faces: the switch's state · snapshot: no face switch, and no terminal switch · local: the "same computer" switch's
 *   state, null where the tower says nothing of launching or its policy turned launching off (no row: D80)
 */
export function ViewMenu({ faces, onFaces, onPad = null, snapshot = false, local = null, onLocal = () => {} }) {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState(() => themeChoiceFrom(kept(THEME_KEY)));
  const box = useRef(null);
  const btn = useRef(null);
  const close = () => { setOpen(false); btn.current?.focus(); };
  // A click outside closes it; the focus goes back to the button if it was in the popover (a click on something that
  // takes the focus then takes it from there), and the page stays where it is scrolled to: what the click is on must not
  // move from under it. Listened for as soon as the popover is drawn, before the browser paints it: a click right after
  // opening finds the listener there. As the popover goes, the confirmations of the page it lay over wait their moment
  // again — but not one in sight that the click outside is on (approvals.js holdConfirms).
  useLayoutEffect(() => {
    if (!open) return undefined;
    let pressed = null;
    const away = (e) => {
      if (!box.current || box.current.contains(e.target)) return;
      pressed = e.target;
      const inside = box.current.contains(document.activeElement);
      setOpen(false);
      if (inside) btn.current?.focus({ preventScroll: true });
    };
    // Esc is the popover's while it is open, wherever the focus is — in it, on its button, or fallen to the page's body
    // after a click on its words: heard on the window in the capture phase, before the page's own Esc (put the rail away,
    // back to the briefing), which never hears it (modal.js holds a sheet's Esc the same way).
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); setOpen(false); btn.current?.focus(); } };
    document.addEventListener('mousedown', away, true);
    window.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('mousedown', away, true);
      window.removeEventListener('keydown', esc, true);
      holdConfirms(pressed);
    };
  }, [open]);
  const toggle = () => { if (open) close(); else { setTheme(themeChoiceFrom(kept(THEME_KEY))); setOpen(true); } };
  const pick = (c) => setTheme(applyTheme(c));
  // A snapshot draws no face: its view is the brightness only, and says so.
  const name = t(snapshot ? 'view.h.snap' : 'view.h');
  return html`<div class="view" ref=${box}>
    <button ref=${btn} class="ghost view-btn" aria-haspopup="dialog" aria-expanded=${open ? 'true' : 'false'} title=${name} aria-label=${name} onClick=${toggle}><svg viewBox="0 0 16 16" width="14" height="14" style="vertical-align:-2px" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.6" /><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor" /></svg><span class="sr">${t('view.btn')}</span></button>
    ${open && html`<div class="view-menu" role="dialog" aria-label=${name}>
      ${onPad && html`<div class="view-row"><button class="btn pad-entry" onClick=${() => { close(); onPad(); }}>${t('pad.title')}</button></div>`}
      <fieldset class="view-row">
        <legend>${t('view.theme')}</legend>
        ${THEME_CHOICES.map((c) => html`<label key=${c} class="view-choice"><input type="radio" name="centaur-view-theme" value=${c} checked=${theme === c} onChange=${() => pick(c)} /> ${t(THEME_WORDS[c])}</label>`)}
      </fieldset>
      ${!snapshot && html`<div class="view-row">
        <label class="view-choice"><input type="checkbox" class="view-faces" checked=${faces} onChange=${(e) => onFaces(e.target.checked)} /> ${t('view.faces')}</label>
        <p class="muted">${t('view.faces.p')}</p>
      </div>`}
      ${!snapshot && typeof local === 'boolean' && html`<div class="view-row">
        <label class="view-choice"><input type="checkbox" class="view-local" checked=${local} onChange=${(e) => onLocal(e.target.checked)} /> ${t('view.local')}</label>
        <p class="muted">${t('view.local.p')}</p>
      </div>`}
    </div>`}
  </div>`;
}
