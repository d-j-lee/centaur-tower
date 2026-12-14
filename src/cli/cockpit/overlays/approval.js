// `v`: the approval window, wired to the cockpit's port. The window and its arming machine are src/cli/tty/approve.js's (D33, D50);
// here the waiting requests come from the port, a head is replaced by the whole command as soon as it is fetched (nothing is
// decided on a head, D41), and a decision goes to the door with the length of the command the window had on screen — the
// whole of it for an allow, what the drawn rows covered for a deny — exactly as the window computes it. A request decided
// elsewhere first comes back as the door says it was settled (409 not_pending with decision and decidedBy, and — the 409
// contract, K2 — stopped when a stop settled it, note when it was withdrawn, headless when its session is). What allow does
// is the request's own: `grants`, the gate.approveGrants its hook read when it filed the request and will act on, so a later
// change of the policy changes nothing here. A request that does not say (a hook of an older version) is worded from the
// policy in force: the cockpit hands it in with every health it reads (grants()). A change takes the new words to every
// such card; when the card under review is one of them, it builds the window again, so nothing armed under the old meaning
// survives (a decision is armed only on the card on screen, and a reason is written for it). What the human wrote is not
// lost with it: the new window stays on the card under review, every card keeps its reason for denying, and a reason still
// being written comes back to its card — without arming, since the human started it under the old meaning (reason() says
// 'policy'). With a card under review that says what its allow does, the window and what is armed in it stay.
import { createApproveOverlay, exact } from '../../tty/approve.js';
import { refusalOf } from '../commands.js';

/** Is this request's whole command here, or only a head of it? */
const isWhole = (a) => typeof a?.command === 'string' && (!Number.isFinite(a.length) || a.length === a.command.length);
/**
 * The requests the window takes (design-answer §7, D91): the gate's — an older tower's name no kind — and Claude Code's own
 * permission check, which it shows and decides as it does a command (the whole request on screen before an allow, D41;
 * drawn in the exact alphabet, D50). A question and a plan are chosen and read on the page: the footer counts them there.
 */
const WINDOWED = new Set(['gate', 'permission']);
const kindOf = (a) => (a?.kind === undefined || a?.kind === null ? 'gate' : a.kind);
export const windowed = (a) => WINDOWED.has(kindOf(a));
/** A permission check's record as the window draws it: its text is the command the window shows and measures. */
const asCard = (a) => (a && kindOf(a) === 'permission' && typeof a.text === 'string' && typeof a.command !== 'string' ? { ...a, command: a.text } : a);
/** Is what allow does for this request worded from the policy now? Only when the request does not say (no boolean `grants`). */
const fromPolicy = (a) => typeof a?.grants !== 'boolean';

/**
 * @param {{decide:(id:string, decision:string, o:{note:string, shownLength:number})=>Promise<any>, fetch:(id:string)=>Promise<object|null>,
 *   now:()=>number, rand?:()=>number, approveGrants?:boolean, label?:(sid:string)=>string|null, headless?:(sid:string)=>boolean,
 *   onChange?:()=>void, repaint?:()=>void, track?:(p:Promise<any>)=>Promise<any>}} o
 *   decide: the port's act (it throws a PortError on a refusal) · fetch: the whole record of a waiting request, or null ·
 *   headless: whether a session is `claude -p` (its row's `headless`), for a request whose record does not say — the gate's
 *   (F8, H8) · track: lets the cockpit wait for a decision on its way (settle())
 */
