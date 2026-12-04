// The cockpit's inspection windows (SPEC §6.1): each opens on the alternate screen, and what the stream says meanwhile is
// held and printed when it closes (src/cli/tty/screen.js). An overlay is
//   create(ctx) → { title(), render({ cols, rows }) → rows, key(k) → boolean, refresh?() }
// with ctx = { port, focus, now, t, close, shown, edit(prefill, kind), confirm(id, text), setFocus, sessions, copy, redraw, track,
// can, assist, kept, watchAssist, lastAssist, assistLost, label, policyFile }:
//   focus() — the focused session's id · close() — closes this window · shown() — whether this window is still the one on
//   screen · edit(prefill, kind) — opens the footer's editor for `kind` (a directive, a memo…) with `prefill`, and resolves
//   what was sent or null · confirm(id, text) — opens a confirm line naming `text`; resolves true once its code was typed,
//   false when another key cancelled it — and false at once, asking nothing, when the window is no longer on screen or
//   another act's confirm line waits (the window's own earlier one it replaces) · setFocus(id) — focuses
//   a session · sessions() — the rows the cockpit has of the sessions it may show · copy(text) — to the clipboard (OSC 52);
//   false when the terminal cannot take it · redraw() — draws the window again (after a load) · track(promise) — work the
//   cockpit's settle() waits for · can() — what this cockpit may do ({ act, why, brief, tickets }) · assist() — the
//   assisting session as the tower's health says it ({ enabled, reachable }) · kept(key) — an object kept for the window
//   while the cockpit runs (what a flow window has open, per session) · watchAssist(sid, runId, { timeoutSec }) — the
//   stream tells this run's end (the feed's assist beat), until it must have ended (its time limit, and the grace and margin
//   after it) · lastAssist(sid) — the run this cockpit last started or heard of for the session ({ runId, at }) ·
//   assistLost(runId) — the run was given up: not listed by the time it must have ended · label(sid) — the session as the
//   fleet names it · policyFile() — where the policy is written.
// A window that reads through the port loads on open and again on refresh() (after each look), redraws when a load ends,
// and hands the load to track(); the wait for a human's confirm code is never handed to track(), only what follows the
// code. key(k) answers whether the window took the key; Esc and q close any window before it sees
// them. The approval window (`v`) is the arming machine's (src/cli/tty/approve.js) and is wired in app.js, as is `b`, which
// opens the brief window (overlay.brief) instead of a confirm line; the others are listed here by the command that opens
// them.
import { createHelp } from './help.js';
import { createSessions } from './sessions.js';
import { createJobs } from './agents.js';
import { createFlow } from './flow.js';
import { createQueue } from './queue.js';
import { createFiles } from './files.js';
import { createBrief } from './brief.js';

/** command id → the factory of its window. */
export const OVERLAYS = Object.freeze({
  'overlay.help': createHelp,
  'overlay.sessions': createSessions,
  'overlay.jobs': createJobs,
  'overlay.flow': createFlow,
  'overlay.queue': createQueue,
  'overlay.files': createFiles,
  'overlay.brief': createBrief,
});

/** The factory for a command's window, or null when the cockpit has none. */
export function overlayFor(id) {
  return Object.hasOwn(OVERLAYS, id) ? OVERLAYS[id] : null;
}
