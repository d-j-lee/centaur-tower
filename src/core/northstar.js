// The north star a session falls back on when the human has pinned none (D18): the first thing the human asked of
// it that says what the work is. Not a slash command, not a word to carry on, not a mark of impatience — "?", "ok",
// "계속" say nothing about the work. The hook and the index read it alike.
import { clip } from './text.js';

/** How much of the session's own first request is put back into it: the tower and the hook cut it alike. */
export const NORTH_STAR_KEEP = 1500;
/** A first request's words as they are re-injected (a big paste is cut, not carried every few prompts). */
export const reinjected = (text) => clip(String(text ?? '').trim(), NORTH_STAR_KEEP);

/** Letters and digits a prompt must hold to say what the work is. A Hangul syllable is one letter. */
const MIN_WORDISH = 8;
const WORDISH = /[\p{L}\p{N}]/gu;
/** A prompt that only says "go on" (English or Korean), whatever punctuation follows. */
const CONTINUE = /^(?:(?:please\s+)?(?:continue|go on|go ahead|keep going|carry on|proceed|resume|next|yes|yep|ok(?:ay)?|sure|do it|sounds good|lgtm)|계속(?:\s*(?:해|해줘|해 줘|하자|진행(?:해|해줘|해 줘)?))?|진행(?:해|해줘|해 줘|하자)?|이어서(?:\s*(?:해|해줘|해 줘|진행(?:해|해줘)?))?|좋아|응|네|그래|ㅇㅇ|ㄱㄱ|고고)[\s.!?。！？~…]*$/iu;

const isText = (v) => typeof v === 'string';

/** Does this prompt say what the work is? */
export function statesWork(text) {
  if (!isText(text)) return false;
  const t = text.trim();
  if (!t || t.startsWith('/')) return false;                     // a slash command ("/review src", "/compact")
  if (CONTINUE.test(t)) return false;
  let n = 0;
  for (const _ of t.matchAll(WORDISH)) if (++n >= MIN_WORDISH) return true;
  return false;
}

/**
 * The first of the human's prompts that states the work: not typed mid-turn (a steer), not a slash command, not a
 * word to carry on, and holding at least 8 letters or digits.
 * @param {{text:string, queued?:boolean}[]} intents the session's intent ledger (src/core/session.js), oldest first
 * @returns {object|null} that intent, or null when none states the work
 */
export function northStarOf(intents) {
  if (!Array.isArray(intents)) return null;
  for (const intent of intents) if (intent && !intent.queued && statesWork(intent.text)) return intent;
  return null;
}

/**
 * Whether a transcript's first request is not the session's, watched record by record (normalized records, oldest
 * first): the file starts mid-chain — the first record that carries the chain (`uuid`) names a `parent`, which the file
 * cannot hold before it — and a compaction comes before any prompt of the human's. The session model's `headLost`
 * (src/core/session.js) says the same of the whole file; the hook, reading only as far as the first work prompt, says it
 * with this. Measured once (GROUND-TRUTH §2).
 * @returns {{see:(rec:object)=>void, readonly lost:boolean}}
 */
export function watchHead() {
  let head = null;                 // 'orphan' | 'root', from the first record that carries the chain
  let prompted = false;
  let lost = false;
  return {
    see(rec) {
      if (!rec || typeof rec !== 'object') return;
      if (head === null && typeof rec.uuid === 'string') head = typeof rec.parent === 'string' ? 'orphan' : 'root';
      if (rec.kind === 'prompt' && rec.human) prompted = true;
      else if (rec.kind === 'compact' && head === 'orphan' && !prompted) lost = true;
    },
    get lost() { return lost; },
  };
}
