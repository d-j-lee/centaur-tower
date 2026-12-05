// Keys from a terminal in raw mode. decode() is pure: bytes in, keys and terminal replies out, with the state
// it needs between chunks (an unfinished UTF-8 character or escape sequence, a paste in progress, the time of
// the last key). startInput() is the only part that touches the terminal.
//
// It reads both encodings a Windows console can send: Node before 22.17 puts the console in libuv's RAW mode, where
// libuv turns key events into Cygwin-style sequences (Home `ESC[1~`, F1 `ESC[[A`, Ctrl+F1 `ESC[11^`, Alt as
// a leading ESC, Backspace as BS, no bracketed paste); Node ≥ 22.17 uses RAW_VT, where the console sends VT
// input as Linux terminals do (Home `ESC[H`, F1 `ESC OP`, `ESC[1;5D`, paste markers). Nothing here depends
// on which one arrives.
//
// What the cockpit decides on needs more than a key name, so every key says how it came: `burst` (two or
// more characters in one chunk, or under 15 ms after the key before: a paste without markers, typeahead, a
// held key), `paste` (inside bracketed paste), `escape` (from an escape sequence: arrows, function keys,
// Alt+key), `hangul` (a syllable or a lone jamo from the IME) and, for a lone jamo, `latin`: the key it sits
// on in the 2-beolsik layout, so that `ㅓ` typed in 한글 mode can still mean `j` where that is safe.

const ESC = '\u001b';
/** How long a lone ESC waits for the rest of a sequence before it is the Escape key. */
export const ESCAPE_MS = 40;
/** Keys closer together than this are a burst: no human types two keys in 15 ms. */
export const BURST_MS = 15;
/** The longest unfinished escape sequence kept for the next chunk; one that grows past it is given up. */
export const MAX_PENDING = 256;
/**
 * A bracketed paste whose end marker never comes ends this long after its start marker, or after this many bytes
 * of text; what arrives after that is read as typed keys again. A terminal that lost the marker would otherwise
 * leave the cockpit deaf to every key, Ctrl+C and Esc included.
 */
export const PASTE_MS = 2000;
export const PASTE_MAX = 1024 * 1024;

/** The 2-beolsik (두벌식) layout: each jamo and the Latin key it sits on. Compound vowels have no key. */
export const JAMO_LATIN = Object.freeze({
  ㅂ: 'q', ㅈ: 'w', ㄷ: 'e', ㄱ: 'r', ㅅ: 't', ㅛ: 'y', ㅕ: 'u', ㅑ: 'i', ㅐ: 'o', ㅔ: 'p',
  ㅁ: 'a', ㄴ: 's', ㅇ: 'd', ㄹ: 'f', ㅎ: 'g', ㅗ: 'h', ㅓ: 'j', ㅏ: 'k', ㅣ: 'l',
  ㅋ: 'z', ㅌ: 'x', ㅊ: 'c', ㅍ: 'v', ㅠ: 'b', ㅜ: 'n', ㅡ: 'm',
  ㅃ: 'Q', ㅉ: 'W', ㄸ: 'E', ㄲ: 'R', ㅆ: 'T', ㅒ: 'O', ㅖ: 'P',
});

const isSyllable = (c) => c >= 0xac00 && c <= 0xd7a3;
const isJamo = (c) => (c >= 0x3131 && c <= 0x318e) || (c >= 0x1100 && c <= 0x11ff) || (c >= 0xa960 && c <= 0xa97f) || (c >= 0xd7b0 && c <= 0xd7ff);

/** A decoder with nothing pending. */
export function newDecoder() {
  return { bytes: [], text: '', paste: false, pasteAt: null, pasted: 0, escAt: null, lastAt: null };
}

const key = (name, at, extra = {}) => ({ name, text: '', ctrl: false, meta: false, shift: false, at, burst: false, paste: false, escape: false, hangul: null, latin: null, ...extra });

/** Modifier parameter of xterm (1 + shift·1 + alt·2 + ctrl·4) as flags. */
function mods(param) {
  const m = Number(param) - 1;
  if (!(m > 0)) return {};
  const out = {};
  if (m & 1) out.shift = true;
  if (m & 2) out.meta = true;
  if (m & 4) out.ctrl = true;
  return out;
}

