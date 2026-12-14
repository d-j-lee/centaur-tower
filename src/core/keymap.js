// The cockpit's keys (D33, D34): which key does what in which mode, and the machine that decides whether a
// key that arrived may do it. A terminal that sits beside other panes gets text meant for one of them — prose, a paste,
// Claude Code's habits (`1`, Enter, Ctrl+S) — so no single key acts on anything outside the cockpit:
//   - a letter or digit is taken only after a pause in typing (1.0 s for a view, 1.5 s for anything that writes), except
//     in an editor and in the sessions list's search, where letters are text — and there the Enter an IME sends with the
//     syllable it commits is the human's Enter, not a burst;
//   - a key that writes, opens the browser, spends or quits opens a confirm line; after 2.5 s with no key (a key before
//     that cancels it) the line shows a random code of three digits 2–9, and only that code as the very next keys, within
//     10 s, acts; Enter never sends, it is a newline in an editor;
//   - two keys that are no command within 2 s lock every key but Esc;
//   - Enter, Space, y and 1 never decide or confirm anywhere.
// A decision on an approval is the arming machine's (arming.js); here a and d are only named.
//
// Pure: each key carries its time (`at`), the random code comes from `rand`, and the state is never changed in place.
// What a key does is a command id (COMMANDS); the cockpit words it with `key.<id>` and does it.

/** What each command is: view — looks; open — starts a draft, sends nothing; outward — acts outside the cockpit, after the confirm code; decide — arms a decision. */
export const COMMANDS = Object.freeze({
  'focus.next': 'view', 'focus.prev': 'view', 'focus.badge': 'view', 'focus.urgent': 'view', filter: 'view',
  'overlay.approval': 'view', 'overlay.flow': 'view', 'overlay.jobs': 'view', 'overlay.queue': 'view', 'overlay.files': 'view', 'overlay.sessions': 'view', 'overlay.help': 'view',
  'overlay.close': 'view', copy: 'view', repaint: 'view',
  'edit.directive': 'open', 'edit.next': 'open', 'edit.memo': 'open', 'edit.memoAll': 'open', 'edit.northStar': 'open',
  'edit.when': 'view', 'edit.close': 'view', 'edit.send': 'outward',
  seen: 'outward', page: 'outward', brief: 'outward', 'policy.ack': 'outward', ticket: 'outward', quit: 'outward', 'session.stop': 'outward', 'session.open': 'outward',
  'approve.allow': 'decide', 'approve.deny': 'decide', 'approve.denyNote': 'decide', 'approve.reason': 'open', 'approve.page': 'outward',
  'approve.next': 'view', 'approve.prev': 'view',
  'scroll.down': 'view', 'scroll.up': 'view', 'scroll.pageDown': 'view', 'scroll.pageUp': 'view', 'scroll.top': 'view', 'scroll.bottom': 'view',
});

import { codeFrom } from './arming.js';

const bind = (key, id, arg) => Object.freeze(arg === undefined ? { key, id } : { key, id, arg });

/**
 * Key → command, per mode. A key is named as keyOf() names it: the character it types (case kept: `M`, `P`, `?`), or
 * `tab`, `S-tab`, `escape`, `up`, `pagedown`…, or a chord `C-l`. `chords.review` is the editor's review chord, kept as
 * data because VS Code's terminal may keep Ctrl+S for itself (a trial on Windows decides).
 */
