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
 * The north star an approval card shows under its buttons (D81), with where it came from: the human's pin, unless it is
 * one read from disk that they have not confirmed in this run (it may have been planted while no tower ran, D6); else
 * the first prompt that states the work (northStarOf), unless the session is headless — its prompts came from
 * `claude -p`, written by a script or by another session (D63); else none. A confirmed pin is the human's word on any
 * session. Pure: the index cuts and masks the text as it does the row's north star.
 * @param {{pin?:{text:string, confirmed?:boolean}|null, intents?:object[], headless?:boolean}} [s]
 * @returns {{text:string, source:'human'|'first-prompt'}|null}
 */
export function cardNorthStar({ pin = null, intents = [], headless = false } = {}) {
  if (pin && isText(pin.text) && pin.text && pin.confirmed !== false) return { text: pin.text, source: 'human' };
  if (headless === true) return null;
  const first = northStarOf(intents);
  return first ? { text: first.text, source: 'first-prompt' } : null;
}

/** Slash commands that never reach the model. Others are detected by the local output record that follows them (slashAfter). */
const LOCAL_COMMANDS = new Set(['/model', '/clear', '/help', '/config', '/cost', '/status', '/login', '/logout', '/rename', '/export', '/permissions', '/hooks', '/mcp', '/memory', '/context', '/usage', '/fast', '/effort', '/theme', '/plugin', '/agents', '/resume', '/doctor', '/exit', '/quit', '/vim', '/statusline', '/terminal-setup']);

/**
 * Whether a prompt record (normalized) is a slash command that never reached the model, as the record itself says: a
 * wrapper written as local (rowSource "local", 2.1.337: normalize's `local`), whatever its name, or a command that always
 * runs locally. Not the human's request: the session model drops it from the request ledger, and watchHead does not count it.
 */
export function runsLocally(rec) {
  return typeof rec?.command === 'string' && rec.command !== '' && (rec.local === true || LOCAL_COMMANDS.has(rec.command.split(/\s/)[0]));
}

/**
 * What a record (normalized) says of the slash command before it whose fate is not known yet: 'local' — it is that
 * command's local output (the local_command record, or a meta record written as local output), so the command never
 * reached the model; 'sent' — the conversation went on past it (another prompt, or anything but an attachment, an
 * auxiliary record or a PR link), so it stands as the human's prompt; null — nothing yet (a prompt typed mid-turn neither).
 * The session model (src/core/session.js) and the hook's watchHead read a slash command by this one rule.
 * @returns {'local'|'sent'|null}
 */
export function slashAfter(rec) {
  if (!rec || typeof rec !== 'object') return null;
  if (rec.kind === 'local_command' || (rec.kind === 'meta' && rec.local === true)) return 'local';
  if (rec.kind === 'prompt') return rec.queued === true ? null : 'sent';
  return rec.kind === 'attachment' || rec.kind === 'aux' || rec.kind === 'pr_link' ? null : 'sent';
}

/**
 * Whether a transcript's first request is not the session's, watched record by record (normalized records, oldest
 * first): the file starts mid-chain — the first record that carries the chain (`uuid`) names a `parent`, which the file
 * cannot hold before it — and a compaction comes before any prompt of the human's. A slash command that never reached
 * the model is no prompt (runsLocally, slashAfter): the one rule by which the session model's `headLost`
 * (src/core/session.js) says the same of the whole file; the hook, reading only as far as the first work prompt, says it
 * with this. Measured once (GROUND-TRUTH §2).
 * @returns {{see:(rec:object)=>void, readonly lost:boolean}}
 */
export function watchHead() {
  let head = null;                 // 'orphan' | 'root', from the first record that carries the chain
  let prompted = false;
  let slash = false;               // the human's slash command, until a record after it says whether it ran locally
  let lost = false;
  return {
    see(rec) {
      if (!rec || typeof rec !== 'object') return;
      if (head === null && typeof rec.uuid === 'string') head = typeof rec.parent === 'string' ? 'orphan' : 'root';
      if (slash) {
        const after = slashAfter(rec);
        if (after) { prompted ||= after === 'sent'; slash = false; }
      }
      if (rec.kind === 'prompt' && rec.human) {
        // A prompt typed mid-turn is a request whatever it says; a slash command waits for what follows it.
        if (!rec.command || rec.queued === true) prompted = true;
        else if (!runsLocally(rec)) slash = true;
      } else if (rec.kind === 'compact' && head === 'orphan' && !prompted) lost = true;
    },
    get lost() { return lost; },
  };
}