export function createApprovalWindow({ decide, fetch, now, rand = Math.random, approveGrants = false, label = () => null, headless = () => false, onChange = () => {}, repaint = () => {}, track = (p) => p }) {
  const whole = new Map();       // approval id → its whole record, once fetched
  const notes = new Map();       // approval id → the reason for denying it handed to the window (it keeps its own; these outlive a rebuild)
  let latest = [];
  let grants = approveGrants === true;   // the policy in force, for the requests that do not say what their allow does
  let opened = false;
  // The card the reason editor was opened for, from then until its review comes back (reason()), the window closes
  // (close(): the editor in front of it closes with it) or a key reaches the window again (key(): the cockpit hands the
  // window no key while an editor is in front of it, so the editor was closed without a review — Escape). Between that
  // Escape and the next key to reach the window it is still this card, with no editor open.
  let writing = null;
  let changed = false;           // the policy changed while that reason was being written
  const stopWriting = () => { writing = null; changed = false; };
  const build = () => createApproveOverlay({
    now, rand, onChange, repaint,
    onDecide: (id, decision, { note, shownLength }) => track(Promise.resolve().then(() => decide(id, decision, { note, shownLength })).then(
      () => ({ ok: true }),
      (err) => ({
        // Said as the rest of the cockpit says a refusal (refusalOf): the port's own reason in the footer's words, the
        // tower's by its code; only what came from outside is drawn exactly.
        ok: false, code: err?.code ?? null, decidedBy: err?.extra?.decidedBy ?? null, decision: err?.extra?.decision ?? null,
        // How the door says it was settled (the 409 contract, K2): a stop's (C4), a withdrawal's note, a headless session's.
        stopped: err?.extra?.stopped === true, note: typeof err?.extra?.note === 'string' ? err.extra.note : null, headless: err?.extra?.headless === true,
        message: err?.message ?? String(err), said: refusalOf(err, exact),
      }),
    )),
  });
  let ap = build();
  /** The request as the window has it: its whole record once fetched, else what the list said. */
  const cardOf = (a) => (isWhole(a) ? a : whole.get(a.id) ?? a);
  /** Is card `id` in the window and worded from the policy now? */
  const policyWorded = (id) => { const a = id === null ? undefined : latest.find((x) => x.id === id); return a !== undefined && fromPolicy(cardOf(a)); };

  /**
   * The cards, from the latest list: whole records where they are known, heads where not yet. Each says what its allow
   * does: as its request says, or as the policy in force says for one that does not.
   */
  function show() {
    const cards = latest.map((a) => {
      const card = cardOf(a);
      const name = label(card.sessionId);
      // A request whose record does not say whether its session is headless (the gate's) takes it from the session's row (F8).
      const bare = card.headless !== true && headless(card.sessionId) === true;
      return { ...card, ...(name ? { label: name } : {}), ...(fromPolicy(card) ? { grants } : {}), ...(bare ? { headless: true } : {}) };
    });
    for (const id of [...notes.keys()]) if (!latest.some((a) => a.id === id)) notes.delete(id);   // as the window forgets them
    ap.cards(cards);
  }

  // A rebuilt window learns what the old one held only through its keys, as the human's keys reach it.
  /** The window takes a key that the keymap made the command `id`, at `at`. */
  const nudge = (id, at) => ap.key({ name: '', text: '', at }, { kind: 'command', id });
  /** Brings card `id` on screen with the window's next-request key; false when it is not in the list. */
  function goTo(id, at) {
    for (let i = 0; i < latest.length && ap.current()?.id !== id; i += 1) nudge('approve.next', at);
    return ap.current()?.id === id;
  }
  /** The window keeps `text` as the reason for denying card `id`, arming nothing: a review that has no time arms nothing (arming.js). */
  function keepNote(id, text, at) {
    if (!goTo(id, at)) return;
    nudge('approve.reason', at);
    ap.reason(text, null);
  }

  return {
    title: () => ap.title(),
    /**
     * The waiting requests, oldest first, as the port lists them (only those with an id: a read-only cockpit's glance
     * entries have none and are not decided here; only those the window takes: windowed()). Resolves once every head has
     * its whole record or is known to be gone.
     */
    async load(list) {
      latest = (Array.isArray(list) ? list : []).filter((a) => a && typeof a.id === 'string' && windowed(a)).map(asCard);
      for (const id of [...whole.keys()]) if (!latest.some((a) => a.id === id)) whole.delete(id);
      show();
      const heads = latest.filter((a) => !isWhole(a) && !whole.has(a.id));
      if (!heads.length) return;
      const got = (await Promise.all(heads.map((a) => Promise.resolve().then(() => fetch(a.id)).catch(() => null)))).map(asCard);
      let more = false;
      heads.forEach((a, i) => { if (got[i] && isWhole(got[i]) && latest.some((x) => x.id === a.id)) { whole.set(a.id, got[i]); more = true; } });
      if (more) show();
    },
    count: () => latest.length,
    /**
     * What allow does under the policy in force, for the requests that do not say themselves. A change gives every such
     * card the new words. When the card under review is one of them (or the card a reason is being written for: `writing`,
     * which outlasts an editor closed with Escape until a key reaches the window), the window is built again with the
     * same cards, disarmed, on the card that was under review; the window stays open if it was. Every card keeps its reason for denying, and a reason being written goes on to the card it was opened for (its
     * review arms nothing: reason() says 'policy'). When the card under review says what its allow does, nothing the human
     * holds was armed or written under the old meaning: the window and what is armed in it stay, and only the other cards'
     * words change.
     * @returns {boolean} whether the window was built again (what was armed is let go)
     */
    grants(value, at = now()) {
      const next = value === true;
      if (next === grants) return false;
      grants = next;
      if (!latest.some(fromPolicy)) return false;
      const under = ap.current()?.id ?? null;
      if (!policyWorded(under) && !policyWorded(writing)) { show(); return false; }
      ap = build();
      show();
      for (const [id, text] of notes) keepNote(id, text, at);
      if (writing !== null && goTo(writing, at)) { nudge('approve.reason', at); changed = true; }
      if (under !== null) goTo(under, at);
      if (opened) ap.open(at);
      onChange();
      return true;
    },
    open: (at) => { opened = true; return ap.open(at); },
    close: () => { opened = false; stopWriting(); },
    focus: (inFocus, at) => ap.focus(inFocus, at),
    typed: (at) => ap.typed(at),
    key(k, out) {
      stopWriting();
      const r = ap.key(k, out);
      if (r?.edit === 'reason') writing = ap.current()?.id ?? null;
      return r;
    },
    /**
     * The reason for denying came back from its editor (reviewed at `at`). As the window has it: kept with the card it was
     * written for, and deny armed at once when that card is on screen. When the policy changed while it was written, it is
     * kept all the same and nothing arms: { refused: 'policy' }, and the cockpit says why.
     */
    reason(text, at = now()) {
      const target = writing;
      const policy = changed;
      stopWriting();
      if (target !== null && latest.some((a) => a.id === target)) notes.set(target, String(text ?? '').slice(0, 500));
      if (!policy || target === null || ap.current()?.id !== target) return ap.reason(text, at);
      ap.reason(text, null);
      ap.open(at);                 // the window settles again from this key, with no hint of its own
      return { refused: 'policy' };
    },
    armed: () => ap.armed(),
    /** Is something here that a change of what allow means could touch: a decision armed now, or a reason kept for a card? */
    held: () => ap.armed() || notes.size > 0,
    state: () => ap.state(),
    current: () => ap.current(),
    render: (size) => ap.render(size),
  };
}
