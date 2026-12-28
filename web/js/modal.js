// A modal sheet's hold on the keyboard: while it is open the focus stays inside it (Tab and Shift+Tab go round
// its controls), Escape closes it — in the capture phase, so it is not also the page's "back to the board" — and on
// close the focus goes back to the control that opened it, if that is still on the page, and the confirmations of the page
// it lay over wait their moment again (approvals.js holdConfirms). The key sheet, the info sheet, the connections sheet,
// the account sheet and the raw-record drawer all hold the keyboard this one way.
import { useLayoutEffect, useRef } from './lib.js';
import { holdConfirms } from './approvals.js';

// A dialog may open and close while a pointer or Space is still down.
// Restoring the old focus must not restore an interrupted press.
const observers = new Set();
export function onModalChange(interrupt) {
  observers.add(interrupt);
  return () => observers.delete(interrupt);
}
const changed = () => { for (const interrupt of observers) interrupt(); };

const FOCUSABLE = 'button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])';

/**
 * @param {{current:HTMLElement|null}} panel the dialog element (role="dialog" aria-modal="true")
 * @param {() => void} onClose
 * @param {{first?:{current:HTMLElement|null}}} [o] first: what takes the focus as it opens (else the panel itself)
 */
export function useModal(panel, onClose, { first = null } = {}) {
  const close = useRef(onClose);
  close.current = onClose;
  // A layout effect: the focus and the key handler are in place with the render itself, before another key can arrive.
  useLayoutEffect(() => {
    changed();
    const opener = document.activeElement;
    (first?.current ?? panel.current)?.focus();
    const key = (e) => {
      const box = panel.current;
      if (!box) return;
      if (e.key === 'Escape') {
        e.stopPropagation(); e.preventDefault(); close.current();
      } else if (e.key === 'Tab') {
        const stops = [...box.querySelectorAll(FOCUSABLE)].filter((el) => !el.disabled && el.getClientRects().length > 0);
        const at = document.activeElement;
        if (!stops.length) { e.preventDefault(); box.focus(); return; }
        const head = stops[0];
        const tail = stops.at(-1);
        if (!box.contains(at) || at === box) { e.preventDefault(); (e.shiftKey ? tail : head).focus(); } else if (e.shiftKey && at === head) { e.preventDefault(); tail.focus(); } else if (!e.shiftKey && at === tail) { e.preventDefault(); head.focus(); }
      }
    };
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      changed();
      holdConfirms();
      if (opener && opener !== document.body && opener.isConnected && typeof opener.focus === 'function') opener.focus();
    };
  }, []);
}
