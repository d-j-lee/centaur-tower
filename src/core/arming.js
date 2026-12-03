// Deciding an approval from a terminal (SPEC §6.3; D33): the machine behind the approval window's a and d.
// A decision takes keys a person cannot press by accident, and belongs to the card it was armed on:
//   1. a (allow) or d (deny) arms — only 0.8 s after the card was drawn or changed (D19's settle), 1.5 s after any key,
//      typed alone (not a burst, not a paste, not with Alt), while the window has focus when the terminal says so, and for
//      allow only once the whole command has been on screen;
//   2. nothing for 2.5 s: any key before the code appears disarms;
//   3. then the code the window shows — three digits, each 2–9 (1 is Claude Code's "Yes") — as the very next keys, within
//      5 s. Any other key, a focus-out, another card on screen (or the same card with another command text, or no longer
//      whole) or a time that is not a number disarms.
// Typing meant for another pane is a stream of keys with short gaps: the first key of a burst may arm, but the next key
// comes 2.5 s later only rarely, and then it has to be the right digit three times (1 in 512). Three, not two: a hash
// typed in the wrong window puts digits right after a, b, c and d at every turn, and with two digits random hex came to
// 7.8e-6 per burst. Wrong-pane typing over this repository's prose and hashes decided nothing in 1,000,000 simulated
// bursts, and the analysis bound per burst is below 1e-6 over the docs, the hashes alone and random hex
// (test/unit/wrongpane.test.js).
// Pure: every event carries its time, the code comes from `rand`, and the state is never changed in place.

/** Nothing arms this soon after the card was drawn or changed (D19). */
export const SETTLE_MS = 800;
/** a and d arm only this long after any key: typing that went to the wrong window seldom stops that long between keys. */
export const QUIET_MS = 1500;
/** The code is this many digits, each 2–9 (three: with two, random hex typed in the wrong window passes 1e-6 per burst) … */
export const CODE_LENGTH = 3;
/** … shown only this long after arming: a key before it disarms … */
export const CODE_QUIET_MS = 2500;
/** … and typed within this long after it is shown. */
export const CODE_MAX_MS = 5000;

/** CODE_LENGTH digits, each 2–9 (never 1: Claude Code's permission dialog takes 1 for "Yes"), drawn one by one from `rand`. */
export function codeFrom(rand) {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) code += String(2 + Math.max(0, Math.min(7, Math.floor(Number(rand()) * 8) || 0)));
  return code;
}

/** A time a rule can be measured from: a finite number, or null. */
const timeOf = (at) => (typeof at === 'number' && Number.isFinite(at) ? at : null);

/**
 * focused: null while the terminal has not said (no focus reports: the rule does not hold anything back then).
 * command, whole: the command text of the card drawn and whether it was whole (null and false when the host does not say).
 * armedCard, armedCommand, armedWhole: the card the decision was armed on, its command text (a string, kept as it was:
 * a card changed in place later does not change it) and its wholeness then; it is decided for exactly that or not at all.
 * @param {{rand?:()=>number}} [o]
 */
export function newArming({ rand = Math.random } = {}) {
  return Object.freeze({ rand, cardId: null, pos: null, command: null, whole: false, shownAt: -Infinity, seenWhole: false, focused: null, lastKeyAt: -Infinity,
    armed: null, armedAt: -Infinity, armedCard: null, armedCommand: null, armedWhole: false, code: null, entered: 0 });
}

const disarmed = (m, extra = {}) => Object.freeze({ ...m, armed: null, armedAt: -Infinity, armedCard: null, armedCommand: null, armedWhole: false, code: null, entered: 0, ...extra });
/** A command text as the machine keeps it: a string, or null. */
const textOf = (command) => (typeof command === 'string' ? command : null);
/** The card on screen as the host says it now — its id, command text and wholeness — each defaulting to the card last drawn. */
const onScreen = (m, { cardId, command, whole }) => ({ id: cardId === undefined ? m.cardId : cardId, command: command === undefined ? m.command : textOf(command), whole: whole === undefined ? m.whole : Boolean(whole) });
/** Is the card on screen the one drawn last: the same id, command text and wholeness? */
const isDrawn = (m, here) => here.id === m.cardId && here.command === m.command && here.whole === m.whole;
/** What a decision is armed on: the card drawn, its command text and its wholeness, as they are when it arms. */
const armedOn = (m) => ({ armedCard: m.cardId, armedCommand: m.command, armedWhole: m.whole });