export const KEYMAP = Object.freeze({
  chords: Object.freeze({ review: Object.freeze({ name: 's', ctrl: true }) }),
  normal: Object.freeze([
    bind('tab', 'focus.next'), bind('S-tab', 'focus.prev'),
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => bind(String(n), 'focus.badge', n)), bind('0', 'focus.urgent'), bind('f', 'filter'),
    bind('v', 'overlay.approval'), bind('h', 'overlay.flow'), bind('g', 'overlay.jobs'), bind('p', 'overlay.queue'), bind('w', 'overlay.files'),
    bind('s', 'overlay.sessions'), bind('?', 'overlay.help'), bind('y', 'copy'), bind('C-l', 'repaint'),
    bind('i', 'edit.directive'), bind('n', 'edit.next'), bind('m', 'edit.memo'), bind('M', 'edit.memoAll'), bind('e', 'edit.northStar'),
    bind('c', 'seen'), bind('o', 'page'), bind('b', 'brief'), bind('P', 'policy.ack'), bind('T', 'ticket'), bind('q', 'quit'), bind('C-c', 'quit'),
    // X stops the focused session's turn at its next hook point (D85): an act outside the cockpit, so after the confirm
    // code. The same key as the page's (web/js/main.js KEYS, where x unfolds the markdown: C21) — one stop key on both
    // surfaces, and Shift besides, which prose typed into the wrong pane seldom holds.
    bind('X', 'session.stop'),
    // t reopens the focused closed session in a new terminal through Claude Code's deep link (D89): a link opened outside
    // the cockpit, so after the confirm code — and only where the page would draw that link (web/js/deeplink.js launchWhy).
    bind('t', 'session.open'),
  ]),
  edit: Object.freeze([bind('tab', 'edit.when'), bind('escape', 'edit.close')]),
  approval: Object.freeze([
    bind('a', 'approve.allow'), bind('d', 'approve.deny'), bind('n', 'approve.reason'), bind('o', 'approve.page'),
    bind(']', 'approve.next'), bind('[', 'approve.prev'),
    bind('j', 'scroll.down'), bind('down', 'scroll.down'), bind('k', 'scroll.up'), bind('up', 'scroll.up'),
    bind('pagedown', 'scroll.pageDown'), bind('pageup', 'scroll.pageUp'), bind('home', 'scroll.top'), bind('end', 'scroll.bottom'),
    bind('escape', 'overlay.close'), bind('q', 'overlay.close'),
  ]),
  overlay: Object.freeze([bind('escape', 'overlay.close'), bind('q', 'overlay.close')]),
});

/** A letter or digit acts only this long after the previous printable key or Enter: a view … */
export const QUIET_VIEW_MS = 1000;
/** … and anything that starts a draft or acts outside the cockpit. */
export const QUIET_ACT_MS = 1500;
/** A confirm line shows its code only this long after it opened; a key before that cancels it … */
export const CONFIRM_QUIET_MS = 2500;
/** … and the code is typed within this long after it is shown. */
export const CONFIRM_MAX_MS = 10_000;
/** This many strays … */
export const LOCK_STRAYS = 2;
/** … this close together lock every key but Esc. */
export const LOCK_WINDOW_MS = 2000;

const TABLES = Object.freeze(Object.fromEntries(['normal', 'edit', 'approval', 'overlay'].map((mode) => [mode, new Map(KEYMAP[mode].map((b) => [b.key, b]))])));
const LOCK = Object.freeze({ kind: 'lock' });
/** The typed keys that only move about an inspection window (help scrolls with them): they act at once, as in the approval window. */
const MOVES = new Set(['j', 'k']);
/**
 * The windows whose letters type a search, not commands: the sessions list narrows by them (overlays/sessions.js). While
 * a search is typed in one (step()'s `searching`), q is a letter of it too, and only Esc closes.
 */
const SEARCH = new Set(['sessions']);
/**
 * An IME hands over the syllable it commits and the key that committed it together: in one chunk, or the key within the
 * decoder's burst window (input.js BURST_MS, which keymap.test.js holds this to). Enter commits the last syllable of a
 * search, so that Enter is a burst by the decoder's rule; in a search it is the human's Enter when it comes this soon
 * after a syllable the search took, every key of its burst before it a syllable too.
 */
const IME_COMMIT_MS = 15;

/** One character (one code point): a key that types it. */
const single = (s) => typeof s === 'string' && (s.length === 1 || (s.length === 2 && s.codePointAt(0) > 0xffff));

/** A key as KEYMAP names it (see there). A paste is `paste`, whatever it holds. */
export function keyOf(k) {
  if (!k) return '';
  if (k.paste) return 'paste';
  if (k.ctrl || k.meta) return `${k.ctrl ? 'C-' : ''}${k.meta ? 'M-' : ''}${k.name}`;
  if (k.name === 'tab') return k.shift ? 'S-tab' : 'tab';
  if (k.text && k.name !== 'space' && !k.escape && single(k.text)) return k.text;
  return String(k.name ?? '');
}

