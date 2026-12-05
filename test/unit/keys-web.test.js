// The page's keys under every input method (web/js/keys.js): a shortcut reads keyOf(e), never e.key alone, so a
// human typing in Korean moves the rack with j and k like anyone else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { keyOf, keyOfCode, JAMO_LATIN } from '../../web/js/keys.js';
import { JAMO_LATIN as TERMINAL_JAMO } from '../../src/cli/tty/input.js';

test('keyOf: the table — plain keys, an IME composing, a lone jamo, shift', () => {
  const rows = [
    [{ key: 'j', code: 'KeyJ' }, 'j'],
    [{ key: 'Process', code: 'KeyJ', keyCode: 229 }, 'j'],
    [{ key: 'Process', code: 'KeyK' }, 'k'],
    [{ key: 'x', code: 'KeyJ', keyCode: 229 }, 'j'],
    [{ key: 'ㅓ', code: 'KeyJ' }, 'j'],
    [{ key: 'ㅏ', code: 'KeyK' }, 'k'],
    [{ key: 'ㅗ', code: 'KeyH' }, 'h'],
    [{ key: 'ㅇ', code: 'KeyD' }, 'd'],
    [{ key: '?', code: 'Slash', shiftKey: true }, '?'],
    [{ key: 'Process', code: 'Slash', shiftKey: true, keyCode: 229 }, '?'],
    [{ key: 'Process', code: 'Slash', keyCode: 229 }, '/'],
    [{ key: 'Process', code: 'KeyD', shiftKey: true, keyCode: 229 }, 'D'],
    [{ key: 'Process', code: 'KeyO', shiftKey: true, keyCode: 229 }, 'O'],
    [{ key: 'ㅒ', code: 'KeyO', shiftKey: true }, 'O'],
    // Shift on a jamo with no shifted form of its own: the IME types the same jamo, and the human pressed Shift+J.
    [{ key: 'ㅓ', code: 'KeyJ', shiftKey: true }, 'J'],
    [{ key: 'ㅇ', code: 'KeyD', shiftKey: true }, 'D'],
    [{ key: 'ㅗ', code: 'KeyH', shiftKey: true }, 'H'],
    [{ key: 'ㅃ', code: 'KeyQ', shiftKey: true }, 'Q'],
    [{ key: 'ㅂ', code: 'KeyQ', shiftKey: true }, 'Q'],
    [{ key: 'J', code: 'KeyJ', shiftKey: true }, 'J'],
    [{ key: 'Process', code: 'BracketLeft', keyCode: 229 }, '['],
    [{ key: 'Process', code: 'BracketLeft', shiftKey: true, keyCode: 229 }, '{'],
    [{ key: 'Process', code: 'Backslash', keyCode: 229 }, '\\'],
    [{ key: 'Process', code: 'Digit3', keyCode: 229 }, '3'],
    [{ key: 'Process', code: 'Escape', keyCode: 229 }, 'Escape'],
    [{ key: 'Escape', code: 'Escape' }, 'Escape'],
    [{ key: '\\', code: 'Backslash' }, '\\'],
    [{ key: 'Process', code: 'F13', keyCode: 229 }, 'Process'],
    [{}, ''],
    [null, ''],
  ];
  for (const [e, want] of rows) assert.equal(keyOf(e), want, JSON.stringify(e));
});

test('keyOfCode: letters, digits, punctuation and named keys; nothing else', () => {
  assert.deepEqual(['KeyA', 'KeyZ', 'Digit1', 'Comma', 'Enter', 'ArrowDown', 'ShiftLeft', 'Fn', ''].map((c) => keyOfCode(c)), ['a', 'z', '1', ',', 'Enter', 'ArrowDown', '', '', '']);
  assert.equal(keyOfCode('KeyJ', true), 'J');
});

test('the page reads jamo as the terminal does', () => {
  assert.deepEqual(JAMO_LATIN, TERMINAL_JAMO);
});