/**
 * The card on screen was drawn. Another card, the same one at another place in the list, or with another command text or
 * wholeness, settles again and disarms; `fresh` (the window was opened again or resized: everything moved) does the same.
 * The same card drawn again (scrolled, the countdown ticked) keeps both, and once it has been seen whole it stays so. A
 * draw without a time settles forever, until a draw with one.
 * @param {{cardId:string|null, pos?:any, command?:string|null, whole?:boolean, at:number, seenWhole?:boolean, fresh?:boolean}} o
 */
export function shown(m, { cardId, pos = null, command = null, whole = false, at, seenWhole = false, fresh = false }) {
  const t = timeOf(at);
  const card = { cardId, pos, command: textOf(command), whole: Boolean(whole) };
  if (t === null) return disarmed(m, { ...card, shownAt: Infinity, seenWhole: false });
  if (fresh || cardId !== m.cardId || pos !== m.pos || card.command !== m.command || card.whole !== m.whole || !Number.isFinite(m.shownAt)) {
    return disarmed(m, { ...card, shownAt: t, seenWhole: Boolean(seenWhole) });
  }
  return Object.freeze({ ...m, seenWhole: m.seenWhole || Boolean(seenWhole) });
}

/** The terminal reported focus. Out: disarm. In: settle again, as if the card had just been drawn. */
export function focus(m, inFocus, at) {
  if (!inFocus) return disarmed(m, { focused: false });
  const t = timeOf(at);
  return Object.freeze({ ...m, focused: true, shownAt: t === null ? Infinity : Math.max(m.shownAt, t) });
}

/**
 * Keys go somewhere the window does not see — an editor in front of it (the reason for denying). Disarms; the quiet
 * window counts from `at`, the last of those keys; with no time, the first key back is no pause, whenever it comes.
 */
export function away(m, at) {
  const t = timeOf(at);
  return disarmed(m, { lastKeyAt: t === null ? Infinity : t });
}

/** a, d or neither, from a key as the decoder gives it: typed alone, no modifier. */
function which(k) {
  if (k.ctrl || k.meta) return null;
  if (k.text === 'a') return 'allow';
  if (k.text === 'd') return 'deny';
  return null;
}

/**
 * Every key in the approval window comes here — its time starts the quiet window whatever it did. `refuse` names a reason
 * from outside why nothing may arm now (the keys are locked, the card is not whole yet, it was decided, the time is up);
 * `cardId`, `command` and `whole` are the card on screen as the host knows it now (its list, or the card itself, may have
 * changed since the last draw): a decision arms only on the card as it was drawn, and is decided only while the card on
 * screen is the one it was armed on, with the same command text and wholeness.
 * did: 'arm' (the code is `code`), 'code' (a digit of it came: `entered` so far), 'decide' (the last digit came: decide
 * `decision` for `card`), 'disarm' (`why`), or null (`why`, when a or d was refused).
 * @returns {{m:object, did:'arm'|'code'|'decide'|'disarm'|null, decision:'allow'|'deny'|null, code:string|null, entered?:number, card:string|null, why:string|null}}
 */
