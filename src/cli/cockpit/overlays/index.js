// The cockpit's inspection windows (SPEC §6.1): each opens on the alternate screen, and what the stream says meanwhile is
// held and printed when it closes (src/cli/tty/screen.js). An overlay is
//   create(ctx) → { title(), render({ cols, rows }) → rows, key(k) → boolean, refresh?() }
// with ctx = { port, focus, now, t, close, edit(prefill, kind), confirm(id, text), setFocus, sessions }:
//   focus() — the focused session's id · close() — closes this window · edit(prefill, kind) — opens the footer's editor for
//   `kind` (a directive, a memo…) with `prefill`, and resolves what was sent or null · confirm(id, text) — opens a confirm
//   line naming `text`; resolves true once its code was typed · setFocus(id) — focuses a session · sessions() — the rows the
//   cockpit has of the sessions it may show.
// key(k) answers whether the window took the key; Esc and q close any window before it sees them. The approval window
// (`v`) is the arming machine's (src/cli/tty/approve.js) and is wired in app.js; the others are listed here by the command
// that opens them. A command with no window yet says so instead of opening one.
import { createHelp } from './help.js';
import { createSessions } from './sessions.js';

/** command id → the factory of its window. */
export const OVERLAYS = Object.freeze({
  'overlay.help': createHelp,
  'overlay.sessions': createSessions,
});

/** The factory for a command's window, or null when the cockpit has none yet. */
export function overlayFor(id) {
  return Object.hasOwn(OVERLAYS, id) ? OVERLAYS[id] : null;
}