/** Does the key type something — a character, a paste, Enter? Those start the quiet windows. */
const printable = (k) => Boolean(k.paste || (k.text && !k.ctrl && !k.meta) || k.name === 'return');
const isChord = (k, chord) => k.name === chord.name && !!k.ctrl === !!chord.ctrl && !!k.meta === !!chord.meta && !k.paste;

/**
 * The machine's state: when the last printable key and the last key came, whether that last key was a Hangul syllable
 * a search took (afterSyllable), the recent strays, the lock, and the confirm line waiting for its code
 * ({ id, code, entered, at, arg }: `entered` digits of `code` have come).
 * @param {{rand?:()=>number}} [o]
 */
export function newKeys({ rand = Math.random } = {}) {
  return Object.freeze({ rand, lastPrintable: -Infinity, lastAny: -Infinity, afterSyllable: false, strays: Object.freeze([]), locked: false, confirm: null });
}

/** A key that is no command where it landed: two of them within LOCK_WINDOW_MS lock the keys. */
function stray(s, at, hint) {
  const strays = [...s.strays.filter((t) => at - t <= LOCK_WINDOW_MS), at];
  if (strays.length >= LOCK_STRAYS) return { s: { ...s, strays: Object.freeze([]), locked: true, confirm: null }, out: LOCK };
  return { s: { ...s, strays: Object.freeze(strays) }, out: hint ? { kind: 'hint', id: hint } : null };
}

/** Opens a confirm line for `id`: its code must be the very next keys, after the quiet (step()). */
function confirming(s, id, at, arg) {
  const code = codeFrom(s.rand);
  return { s: { ...s, confirm: Object.freeze(arg === undefined ? { id, code, entered: 0, at } : { id, code, entered: 0, at, arg }) }, out: { kind: 'confirm', id, code, entered: 0 } };
}

/**
 * One key. `mode`: 'normal' (the stream and footer), 'edit' (an editor is open: `editor` names it — 'reason' is the
 * approval window's reason for denying — and `editorText` is what it holds), 'overlay' (`overlay` names it; 'approval'
 * is the approval window, where `armed` says the arming machine waits for its digit; `searching` says a search window
 * holds a search typed, so q types).
 * @returns {{s:object, out:null|{kind:'command', id:string, arg?:any}|{kind:'edit', key:object}|{kind:'confirm', id:string, code:string, entered:number}
 *   |{kind:'act', id:string, arg?:any}|{kind:'hint', id:string}|{kind:'lock'}}}
 *   command: do it now (a view, or open an editor) · edit: the key belongs to what is open (the editor; another overlay's own
 *   keys; the arming machine while armed) · confirm: the confirm line waits for this code, `entered` digits of it typed
 *   (pending() says when it may be shown) · act: the code came, do it · hint: say `key.hint.<id>` · lock: show the lock line
 */