export function press(m, key, { refuse = null, cardId, command, whole } = {}) {
  const at = timeOf(key?.at);
  const k = key ?? {};
  const here = onScreen(m, { cardId, command, whole });
  if (at === null) {
    // No time: no rule can be measured. Nothing is decided, and the next key is no pause after this one.
    return { m: disarmed(m, { lastKeyAt: Infinity }), did: m.armed ? 'disarm' : null, decision: m.armed, code: null, card: m.armedCard, why: 'time' };
  }
  const gap = at - m.lastKeyAt;
  const next = Object.freeze({ ...m, lastKeyAt: at });
  if (m.armed) {
    const age = at - m.armedAt;
    const moved = here.id !== m.armedCard || here.command !== m.armedCommand || here.whole !== m.armedWhole || !isDrawn(m, here);
    const why = refuse ?? (moved ? 'card' : k.paste ? 'paste' : k.burst ? 'burst' : age < CODE_QUIET_MS ? 'soon'
      : k.text !== m.code[m.entered] || k.ctrl || k.meta || k.escape ? 'key' : m.focused === false ? 'focus' : age > CODE_QUIET_MS + CODE_MAX_MS ? 'late' : null);
    if (why) return { m: disarmed(next), did: 'disarm', decision: m.armed, code: null, card: m.armedCard, why };
    const entered = m.entered + 1;
    if (entered < m.code.length) return { m: Object.freeze({ ...next, entered }), did: 'code', decision: m.armed, code: m.code, entered, card: m.armedCard, why: null };
    return { m: disarmed(next), did: 'decide', decision: m.armed, code: m.code, entered, card: m.armedCard, why: null };
  }
  const decision = which(k);
  if (!decision) return { m: next, did: null, decision: null, code: null, card: null, why: null };
  const why = refuse ?? (k.paste ? 'paste' : k.burst ? 'burst' : k.escape ? 'escape' : m.cardId === null ? 'nocard' : !isDrawn(m, here) ? 'card' : m.focused === false ? 'focus'
    : at - m.shownAt < SETTLE_MS ? 'settling' : gap < QUIET_MS ? 'typing' : decision === 'allow' && !m.seenWhole ? 'unseen' : null);
  if (why) return { m: next, did: null, decision: null, code: null, card: null, why };
  const code = codeFrom(m.rand);
  return { m: Object.freeze({ ...next, ...armedOn(m), armed: decision, armedAt: at, code, entered: 0 }), did: 'arm', decision, code, entered: 0, card: m.cardId, why: null };
}

/**
 * The reason for denying was written and reviewed in its editor (the review chord, never in a burst): deny is armed at once
 * — the typing that wrote the reason is no reason to wait — on a settled card while the window has focus. The code still
 * waits its 2.5 s and has to follow. `cardId`: the card the reason was written for, which must be the one on screen, as it
 * was drawn (`command`, `whole`).
 * @returns {{m:object, did:'arm'|null, decision:'deny'|null, code:string|null, card:string|null, why:string|null}}
 */
export function armDeny(m, { at, refuse = null, cardId, command, whole }) {
  const t = timeOf(at);
  const here = onScreen(m, { cardId, command, whole });
  const why = t === null ? 'time' : refuse ?? (m.cardId === null ? 'nocard' : !isDrawn(m, here) ? 'card' : m.focused === false ? 'focus' : t - m.shownAt < SETTLE_MS ? 'settling' : null);
  if (why) return { m: disarmed(m, { lastKeyAt: t === null ? Infinity : t }), did: null, decision: null, code: null, card: null, why };
  const code = codeFrom(m.rand);
  return { m: Object.freeze({ ...m, ...armedOn(m), lastKeyAt: t, armed: 'deny', armedAt: t, code, entered: 0 }), did: 'arm', decision: 'deny', code, card: m.cardId, why: null };
}

/**
 * What is armed at `now`, or null (nothing armed, or the time for the code has passed). ready: the code may be shown and
 * typed now; wait: how long until then; left: how long until the time for the code has passed.
 * @returns {{decision:'allow'|'deny', card:string, code:string, entered:number, ready:boolean, wait:number, left:number}|null}
 */
export function armedState(m, now) {
  const t = timeOf(now);
  if (!m.armed || t === null) return null;
  const age = t - m.armedAt;
  if (age > CODE_QUIET_MS + CODE_MAX_MS) return null;
  return { decision: m.armed, card: m.armedCard, code: m.code, entered: m.entered, ready: age >= CODE_QUIET_MS, wait: Math.max(0, CODE_QUIET_MS - age), left: CODE_QUIET_MS + CODE_MAX_MS - age };
}
