// The release guard for words the human queued for the end of a turn (D35).
//
// A turn-end item goes out at a `Stop` as the session's next prompt. That is the human speaking while
// they are not looking, so it goes only when nothing says the human would have spoken differently:
// the turn did not end on a question to them, no approval of theirs was refused or left undecided at the
// tower since they last prompted, and not more than `directives.chain` such items went out since
// that prompt. Claude Code's own cap of eight consecutive `Stop` blocks resets on every tool call
// (GROUND-TRUTH §3), so it bounds nothing: the chain is counted here.
//
// Pure: the hook computes endsOnQuestion() from its input and sends the tower only the boolean (the
// message itself never leaves the hook, CLAUDE.md rule 7); the tower feeds releaseFor() with what
// its desk and index know.

/**
 * Why a turn-end item is held: the reasons a human lifts with "release" first, then the ones only policy or a new
 * prompt lift. `unknown_end`: the hook could not say how the turn ended (no last message in its input). `passed`: every
 * request withdrawn since was one the gate stepped aside from because nobody watched (gate.whenUnwatched "pass"), so
 * Claude Code's own rules asked or ran it; `withdrawn` says one went back to the terminal. `stopped`: the turn was
 * stopped since the human last prompted — a stop from the tower that a hook took, or Esc (D85).
 */
export const HELD_WHY = ['question', 'unknown_end', 'denied', 'withdrawn', 'passed', 'stopped', 'chain', 'off'];
/** Holds that lift by themselves: a spent chain at the next human prompt, `off` when the policy changes. */
export const SELF_LIFTING = new Set(['chain', 'off']);