const CSI_FINAL = { A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end', E: 'clear', G: 'clear', P: 'f1', Q: 'f2', R: 'f3', S: 'f4' };
const TILDE = { 1: 'home', 2: 'insert', 3: 'delete', 4: 'end', 5: 'pageup', 6: 'pagedown', 7: 'home', 8: 'end',
  11: 'f1', 12: 'f2', 13: 'f3', 14: 'f4', 15: 'f5', 17: 'f6', 18: 'f7', 19: 'f8', 20: 'f9', 21: 'f10', 23: 'f11', 24: 'f12' };
// rxvt's F13–F20, which libuv RAW sends for Shift+F3–F10. libuv's table gives Shift+F1/F2 F11's/F12's bytes and
// Ctrl+Shift+F1/F2 Ctrl+F11's/F12's, so those four read as the F11/F12 keys: no reader of the bytes can tell them apart.
const SHIFTED = { 25: 'f3', 26: 'f4', 28: 'f5', 29: 'f6', 31: 'f7', 32: 'f8', 33: 'f9', 34: 'f10' };
const SS3 = { A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end', P: 'f1', Q: 'f2', R: 'f3', S: 'f4', M: 'return' };
const LINUX_F = { A: 'f1', B: 'f2', C: 'f3', D: 'f4', E: 'f5' };

/** The key of one control character (C0 or DEL), or null for those that are not keys. */
function controlKey(code, at) {
  if (code === 0x0d) return key('return', at);
  if (code === 0x0a) return key('j', at, { ctrl: true });
  if (code === 0x09) return key('tab', at);
  if (code === 0x7f || code === 0x08) return key('backspace', at);
  if (code === 0x00) return key('space', at, { ctrl: true });
  if (code >= 0x01 && code <= 0x1a) return key(String.fromCharCode(code + 0x60), at, { ctrl: true });
  if (code >= 0x1c && code <= 0x1f) return key('\\]^_'[code - 0x1c], at, { ctrl: true });
  return null;
}

/** The key of one printable character. */
function charKey(ch, at) {
  const code = ch.codePointAt(0);
  if (ch === ' ') return key('space', at, { text: ' ' });
  const lower = ch.toLowerCase();
  const extra = { text: ch };
  if (lower !== ch && ch.length === 1 && /[A-Z]/.test(ch)) extra.shift = true;
  if (isSyllable(code)) extra.hangul = 'syllable';
  else if (isJamo(code)) { extra.hangul = 'jamo'; extra.latin = JAMO_LATIN[ch] ?? null; }
  return key(/[A-Z]/.test(ch) ? lower : ch, at, extra);
}

/** How many bytes the UTF-8 sequence starting with `lead` has. */
const utf8Length = (lead) => (lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1);

/** Bytes to text, keeping an unfinished character at the end for the next chunk. */
function utf8(bytes) {
  let cut = bytes.length;
  for (let back = 1; back <= Math.min(3, bytes.length); back += 1) {
    const b = bytes[bytes.length - back];
    if (b >= 0xc0) { if (utf8Length(b) > back) cut = bytes.length - back; break; }
    if (b < 0x80) break;
  }
  return { text: Buffer.from(bytes.slice(0, cut)).toString('utf8'), rest: bytes.slice(cut) };
}

/** Text a paste may put into a draft: line ends as LF, a tab kept, every other control character dropped. */
const pasteText = (s) => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');

const PASTE_END = `${ESC}[201~`;

/**
 * Parses one escape sequence at s[i] (s[i] is ESC). Returns { end, keys, reply, paste } or null when the text
 * ends before the sequence does.
 */
function parseEscape(s, i, at) {
  const next = s[i + 1];
  if (next === undefined) return null;
  if (next === '[') {
    if (s[i + 2] === '[') {   // the Linux console's F1–F5 (libuv RAW): ESC [ [ A
      if (s[i + 3] === undefined) return null;
      const name = LINUX_F[s[i + 3]];
      return { end: i + 4, keys: name ? [key(name, at, { escape: true })] : [] };
    }
    let j = i + 2;
    while (j < s.length && /[0-9;:?<=>]/.test(s[j])) j += 1;
    while (j < s.length && /[ $!"'*&]/.test(s[j]) && !(s[j] === '$' && /\d$/.test(s.slice(i + 2, j)) && !s.slice(i + 2, j).startsWith('?'))) j += 1;
    if (j >= s.length) return null;
    const params = s.slice(i + 2, j);
    const final = s[j];
    const end = j + 1;
    const nums = params.replace(/^[?<=>]/, '').replace(/[$ ]+$/, '').split(';');
    // replies and reports
    if (final === 'R' && /^\d+;\d+$/.test(params)) return { end, keys: [], reply: { kind: 'cpr', row: Number(nums[0]), col: Number(nums[1]) } };
    if (final === 'y' && /^\?\d+;\d+\$$/.test(params)) return { end, keys: [], reply: { kind: 'decrpm', mode: Number(nums[0]), value: Number(nums[1]) } };
    if ((final === 'I' || final === 'O') && params === '') return { end, keys: [], reply: { kind: 'focus', focused: final === 'I' } };
    if (final === '~' && params === '200') return { end, keys: [], paste: true };
    if (final === '~' && params === '201') return { end, keys: [] };
    if (params.startsWith('?') || params.startsWith('<') || params.startsWith('>')) return { end, keys: [] };
    if (final === 'Z') return { end, keys: [key('tab', at, { shift: true, escape: true })] };
    if (CSI_FINAL[final] && (params === '' || /^1;\d+$/.test(params))) return { end, keys: [key(CSI_FINAL[final], at, { escape: true, ...mods(nums[1]) })] };
    // ~ (VT, rxvt), and libuv's rxvt-style modifiers: ^ ctrl, $ shift, @ ctrl+shift
    if ('~^$@'.includes(final) && /^\d+(;\d+)?$/.test(params) && (TILDE[nums[0]] || SHIFTED[nums[0]])) {
      const extra = final === '^' ? { ctrl: true } : final === '$' ? { shift: true } : final === '@' ? { ctrl: true, shift: true } : mods(nums[1]);
      if (SHIFTED[nums[0]]) extra.shift = true;
      return { end, keys: [key(TILDE[nums[0]] ?? SHIFTED[nums[0]], at, { escape: true, ...extra })] };
    }
    return { end, keys: [] };
  }
  if (next === 'O') {
    if (s[i + 2] === undefined) return null;
    const name = SS3[s[i + 2]];
    return { end: i + 3, keys: name ? [key(name, at, { escape: true })] : [] };
  }
  if (next === ']' || next === 'P' || next === '_' || next === '^') {
    // a string the terminal sent (OSC, DCS…): skip to BEL or ST
    for (let j = i + 2; j < s.length; j += 1) {
      if (s[j] === '\u0007') return { end: j + 1, keys: [] };
      if (s[j] === ESC) { if (s[j + 1] === undefined) return null; if (s[j + 1] === '\\') return { end: j + 2, keys: [] }; }
    }
    return null;
  }
  if (next === ESC) {
    // Alt with a key that is itself a sequence (libuv RAW puts ESC before it), or Alt+Esc
    if (s[i + 2] === undefined) return null;
    const inner = s[i + 2] === '[' || s[i + 2] === 'O' ? parseEscape(s, i + 1, at) : null;
    if (inner === null && (s[i + 2] === '[' || s[i + 2] === 'O')) return null;
    if (inner && inner.keys.length) return { ...inner, keys: inner.keys.map((k) => ({ ...k, meta: true })) };
    if (inner) return inner;
    return { end: i + 2, keys: [key('escape', at, { meta: true, escape: true })] };
  }
  // Alt+key: ESC and the key
  const code = next.codePointAt(0);
  const ch = String.fromCodePoint(code);
  const base = code < 0x20 || code === 0x7f ? controlKey(code, at) : charKey(ch, at);
  return { end: i + 1 + ch.length, keys: base ? [{ ...base, meta: true, escape: true, text: '' }] : [] };
}

/** Alt and one character. */
function alt(ch, at) {
  const code = ch.codePointAt(0);
  const base = code < 0x20 || code === 0x7f ? controlKey(code, at) : charKey(ch, at);
  return base ? [{ ...base, meta: true, escape: true, text: '' }] : [];
}

/**
 * The keys of an escape sequence that stopped short: ESC alone is Escape, ESC and one key is Alt+key, more is
 * dropped. ESC and a string introducer (] P _ ^) followed by no more than one key's bytes is Alt+] (or Alt+P…)
 * and the key typed within the wait; anything longer is a terminal's string cut short, and is dropped.
 */
function unfinished(text, at) {
  if (text === ESC) return [key('escape', at)];
  if (text === `${ESC}${ESC}`) return [key('escape', at, { meta: true, escape: true })];
  const rest = [...text.slice(1)];
  if (rest.length === 1) return alt(rest[0], at);
  if (']P_^'.includes(rest[0]) && rest.length <= 4) {
    const tail = text.slice(2);
    const after = tail.startsWith(ESC) && [...tail].length <= 2 ? unfinished(tail, at) : decode(newDecoder(), tail, at).keys;
    return [...alt(rest[0], at), ...after.map((k) => ({ ...k, burst: false }))];
  }
  return [];
}

/** How many UTF-16 units of `s`, from `from`, fit in `bytes` bytes of UTF-8 without cutting a character. */
function fitBytes(s, from, bytes) {
  let i = from;
  let used = 0;
  while (i < s.length) {
    const c = s.codePointAt(i);
    const n = c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    if (used + n > bytes) break;
    used += n;
    i += c > 0xffff ? 2 : 1;
  }
  return i - from;
}

/**
 * Decodes a chunk read from the terminal at time `at` (ms). Pass an empty chunk to let a lone ESC that has
 * waited long enough become the Escape key. Pure: returns a new state.
 * @param {{bytes:number[], text:string, paste:boolean, escAt:number|null, lastAt:number|null}} state
 * @param {Buffer|Uint8Array|string} chunk
 * @param {number} at
 * @returns {{keys:object[], replies:object[], state:object}}
 */
export function decode(state, chunk, at, { escapeMs = ESCAPE_MS, pasteMs = PASTE_MS, pasteMax = PASTE_MAX } = {}) {
  const bytes = [...state.bytes, ...(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk ?? [])];
  const { text: fresh, rest } = utf8(bytes);
  let s = state.text + fresh;
  // A paste whose end marker has not come in time is over: what it held and what comes now are typed keys.
  let paste = state.paste && !(state.pasteAt !== null && at - state.pasteAt >= pasteMs);
  let pasteAt = paste ? state.pasteAt : null;
  let pasted = paste ? state.pasted ?? 0 : 0;
  let escAt = state.escAt;
  const keys = [];
  const replies = [];
  // An ESC from before that waited long enough is the Escape key (or Alt with the one key after it); a
  // sequence that never finished is dropped. Otherwise what came now continues it.
  if (state.text.startsWith(ESC) && escAt !== null && at - escAt >= escapeMs && !paste) {
    keys.push(...unfinished(state.text, escAt));
    s = fresh;
  }
  let i = 0;
  let pending = '';
  while (i < s.length) {
    if (paste) {
      const endAt = s.indexOf(PASTE_END, i);
      // past the size cap: the paste ends at a whole character, and the rest is read as typed
      const room = pasteMax - pasted;
      const upTo = endAt === -1 ? s.length : endAt;
      if (Buffer.byteLength(s.slice(i, upTo)) > room) {
        const n = fitBytes(s, i, room);
        const body = pasteText(s.slice(i, i + n));
        if (body) keys.push(key('paste', at, { text: body, paste: true }));
        paste = false; pasteAt = null; pasted = 0;
        i += n;
        continue;
      }
      if (endAt === -1) {
        // keep what could be the start of the end marker
        let keep = 0;
        for (let k = Math.min(PASTE_END.length - 1, s.length - i); k > 0; k -= 1) if (PASTE_END.startsWith(s.slice(s.length - k))) { keep = k; break; }
        const body = pasteText(s.slice(i, s.length - keep));
        if (body) keys.push(key('paste', at, { text: body, paste: true }));
        pasted += Buffer.byteLength(s.slice(i, s.length - keep));
        pending = s.slice(s.length - keep);
        i = s.length;
        break;
      }
      const body = pasteText(s.slice(i, endAt));
      if (body) keys.push(key('paste', at, { text: body, paste: true }));
      paste = false; pasteAt = null; pasted = 0;
      i = endAt + PASTE_END.length;
      continue;
    }
    const c = s[i];
    if (c === ESC) {
      const r = parseEscape(s, i, at);
      if (r === null) { pending = s.slice(i); break; }
      keys.push(...r.keys);
      if (r.reply) replies.push(r.reply);
      if (r.paste) { paste = true; pasteAt = at; pasted = 0; }
      i = r.end;
      continue;
    }
    const code = s.codePointAt(i);
    const ch = String.fromCodePoint(code);
    const k = code < 0x20 || code === 0x7f ? controlKey(code, at) : (code >= 0x80 && code <= 0x9f ? null : charKey(ch, at));
    if (k) keys.push(k);
    i += ch.length;
  }
  // A sequence that never ends (no terminal sends one) is given up rather than kept growing.
  if (pending.length > MAX_PENDING && !paste) pending = '';
  // The wait for an unfinished sequence runs from when its ESC came. Inside a paste, an ESC is the start of the
  // end marker and waits with the paste.
  escAt = !paste && pending.startsWith(ESC) ? (state.text.startsWith(ESC) && escAt !== null && at - escAt < escapeMs ? escAt : at) : null;
  // Bursts: two or more characters in one chunk, or a key too soon after the one before.
  const typed = keys.filter((k) => !k.paste);
  const printable = typed.filter((k) => k.text && !k.escape).length;
  const soon = state.lastAt !== null && at - state.lastAt < BURST_MS;
  if (printable >= 2 || typed.length >= 2 || soon) for (const k of typed) k.burst = true;
  return { keys, replies, state: { bytes: rest, text: pending, paste, pasteAt, pasted, escAt, lastAt: keys.length ? at : state.lastAt } };
}

/**
 * Puts the terminal in raw mode with bracketed paste and focus reports on, and calls `onKey` for each key,
 * `onReply` for each reply to a question the program asked (cursor position, DECRPM — the screen's) and
 * `onFocus` when the window gains or loses focus. `stop()` turns all of it off again.
 * @param {{inp?:NodeJS.ReadStream, out?:NodeJS.WriteStream, now?:()=>number, onKey:(k:object)=>void,
 *          onReply?:(r:object)=>void, onFocus?:(focused:boolean)=>void, escapeMs?:number}} o
 */
export function startInput({ inp = process.stdin, out = process.stdout, now = Date.now, onKey, onReply = () => {}, onFocus = () => {}, escapeMs = ESCAPE_MS, pasteMs = PASTE_MS }) {
  let state = newDecoder();
  let timer = null;
  let stopped = false;
  const opts = { escapeMs, pasteMs };
  const deliver = (r) => {
    state = r.state;
    for (const reply of r.replies) {
      if (reply.kind === 'focus') onFocus(reply.focused); else onReply(reply);
    }
    for (const k of r.keys) onKey(k);
    clearTimeout(timer);
    // When the wait is over, an ESC still pending is the Escape key, and a paste still open is over: the timer
    // says so, whatever the clock reads.
    const due = state.paste ? state.pasteAt + pasteMs : state.escAt !== null ? state.escAt + escapeMs : null;
    timer = due !== null ? setTimeout(() => { if (!stopped) deliver(decode(state, '', Math.max(now(), due), opts)); }, Math.max(0, due - now()) + 1) : null;
  };
  const onData = (chunk) => { if (!stopped) deliver(decode(state, chunk, now(), opts)); };
  if (inp.isTTY && typeof inp.setRawMode === 'function') inp.setRawMode(true);
  inp.on('data', onData);
  inp.resume?.();
  if (out?.isTTY) out.write(`${ESC}[?2004h${ESC}[?1004h`);
  return {
    stop() {
      if (stopped) return Promise.resolve();
      stopped = true;
      clearTimeout(timer);
      inp.off('data', onData);
      if (inp.isTTY && typeof inp.setRawMode === 'function') inp.setRawMode(false);
      inp.pause?.();
      if (!out?.isTTY) return Promise.resolve();
      return new Promise((resolve) => { try { out.write(`${ESC}[?2004l${ESC}[?1004l`, () => resolve()); } catch { resolve(); } });
    },
  };
}