export function step(s, key, { now = 0, mode = 'normal', overlay = null, editorText = '', editor = null, armed = false, searching = false } = {}) {
  if (!key) return { s, out: null };
  const at = Number.isFinite(key.at) ? key.at : now;
  const id = keyOf(key);
  const types = printable(key);
  const sincePrintable = at - s.lastPrintable;
  let n = { ...s, lastAny: at, lastPrintable: types ? at : s.lastPrintable, afterSyllable: false };
  const approval = mode === 'overlay' && overlay === 'approval';
  const guarded = mode === 'normal' || mode === 'overlay';   // where strays count and the lock holds: not in an editor

  // A confirm line takes the very next keys: nothing for CONFIRM_QUIET_MS, then its code in time acts; anything else cancels it.
  if (n.confirm) {
    const c = n.confirm;
    n = { ...n, confirm: null };
    const age = at - c.at;
    if (id === c.code[c.entered] && !key.burst && !key.paste && !key.escape && age >= CONFIRM_QUIET_MS && age <= CONFIRM_QUIET_MS + CONFIRM_MAX_MS) {
      const entered = c.entered + 1;
      if (entered < c.code.length) return { s: { ...n, confirm: Object.freeze({ ...c, entered }) }, out: { kind: 'confirm', id: c.id, code: c.code, entered } };
      return { s: n, out: c.arg === undefined ? { kind: 'act', id: c.id } : { kind: 'act', id: c.id, arg: c.arg } };
    }
    // In an editor the cancelling key is typed (a second review chord or Esc only cancels); elsewhere it does nothing else.
    if (!(mode === 'edit' && id !== 'escape' && !isChord(key, KEYMAP.chords.review))) {
      const hint = { kind: 'hint', id: age < CONFIRM_QUIET_MS ? 'early' : 'cancelled' };
      if (guarded && types) { const r = stray(n, at, hint.id); return r.out === LOCK ? r : { s: r.s, out: hint }; }
      return { s: n, out: hint };
    }
  }

  if (guarded && n.locked) return id === 'escape' ? { s: { ...n, locked: false, strays: Object.freeze([]) }, out: { kind: 'hint', id: 'unlocked' } } : { s: n, out: LOCK };

  if (mode === 'edit') {
    if (isChord(key, KEYMAP.chords.review)) {
      if (key.burst) return { s: n, out: null };
      if (!String(editorText ?? '').trim()) return { s: n, out: { kind: 'hint', id: 'empty' } };
      if (editor === 'reason') return { s: n, out: { kind: 'command', id: 'approve.denyNote' } };   // back to the window, armed for deny (arming.armDeny)
      return confirming(n, 'edit.send', at);
    }
    const b = TABLES.edit.get(id);
    if (b && !(editor === 'reason' && b.id === 'edit.when')) return { s: n, out: { kind: 'command', id: b.id } };
    return { s: n, out: { kind: 'edit', key } };
  }

  // An inspection window owns its keys, and they are guarded as normal mode's are: a paste, a Hangul syllable and a
  // burst are strays, and a key that types a character acts only after QUIET_ACT_MS (which of its keys open an editor
  // or copy, the window knows and this table does not). Moving about (j k, arrows, pages) and closing need no pause.
  // A search window's letters are text, as an editor's are: they reach it at once, a Hangul syllable among them; they
  // only narrow a list. A paste and a burst are strays there too, and the lock holds — but for what an IME hands over:
  // a burst made of Hangul syllables goes into the search, and the Enter that committed the last of them, right after it
  // (IME_COMMIT_MS), picks. Any other key of a burst is a stray, and so is every key of the burst after it. While a
  // search is typed, q is a letter of it: only Esc closes then (with none typed, q closes as in every window).
  if (mode === 'overlay' && !approval) {
    const close = SEARCH.has(overlay) && searching && id === 'q' ? null : TABLES.overlay.get(id);
    if (id === 'escape' || (close && !key.burst && !key.paste)) return { s: n, out: { kind: 'command', id: close?.id ?? 'overlay.close' } };
    if (key.paste) return stray(n, at, null);
    if (SEARCH.has(overlay)) {
      // In the burst of the key before it: in its chunk, or right after it.
      const linked = key.burst && at - s.lastAny < IME_COMMIT_MS;
      if (key.hangul === 'syllable' && (!linked || s.afterSyllable)) return { s: { ...n, afterSyllable: true }, out: { kind: 'edit', key } };
      if (key.burst && !(id === 'return' && linked && s.afterSyllable)) return stray(n, at, null);
      return { s: n, out: { kind: 'edit', key } };
    }
    if (key.burst) return stray(n, at, null);
    if (key.hangul === 'syllable') return stray(n, at, 'hangul');
    const typed = key.hangul === 'jamo' || single(id);
    if (typed && !MOVES.has(id) && sincePrintable < QUIET_ACT_MS) return stray(n, at, 'quiet');
    return { s: n, out: { kind: 'edit', key } };
  }

  const table = approval ? TABLES.approval : TABLES.normal;
  if (approval) {
    const close = table.get(id);
    if (id === 'escape' || (close?.id === 'overlay.close' && !key.burst && !key.paste)) return { s: n, out: { kind: 'command', id: 'overlay.close' } };
    if (armed) return { s: n, out: { kind: 'edit', key } };           // the very next key is the arming machine's
  } else if (id === 'escape') return { s: n, out: null };

  if (key.paste) return stray(n, at, null);
  if (key.hangul === 'syllable') return stray(n, at, 'hangul');
  let b = table.get(id);
  if (!b && key.hangul === 'jamo' && key.latin) {
    // A lone jamo is the key it sits on in the 2-beolsik layout — for looking and for starting a draft, never for more.
    const latin = table.get(key.latin);
    if (!latin) return stray(n, at, null);
    if (COMMANDS[latin.id] !== 'view' && COMMANDS[latin.id] !== 'open') return stray(n, at, 'hangul');
    b = latin;
  }
  if (!b) return types || key.burst ? stray(n, at, null) : { s: n, out: null };
  if (key.burst) return stray(n, at, null);
  const cls = COMMANDS[b.id];
  if (cls === 'decide') return { s: n, out: { kind: 'command', id: b.id } };   // the arming machine has its own rules
  // A key that types a character acts only after a pause; in the approval window, moving about needs none.
  const typed = key.hangul === 'jamo' || single(id);
  if (typed && !(approval && cls === 'view')) {
    if (sincePrintable < (cls === 'view' ? QUIET_VIEW_MS : QUIET_ACT_MS)) return stray(n, at, 'quiet');
  }
  if (cls === 'outward') return confirming(n, b.id, at, b.arg);
  return { s: n, out: b.arg === undefined ? { kind: 'command', id: b.id } : { kind: 'command', id: b.id, arg: b.arg } };
}

