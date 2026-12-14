// The status line's one-line face (D99): `centaur statusline --face` puts a session's face before its line, the face of
// the character the tower's glance writer read for it from its whole overview row with the page's own rules
// (src/cli/tower.js glanceFaces, D46: the same character as on the page). This module only picks that character's face
// from dj's one-line faces, web/dj/terminal/faces.json (scripts/dj-sync.js brings it, never edited here). It reads
// nothing else and decides nothing: the glance gives the character, and a face is a decoration (D44, D78: no colour).
// Whatever is missing or broken gives no face, and the line goes out without one.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cells } from './term.js';
import { STATE_GLYPH, WAKE_GLYPH, wakeGlyph } from '../../web/js/words.js';

/** dj's one-line faces, beside the page. */
export const TERMINAL_FACES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'dj', 'terminal', 'faces.json');
/** The most characters a face may have: the status line is the prompt's own row. */
const MAX_CHARS = 12;
/**
 * The glyphs that already say something in the tower's terminals — ✓ a check passed or a request was allowed, ● at work,
 * ⚑ waiting for you, ↻ ⚙ ✉ a wake — and every glyph the words give a state or a wake, the tower's own wake (⇢) among
 * them. A face that holds one would read as that word in front of the line (dj's review face ends in ✓), so it is not
 * printed.
 */
export const TOWER_GLYPHS = new Set(['✓', '✗', '●', '⚑', '◆', '○', '△', '⊘', '✕', '✎', '!', '↻', '⚙', '✉', ...Object.values(STATE_GLYPH), ...Object.values(WAKE_GLYPH), wakeGlyph('tower')]);
/** A control, format, line or paragraph separator character: nothing a face should make a terminal do. */
const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/**
 * A face as the status line may print it: a string of 1 to 12 characters, with no control or format character, every
 * character one cell wide (dj promises narrow letters; a wide or zero-width one would push the line), and none of the
 * tower's own glyphs. Anything else is null.
 * @param {unknown} face @returns {string|null}
 */
export function faceText(face) {
  if (typeof face !== 'string') return null;
  const chars = [...face];
  if (!chars.length || chars.length > MAX_CHARS || CONTROL.test(face)) return null;
  if (cells(face) !== chars.length || chars.some((ch) => cells(ch) !== 1)) return null;
  return chars.some((ch) => TOWER_GLYPHS.has(ch)) ? null : face;
}

/**
 * The faces of dj's characters, read once: a function from a character's id (the glance entry's `face.character`) to its
 * face (faceText), or null for a character with none that may be printed. Null when the file is missing, does not read
 * or holds no face that may be printed.
 * @param {{file?:string, read?:(file:string)=>string}} [o]
 * @returns {((character:unknown) => string|null) | null}
 */
export function termFaces({ file = TERMINAL_FACES, read = (p) => fs.readFileSync(p, 'utf8') } = {}) {
  let faces;
  try { faces = JSON.parse(read(file))?.faces; } catch { return null; }
  if (!faces || typeof faces !== 'object' || Array.isArray(faces)) return null;
  const known = new Map();
  for (const [id, f] of Object.entries(faces)) {
    const text = f && typeof f === 'object' ? faceText(f.face) : null;
    if (text) known.set(id, text);
  }
  if (!known.size) return null;
  return (character) => (typeof character === 'string' ? known.get(character) ?? null : null);
}
