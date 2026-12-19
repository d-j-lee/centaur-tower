// The north star a session shows when the human has pinned none (D18, D46): the first thing the human asked of it that
// says what the work is. Not a slash command, not a word to carry on, not a mark of impatience — "?", "ok", "계속" say
// nothing about the work. The index reads it, and the deck, the approval card, the digest and the watch show it; it is
// never put back into the session (D_NEW_northstar: only a goal the human pinned goes in).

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

/** Slash commands that never reach the model. Others are detected by the local output record that follows them (slashAfter). */
const LOCAL_COMMANDS = new Set(['/model', '/clear', '/help', '/config', '/cost', '/status', '/login', '/logout', '/rename', '/export', '/permissions', '/hooks', '/mcp', '/memory', '/context', '/usage', '/fast', '/effort', '/theme', '/plugin', '/agents', '/resume', '/doctor', '/exit', '/quit', '/vim', '/statusline', '/terminal-setup']);

/**
 * Whether a prompt record (normalized) is a slash command that never reached the model, as the record itself says: a
 * wrapper written as local (rowSource "local", 2.1.337: normalize's `local`), whatever its name, or a command that always
 * runs locally. Not the human's request: the session model drops it from the request ledger.
 */
export function runsLocally(rec) {
  return typeof rec?.command === 'string' && rec.command !== '' && (rec.local === true || LOCAL_COMMANDS.has(rec.command.split(/\s/)[0]));
}

/**
 * What a record (normalized) says of the slash command before it whose fate is not known yet: 'local' — it is that
 * command's local output (the local_command record, or a meta record written as local output), so the command never
 * reached the model; 'sent' — the conversation went on past it (another prompt, or anything but an attachment, an
 * auxiliary record or a PR link), so it stands as the human's prompt; null — nothing yet (a prompt typed mid-turn neither).
 * The session model (src/core/session.js) reads a slash command by this one rule.
 * @returns {'local'|'sent'|null}
 */
export function slashAfter(rec) {
  if (!rec || typeof rec !== 'object') return null;
  if (rec.kind === 'local_command' || (rec.kind === 'meta' && rec.local === true)) return 'local';
  if (rec.kind === 'prompt') return rec.queued === true ? null : 'sent';
  return rec.kind === 'attachment' || rec.kind === 'aux' || rec.kind === 'pr_link' ? null : 'sent';
}