/**
 * Opens a confirm line for a write an overlay asks for (cancel, release, copy…): its code must be the very next keys.
 * @returns {{s:object, out:{kind:'confirm', id:string, code:string, entered:number}}}
 */
export function ask(s, id, { now = 0, arg } = {}) {
  return confirming(s, String(id), now, arg);
}

/**
 * The confirm line waiting at `now`, or null once its time has passed. ready: its code may be shown and typed now — show
 * it only then; wait: how long until then; left: how long until the line is gone.
 * @returns {{id:string, code:string, entered:number, ready:boolean, wait:number, left:number, arg?:any}|null}
 */
export function pending(s, now) {
  const c = s.confirm;
  const age = now - c?.at;
  if (!c || !Number.isFinite(age) || age > CONFIRM_QUIET_MS + CONFIRM_MAX_MS) return null;
  const out = { id: c.id, code: c.code, entered: c.entered, ready: age >= CONFIRM_QUIET_MS, wait: Math.max(0, CONFIRM_QUIET_MS - age), left: CONFIRM_QUIET_MS + CONFIRM_MAX_MS - age };
  if (c.arg !== undefined) out.arg = c.arg;
  return out;
}

const LABELS = { tab: 'Tab', 'S-tab': 'Shift+Tab', escape: 'Esc', return: 'Enter', space: 'Space', up: '↑', down: '↓', left: '←', right: '→', pageup: 'PgUp', pagedown: 'PgDn', home: 'Home', end: 'End', delete: 'Del', backspace: 'Backspace' };
/** How a key is written for a person: `C-l` → Ctrl+L, `pagedown` → PgDn. */
export function label(id) {
  if (LABELS[id]) return LABELS[id];
  const chord = /^((?:[CM]-)+)(.+)$/.exec(id);
  if (chord) return `${chord[1].replace(/C-/g, 'Ctrl+').replace(/M-/g, 'Alt+')}${LABELS[chord[2]] ?? (chord[2].length === 1 ? chord[2].toUpperCase() : chord[2])}`;
  return id;
}

/**
 * The help of a mode, generated from KEYMAP: one row per command in the order bound, with its keys as a person writes
 * them (`1–9` for the badges) and its class. The editor's review chord is listed as edit.send.
 * @returns {{id:string, cls:string, keys:string[]}[]}
 */
export function bindings(mode) {
  const rows = new Map();
  const add = (id, k) => { if (!rows.has(id)) rows.set(id, { id, cls: COMMANDS[id], keys: [] }); rows.get(id).keys.push(label(k)); };
  if (mode === 'edit') { const r = KEYMAP.chords.review; add('edit.send', `${r.ctrl ? 'C-' : ''}${r.meta ? 'M-' : ''}${r.name}`); }
  for (const b of KEYMAP[mode] ?? []) add(b.id, b.key);
  for (const row of rows.values()) if (row.keys.length === 9 && row.keys.every((k, i) => k === String(i + 1))) row.keys = ['1–9'];
  return [...rows.values()];
}
