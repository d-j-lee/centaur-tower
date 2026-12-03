// The page's keys, read the same way whatever input method is on. With a Korean IME, a key press reaches the page as
// `key: 'Process'` (keyCode 229) while the IME composes, or as the jamo it typed ("ㅓ" for the J key); a shortcut that
// read `e.key` alone would do nothing for a human typing in Korean. keyOf() gives the Latin key the human pressed.
// None of the page's keys decides anything: approvals are decided with the pointer, after the band has settled (D19).

/** The 2-beolsik (두벌식) layout: each jamo and the Latin key it sits on (as src/cli/tty/input.js reads a terminal). */
export const JAMO_LATIN = Object.freeze({
  ㅂ: 'q', ㅈ: 'w', ㄷ: 'e', ㄱ: 'r', ㅅ: 't', ㅛ: 'y', ㅕ: 'u', ㅑ: 'i', ㅐ: 'o', ㅔ: 'p',
  ㅁ: 'a', ㄴ: 's', ㅇ: 'd', ㄹ: 'f', ㅎ: 'g', ㅗ: 'h', ㅓ: 'j', ㅏ: 'k', ㅣ: 'l',
  ㅋ: 'z', ㅌ: 'x', ㅊ: 'c', ㅍ: 'v', ㅠ: 'b', ㅜ: 'n', ㅡ: 'm',
  ㅃ: 'Q', ㅉ: 'W', ㄸ: 'E', ㄲ: 'R', ㅆ: 'T', ㅒ: 'O', ㅖ: 'P',
});

/** Keys by their physical code (US layout), unshifted and shifted: what a key press under an IME still says. */
const CODES = {
  Backquote: ['`', '~'], Minus: ['-', '_'], Equal: ['=', '+'], BracketLeft: ['[', '{'], BracketRight: [']', '}'],
  Backslash: ['\\', '|'], IntlBackslash: ['\\', '|'], IntlWon: ['\\', '|'], Semicolon: [';', ':'], Quote: ["'", '"'],
  Comma: [',', '<'], Period: ['.', '>'], Slash: ['/', '?'], Space: [' ', ' '],
  Digit1: ['1', '!'], Digit2: ['2', '@'], Digit3: ['3', '#'], Digit4: ['4', '$'], Digit5: ['5', '%'],
  Digit6: ['6', '^'], Digit7: ['7', '&'], Digit8: ['8', '*'], Digit9: ['9', '('], Digit0: ['0', ')'],
  Numpad1: ['1', '1'], Numpad2: ['2', '2'], Numpad3: ['3', '3'], Numpad4: ['4', '4'], Numpad5: ['5', '5'], Numpad6: ['6', '6'],
};
/** Codes that name a key with no character: the page reads them by the name `e.key` would have had. */
const NAMED = new Set(['Escape', 'Enter', 'Tab', 'Backspace', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);

/** The key a code names, shifted or not; '' when it names none the page reads. */
export function keyOfCode(code, shift = false) {
  const c = String(code ?? '');
  const letter = /^Key([A-Z])$/.exec(c);
  if (letter) return shift ? letter[1] : letter[1].toLowerCase();
  if (Object.hasOwn(CODES, c)) return CODES[c][shift ? 1 : 0];
  if (NAMED.has(c)) return c;
  return '';
}

/**
 * The key a keydown means for the page's shortcuts: `e.key`; the physical key (`e.code`) while an IME composes
 * (`key: 'Process'` or keyCode 229); the Latin key under a lone jamo, upper case with Shift (most jamo have no shifted
 * form of their own, so Shift+J still types ㅓ: the human pressed J).
 * @param {{key?:string, code?:string, keyCode?:number, shiftKey?:boolean}} e
 * @returns {string}
 */
export function keyOf(e) {
  const key = typeof e?.key === 'string' ? e.key : '';
  if (key === 'Process' || e?.keyCode === 229 || key === 'Unidentified' || key === '') return keyOfCode(e?.code, e?.shiftKey === true) || key;
  if (Object.hasOwn(JAMO_LATIN, key)) return e?.shiftKey === true ? JAMO_LATIN[key].toUpperCase() : JAMO_LATIN[key];
  return key;
}