// The question marks people and models write: ASCII and full-width, the small form, the Arabic one, the doubled and
// mixed ones, the interrobang, and the two emoji.
const MARKS = new Set(['?', '？', '﹖', '؟', '⁇', '⁈', '⁉', '‽', '❓', '❔']);
const ANY_MARK = /[?？﹖؟⁇⁈⁉‽❓❔]/;
// How much may still be said in prose after the last question mark with the turn ending on it: a sign-off ("Let me
// know."), an answer hint or plain-line options under it, an emoticon, a sentence or two about the question. Counted in
// letters and digits, so spaces, punctuation and emoji count for nothing: about three English sentences, fifty words.
// What a question to the human looks like and what a question answered in the next few words looks like can only be
// told apart by meaning; both are read as a question, which holds a prompt and never sends one.
const AFTER_QUESTION = 240;
const LETTER = /[\p{L}\p{N}]/gu;
// A web address. A question mark inside one with more of the address after it starts the query: it is not a question.
const WEB = /\b(?:https?|ftp|file):\/\/[^\s<>`]*/g;
const QUERY = /[?？](?=[^\s)\]}>"'”’.,;:!?？*_~])/g;
// A question mark named in quotes ('"?"를 받고서야') is mentioned, not asked.
const MENTION = /(["'“‘「『])[?？](["'”’」』])/g;
// A line that opens or closes a fenced code block.
const FENCE = /^[ \t]*(`{3,}|~{3,})/;
// What is said along with what came before, never after it: list items, tables, rules, headings, comments and tags, a
// lone link, a labelled line ("Options:", "A: does X", "Tests: 12 passed."), a lead in bold or italics.
// A marker is a bullet; a number (ASCII or full-width, up to nine digits) or one letter followed by "." or ")"; the same
// in brackets — (1), (a), (가), [1], （１） —; or an enclosed one: ①, ⑴, ⒜, ⓐ, ㈎, ㉮.
const MARK = '(?:[0-9０-９]{1,9}|[A-Za-z가나다라마바사아자차카타파하])';
const ITEM = new RegExp(`^[ \\t]*(?:[-*+•·]|${MARK}[.)．）]|[(（\\[]${MARK}[)）\\]][.．]?|[①-⑳⑴-⒇⒜-⒵ⓐ-ⓩ㈀-㈛㉠-㉻])[ \\t]+\\S`, 'u');
const TABLE = /^[ \t]*\|/;
// A table's delimiter row ("--- | ---", "|:-|-:|"), read with its spaces taken out so no two runs of them can trade
// characters (linear): the line above it is the table's header.
const DELIMITER = /^\|?:?-+:?(?:\|:?-+:?)*\|?$/;
const SPACES = /[ \t]+/g;
// A heading's underline ("===", "---" right under a paragraph): the paragraph above it is the heading.
const UNDERLINE = /^[ \t]{0,3}(?:=+|-+)[ \t]*$/;
const RULE = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const HEADING = /^[ \t]{0,3}#{1,6}(?:[ \t]|$)/;
const TAG = /^[ \t]*<(?:!--|\/?[A-Za-z])/;
const LINK = /^[ \t]*!?\[[^\]]*\]\([^)\s]*\)[ \t]*$/;
const URL = /^[ \t]*<?https?:\/\/\S*$/;
const LABEL = /^[ \t]*[^\s:：][^:：]{0,39}[:：](?:[ \t]|$)/u;
const LEAD = /^[ \t]*[*_]{1,2}\S/;
const WORDS = /[\p{L}\p{N}]/u;
const QUOTE = /^[ \t]*(?:>[ \t]?)+/;
const INDENTED = /^(?: {4}|\t)/;
const INLINE_CODE = /`[^`\n]*`/g;

/** The letters and digits in `s` from index `from` on, counted only until there are more than `cap`. */
function letters(s, from, cap) {
  LETTER.lastIndex = from;
  let n = 0;
  while (n <= cap && LETTER.exec(s) !== null) n += 1;
  return n;
}

/**
 * Where the last question mark said in a line ends, in the line as read (text in backticks is code and a web address's
 * query is part of the address, neither is speech), or null when the line asks nothing. Linear in the line.
 * @returns {{text:string, at:number}|null}
 */
function lastQuestion(line) {
  if (!ANY_MARK.test(line)) return null;
  const text = line.replace(INLINE_CODE, '``').replace(MENTION, '$1$2').replace(WEB, (address) => address.replace(QUERY, '/'));
  for (let i = text.length - 1; i >= 0; i -= 1) if (MARKS.has(text[i])) return { text, at: i + 1 };
  return null;
}

/** The last character of a line that is not a space, or ''. */
function lastChar(line) {
  for (let i = line.length; i > 0; i -= 1) if (!/\s/.test(line[i - 1])) return line[i - 1];
  return '';
}

/**
 * Whether the assistant's last message ends on a question to the human: a question mark (`?`, `？` and the others in
 * MARKS) was said outside code, and what was said after the last one in top-level plain prose is short — at most
 * AFTER_QUESTION letters and digits, so a sign-off, an answer hint, plain-line options, an emoticon or a sentence or two
 * about the question leave it the end. Only top-level plain prose counts as said after the question; nothing else does,
 * however long: list items at any depth (the question's own sub-items and the later items of its list too) and their
 * continuations, lazy or indented; tables (a pipe-less one's header too); headings (an underlined one's paragraph too)
 * with whatever stands under one after the question; code; quoted lines and their lazy continuations; rules, links, tags
 * and the paragraph a tag opens; a line that introduces what follows (ending in ':' or '：'); a paragraph led by a
 * label, bold or italics. A question mark inside code, inside a web address's query or named in quotes ('"?"') does not
 * count; one in an item, a heading or a quote does. Conservative by design: a false "question" only holds a prompt. Not
 * seen: a question asked without a question mark, and one followed by more top-level plain prose than that. One pass,
 * linear in the message.
 * @param {unknown} lastAssistantMessage the `Stop` input's `last_assistant_message`
 * @returns {boolean}
 */
export function endsOnQuestion(lastAssistantMessage) {
  if (typeof lastAssistantMessage !== 'string') return false;
  let asked = false;      // a question mark was said
  let after = 0;          // letters and digits said in top-level plain prose since the last one (counted until past the limit)
  let run = 0;            // ... of them in the prose lines just above, which an underline or a delimiter row takes back
  let runFrom = false;    // whether the message ended on a question before those lines
  let prose = false;      // the line before was top-level plain prose
  let fence = null;
  let list = false;       // inside a list: indented lines continue its items
  let item = false;       // the line before was an item or its continuation: an unindented line runs on (lazy)
  let quote = false;      // the line before was quoted: an unmarked line runs on in the quote (lazy)
  let attached = false;   // this paragraph opened with a label, a lead, a table row or a tag: its other lines go with it
  let section = false;    // a heading came while the message ended on a question: what stands under it are the options
  let blank = true;       // the line before was blank (or there was none)
  let code = false;       // the line before was indented code
  const ending = () => asked && after <= AFTER_QUESTION;
  for (const raw of lastAssistantMessage.replace(/\r\n?/g, '\n').split('\n')) {
    const mark = FENCE.exec(raw);
    if (fence !== null) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length) fence = null;
      blank = false; code = false; item = false; quote = false; prose = false;
      continue;
    }
    if (mark) { fence = mark[1]; blank = false; code = false; item = false; quote = false; prose = false; attached = false; continue; }
    if (!raw.trim()) { blank = true; item = false; quote = false; prose = false; attached = false; continue; }
    if (INDENTED.test(raw) && !list && (blank || code)) { blank = false; code = true; prose = false; continue; }
    const quoted = QUOTE.exec(raw);
    const line = quoted ? raw.slice(quoted[0].length) : raw;
    const isItem = ITEM.test(line);
    const runsOn = !isItem && (item || (list && /^[ \t]/.test(line)));
    if (!isItem && !runsOn && blank) list = false;
    // An underline or a delimiter row right under prose makes that prose a heading or a table's header: take it back.
    if (prose && UNDERLINE.test(line)) { after -= run; run = 0; section = runFrom; }
    else if (prose && line.includes('|') && DELIMITER.test(line.replace(SPACES, ''))) { after -= run; run = 0; attached = true; }
    const heading = HEADING.test(line);
    if (heading) section = ending();
    // Top-level plain prose: the only thing said after what came before rather than along with it.
    const wasProse = prose;
    prose = false;
    if (!(quoted || quote || isItem || runsOn || heading || attached || section || RULE.test(line) || LINK.test(line)
      || URL.test(line) || !WORDS.test(line))) {
      if (LABEL.test(line) || LEAD.test(line) || TABLE.test(line) || TAG.test(line)) attached = true;
      else prose = lastChar(line) !== ':' && lastChar(line) !== '：';
    }
    if (prose && !wasProse) { run = 0; runFrom = ending(); }
    const q = lastQuestion(line);
    if (q) { asked = true; after = prose ? letters(q.text, q.at, AFTER_QUESTION) : 0; run = after; }
    else if (prose && ending()) { const n = letters(line, 0, AFTER_QUESTION - after); after += n; run += n; }
    if (isItem) list = true;
    item = isItem || runsOn;
    quote = quoted !== null || quote;
    blank = false; code = false;
  }
  return ending();
}

const whole = (n) => typeof n === 'number' && Number.isInteger(n) && n >= 0;

/**
 * Whether the first turn-end item may go out now. Nothing lifts a hold here: an item the human released is checked
 * again like any other at the next turn end. In this order: off, chain, stopped, question, unknown end, denied, withdrawn.
 * @param {{chain?:number, chainUsed?:number, stoppedSince?:boolean, endsOnQuestion?:boolean|null, deniedSince?:boolean, withdrawnSince?:boolean, passedOnly?:boolean}} [facts]
 *   chain: policy `directives.chain` (0 = turn-end delivery off); chainUsed: turn-end items claimed since the
 *   human's last prompt; stoppedSince: only `true` holds — the turn was stopped since that prompt (a stop a hook took, a
 *   request the stop settled, or Esc: Desk.turnFacts), so the session does not go on until the human speaks (D85);
 *   endsOnQuestion: `true` a question, `false` not one, anything else not known (`unknown_end`); deniedSince and
 *   withdrawnSince: only `false` says "no", anything else holds; passedOnly: only `true` words a withdrawal hold as
 *   `passed` (every withdrawal since was the gate stepping aside), never lifts one
 * @returns {{ok:true} | {ok:false, why:'off'|'chain'|'stopped'|'question'|'unknown_end'|'denied'|'withdrawn'|'passed'}}
 */
export function releaseFor({ chain, chainUsed, stoppedSince, endsOnQuestion: question, deniedSince, withdrawnSince, passedOnly } = {}) {
  if (!whole(chain) || chain === 0) return { ok: false, why: 'off' };
  if (!whole(chainUsed) || chainUsed >= chain) return { ok: false, why: 'chain' };
  if (stoppedSince === true) return { ok: false, why: 'stopped' };
  if (question === true) return { ok: false, why: 'question' };
  if (question !== false) return { ok: false, why: 'unknown_end' };
  if (deniedSince !== false) return { ok: false, why: 'denied' };
  if (withdrawnSince !== false) return { ok: false, why: passedOnly === true ? 'passed' : 'withdrawn' };
  return { ok: true };
}
