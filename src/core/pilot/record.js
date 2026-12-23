// One line of the decision journal and the hash chain that binds an account's lines (D113).
//
// The tower is the one writer (src/store/pilotjournal.js); the hook never reads the journal, and nobody reads it as an
// order or a grant (D6). Each line carries the hash of the line before it: h = hash(prev + "\n" + the line without h and
// prev, as JSON with its keys sorted at every depth), and the first line's prev is 64 zeros. The hash is redact.js's
// SHA-256 of UTF-16 code units; the store may pass a faster one that gives the same digest. What the chain cannot keep:
// a file written over whole, its chain computed again, while the tower was not running — D92's kind of limit, taken at
// the same price.
//
// No line holds what a person or a session wrote. A text parameter is its head masked (mail addresses too), its length
// and the start of its hash (textParam); why.text is masked and cut to WHY_MAX. Both are masked whole and then cut: cut
// first, a secret across the cut leaves a piece the masking no longer knows. The tally counts rule ids, the code's
// words, numbers and milliseconds (tallyOf, S38, rule 7).
//
// Pure: no input or output, no clock. `at` is the caller's.
import { redact, sha256 } from '../redact.js';

/** The version of a line's shape. */
export const RECORD_V = 1;
/** The prev of an account's first line. */
export const GENESIS = '0'.repeat(64);
/** What a line records. All of them now: a kind added later would make earlier journals unreadable to this version. */
export const LINE_KINDS = Object.freeze(['act', 'shadow', 'ask', 'draft', 'gauge', 'direction', 'runtime', 'rest', 'sample', 'human', 'codex']);
/** Who a line is about, as the door named them: a body's own "by" is never read. */
export const ACTOR_KINDS = Object.freeze(['human', 'pilot', 'tower', 'session']);
/** What came of an action. A person's line has none: null. */
export const VERDICTS = Object.freeze(['apply', 'ask', 'draft', 'refuse', 'shadow']);
/** How much of why.text a line keeps, masked first. */
export const WHY_MAX = 600;
/** How much of a text parameter's head a line keeps, masked first. */
export const PARAM_HEAD = 120;
/**
 * How deep a line read from a file may nest, the line itself at 1, arrays and objects alike. A deeper one is no line
 * (readLine): written out for a page, it would run out of stack where the machine's stack ends, which differs by machine.
 */
export const LINE_DEPTH = 32;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** Whether a value nests arrays and objects deeper than `max`, walked without recursion: its own depth costs no stack. */
function deeperThan(value, max) {
  const stack = [[value, 1]];
  while (stack.length > 0) {
    const [v, depth] = stack.pop();
    if (depth > max) return true;
    for (const child of Array.isArray(v) ? v : Object.values(v)) if (child !== null && typeof child === 'object') stack.push([child, depth + 1]);
  }
  return false;
}
const isHigh = (unit) => unit >= 0xd800 && unit <= 0xdbff;
/** What JSON gives back of a value: a line is sealed as the file will give it back, and holds no piece of a longer string its caller still has (D109). */
const asJson = (value) => JSON.parse(JSON.stringify(value));

/** The first `max` characters of a text, never ending on half a surrogate pair. */
function cut(text, max) {
  if (text.length <= max) return text;
  return text.slice(0, max > 0 && isHigh(text.charCodeAt(max - 1)) ? max - 1 : max);
}
/** The text masked, mail addresses too, and then cut to `max` characters. */
const maskedHead = (text, max) => cut(redact(text, { emails: true }), max);

/**
 * A value as JSON with the keys of every object in sorted order, at every depth. Otherwise as JSON.stringify writes it:
 * an undefined member is left out, an undefined item is null, arrays keep their order.
 * @param {unknown} value @returns {string|undefined}
 */
export function canonicalJson(value) {
  const v = value !== null && typeof value === 'object' && typeof value.toJSON === 'function' ? value.toJSON() : value;
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map((item) => canonicalJson(item) ?? 'null').join(',')}]`;
  const parts = [];
  for (const key of Object.keys(v).sort()) {
    const text = canonicalJson(v[key]);
    if (text !== undefined) parts.push(`${JSON.stringify(key)}:${text}`);
  }
  return `{${parts.join(',')}}`;
}

/**
 * The hash a line should have: hash(prev + "\n" + the line without h and prev, canonicalJson'd).
 * @param {object} line @param {{hash?:(text:string)=>string}} [o] @returns {string}
 */
export function lineHash(line, { hash = sha256 } = {}) {
  const { h, prev, ...rest } = line;
  return hash(`${prev}\n${canonicalJson(rest)}`);
}

/**
 * A line's body, every field in place: what a line says before it is sealed. Fields left out are null, or empty, or
 * "no recommendation was shown". A kind, an actor or a verdict the shape does not have is the calling code's mistake.
 * @param {{kind:string, partition:string, actor:{kind:string, label?:string|null, runtime?:string|null},
 *   trigger?:{kind?:string, sessionId?:string|null, ref?:string|null}, situation?:{refs?:string[], facts?:object, gauge?:{level?:number, cls?:string}},
 *   choice?:{action?:string, params?:object}, impact?:{reversible?:boolean|null, sessions?:string[], spend?:unknown},
 *   verdict?:string|null, floor?:unknown, code?:string|null, why?:{quote?:unknown, directionRev?:number|null, text?:string|null},
 *   seen?:{recommendation?:boolean, followed?:boolean|null}, outcome?:unknown}} fields
 * @returns {object}
 */
export function lineBody({ kind, partition, actor, trigger, situation, choice, impact, verdict = null, floor = null, code = null, why = null, seen = null, outcome = null }) {
  if (!LINE_KINDS.includes(kind)) throw new TypeError(`a journal line's kind is one of ${LINE_KINDS.join(', ')}`);
  if (!ACTOR_KINDS.includes(actor?.kind)) throw new TypeError(`a journal line's actor is one of ${ACTOR_KINDS.join(', ')}`);
  if (verdict !== null && !VERDICTS.includes(verdict)) throw new TypeError(`a journal line's verdict is null or one of ${VERDICTS.join(', ')}`);
  return {
    partition: partition ?? null,
    actor: { kind: actor.kind, label: actor.label ?? null, runtime: actor.runtime ?? null },
    kind,
    trigger: { kind: trigger?.kind ?? null, sessionId: trigger?.sessionId ?? null, ref: trigger?.ref ?? null },
    situation: { refs: situation?.refs ?? [], facts: situation?.facts ?? {}, gauge: { level: situation?.gauge?.level ?? null, cls: situation?.gauge?.cls ?? null } },
    choice: { action: choice?.action ?? null, params: choice?.params ?? {} },
    verdict,
    floor,
    code,
    why: { quote: why?.quote ?? null, directionRev: why?.directionRev ?? null, text: why?.text ?? null },
    impact: { reversible: impact?.reversible ?? null, sessions: impact?.sessions ?? [], spend: impact?.spend ?? null },
    seen: { recommendation: seen?.recommendation ?? false, followed: seen?.followed ?? null },
    outcome,
  };
}

/**
 * What every line sealLine seals begins with, written as JSON: its first keys are v, then seq. A last line of a file that
 * begins otherwise was not begun by the tower (the store's cut of a write that stopped part-way, pilotjournal.js).
 */
export const LINE_OPENING = `{"v":${JSON.stringify(RECORD_V)},"seq":`;

/**
 * A line as it goes into the file: the body with why.text masked and cut to WHY_MAX, and v, seq, at, prev and h.
 * @param {object} body lineBody's, or what lineBody takes
 * @param {{seq:number, at:number, prev:string, hash?:(text:string)=>string}} o
 * @returns {object} the line
 */
export function sealLine(body, { seq, at, prev, hash = sha256 }) {
  if (!Number.isSafeInteger(seq) || !Number.isFinite(at) || typeof prev !== 'string') throw new TypeError('a journal line is sealed with an integer seq, a time and the hash before it');
  const b = lineBody(body);
  const text = typeof b.why.text === 'string' ? maskedHead(b.why.text, WHY_MAX) : null;
  const { v, seq: n, at: when, ...fields } = asJson({ v: RECORD_V, seq, at, ...b, why: { ...b.why, text } });
  const line = { v, seq: n, at: when, prev, h: '', ...fields };
  line.h = lineHash(line, { hash });
  return line;
}

/** A text as JSON gives it back, or null where it is no object. */
function parsed(text) {
  if (typeof text !== 'string') return null;
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** Whether the line carries its own hash. A line nested beyond what can be hashed does not. */
function carriesHash(line, hash) {
  try {
    return typeof line.h === 'string' && lineHash(line, { hash }) === line.h;
  } catch {
    return false;
  }
}

/**
 * A walk along a chain one line at a time, across the files it is kept in — the store reads them a piece at a time and
 * hands each line over, so no line is held. Each line is checked in order — read, seq, prev, h — and the first break is
 * named: the seq the broken line should have had, why, and the file it is in. Each line is hashed as it was read, so a
 * field a later version added breaks nothing, and a field added after sealing does. The first line of a file that skips
 * ahead is a break of its own, `missing`: the lines before it are gone, a file moved aside with them. A file that could
 * not be read is a break where its lines should start, `unreadable`. The head is the last line that reads, as written:
 * the next line follows the last line as written, whether the chain broke or not.
 * @param {{prev?:string, seq?:number, hash?:(text:string)=>string}} [o] where the walk starts: the line before it
 * @returns {{file:(name:string|null)=>void, lost:(name:string|null)=>void, take:(text:string)=>void,
 *   result:()=>{ok:boolean, head:{seq:number, h:string}|null, brokeAt:number|null, index:number|null,
 *   why:'parse'|'seq'|'prev'|'hash'|'missing'|'unreadable'|null, file:string|null, count:number}}}
 *   file: the lines that follow are a new file's, named so; lost: the file named could not be read; take: the next line;
 *   result: what the walk found. index is the broken line's place among the lines taken
 */
export function chainWalk({ prev = GENESIS, seq = 1, hash = sha256 } = {}) {
  let wantPrev = prev;
  let wantSeq = seq;
  let head = null;
  let broke = null;
  let count = 0;
  let name = null;
  let starts = false;              // the next line is the first of a file
  return {
    file(next) { name = next ?? null; starts = true; },
    lost(next) { if (!broke) broke = { brokeAt: wantSeq, index: null, why: 'unreadable', file: next ?? null }; },
    take(text) {
      const i = count;
      count += 1;
      const first = starts;
      starts = false;
      const line = parsed(text);
      if (line && Number.isSafeInteger(line.seq) && typeof line.h === 'string') head = { seq: line.seq, h: line.h };
      if (broke) return;
      const why = !line ? 'parse'
        : line.seq !== wantSeq ? (first && line.seq > wantSeq ? 'missing' : 'seq')
          : line.prev !== wantPrev ? 'prev' : !carriesHash(line, hash) ? 'hash' : null;
      if (why) {
        broke = { brokeAt: wantSeq, index: i, why, file: name };
        return;
      }
      wantSeq += 1;
      wantPrev = line.h;
    },
    result: () => ({ ok: broke === null, head, brokeAt: broke?.brokeAt ?? null, index: broke?.index ?? null, why: broke?.why ?? null, file: broke?.file ?? null, count }),
  };
}

/**
 * Checks one file's lines in order (chainWalk) and names the first break.
 * @param {string[]} texts the file's lines, without the empty piece after its last line break
 * @param {{prev?:string, seq?:number, hash?:(text:string)=>string}} [o] where the file goes on from: the last line of the file before it
 * @returns {{ok:boolean, head:{seq:number, h:string}|null, brokeAt:number|null, index:number|null, why:'parse'|'seq'|'prev'|'hash'|null, count:number}}
 *   brokeAt is the seq the broken line should have had; index is its place among `texts`
 */
export function verifyChain(texts, o = {}) {
  const walk = chainWalk(o);
  for (const text of texts) walk.take(text);
  const { ok, head, brokeAt, index, why, count } = walk.result();
  return { ok, head, brokeAt, index, why, count };
}

const str = (v) => (typeof v === 'string' ? v : null);
const int = (v) => (Number.isSafeInteger(v) ? v : null);
const num = (v) => (Number.isFinite(v) ? v : null);
const bool = (v) => (typeof v === 'boolean' ? v : null);
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
const objectOr = (v) => (isObject(v) ? v : {});
/** A field whose shape a later part of the autopilot gives (floor, quote, spend, outcome): as JSON gave it. */
const kept = (v) => (v === undefined ? null : v);

/**
 * A line from a file as its own fields and nothing else (desk.js's approvalFrom); why.text no longer than a sealed line
 * keeps it. A line whose kind, actor or verdict (null is one) this version does not know, whose seq is no integer, or
 * that nests deeper than LINE_DEPTH, is no line: null.
 * @param {unknown} value @returns {object|null}
 */
export function readLine(value) {
  if (!isObject(value) || !Number.isSafeInteger(value.seq) || !LINE_KINDS.includes(value.kind)) return null;
  if (deeperThan(value, LINE_DEPTH)) return null;
  if (!isObject(value.actor) || !ACTOR_KINDS.includes(value.actor.kind)) return null;
  const verdict = value.verdict ?? null;
  if (verdict !== null && !VERDICTS.includes(verdict)) return null;
  const trigger = objectOr(value.trigger);
  const situation = objectOr(value.situation);
  const gauge = objectOr(situation.gauge);
  const choice = objectOr(value.choice);
  const why = objectOr(value.why);
  const impact = objectOr(value.impact);
  const seen = objectOr(value.seen);
  return {
    v: int(value.v), seq: value.seq, at: num(value.at), prev: str(value.prev), h: str(value.h), partition: str(value.partition),
    actor: { kind: value.actor.kind, label: str(value.actor.label), runtime: str(value.actor.runtime) },
    kind: value.kind,
    trigger: { kind: str(trigger.kind), sessionId: str(trigger.sessionId), ref: str(trigger.ref) },
    situation: { refs: strings(situation.refs), facts: objectOr(situation.facts), gauge: { level: int(gauge.level), cls: str(gauge.cls) } },
    choice: { action: str(choice.action), params: objectOr(choice.params) },
    verdict, floor: kept(value.floor), code: str(value.code),
    why: { quote: kept(why.quote), directionRev: int(why.directionRev), text: typeof why.text === 'string' ? cut(why.text, WHY_MAX) : null },
    impact: { reversible: bool(impact.reversible), sessions: strings(impact.sessions), spend: kept(impact.spend) },
    seen: { recommendation: seen.recommendation === true, followed: bool(seen.followed) },
    outcome: kept(value.outcome),
  };
}

/**
 * A text as a line keeps it: its head masked (mail addresses too) and cut to `max`, never on half a surrogate pair; the
 * length of the text as written; the first 16 hex digits of its hash.
 * @param {string} text @param {{max?:number}} [o] @returns {{head:string, len:number, sha:string}}
 */
export function textParam(text, { max = PARAM_HEAD } = {}) {
  const t = typeof text === 'string' ? text : String(text ?? '');
  return { head: maskedHead(t, max), len: t.length, sha: sha256(t).slice(0, 16) };
}

/** The nearest-rank percentile of sorted numbers: the item at ceil(p·n) − 1. */
const rank = (sorted, p) => (sorted.length ? sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] : null);
/** One more under `key` — an own key even where it is "__proto__". */
function bump(map, key) {
  Object.defineProperty(map, key, { value: (Object.hasOwn(map, key) ? map[key] : 0) + 1, enumerable: true, writable: true, configurable: true });
}

/**
 * tallyOf's count, one line at a time: lines read a piece at a time from several files count as one list of them does.
 * Only the waits are held, as numbers.
 * @param {{since?:number, until?:number}} [o]
 * @returns {{add:(line:object) => void, result:() => ReturnType<typeof tallyOf>}}
 */
export function tallier({ since = -Infinity, until = Infinity } = {}) {
  const out = { lines: 0, human: 0, byAction: {}, byRule: {}, waited: { n: 0, p50: null, p90: null }, gauge: 0 };
  const waits = [];
  return {
    add(line) {
      if (!isObject(line) || typeof line.at !== 'number' || !(line.at >= since && line.at < until)) return;
      out.lines += 1;
      if (line.kind === 'gauge') out.gauge += 1;
      if (line.actor?.kind !== 'human') return;
      out.human += 1;
      const action = str(line.choice?.action);
      const facts = objectOr(line.situation?.facts);
      if (action !== null) {
        bump(out.byAction, action);
        const rule = str(facts.rule);
        if (rule !== null) {
          if (!Object.hasOwn(out.byRule, rule)) Object.defineProperty(out.byRule, rule, { value: {}, enumerable: true, writable: true, configurable: true });
          bump(out.byRule[rule], action);
        }
      }
      if (Number.isFinite(facts.waitedMs) && facts.waitedMs >= 0) waits.push(facts.waitedMs);
    },
    result() {
      const sorted = [...waits].sort((a, b) => a - b);
      return { ...out, waited: { n: sorted.length, p50: rank(sorted, 0.5), p90: rank(sorted, 0.9) } };
    },
  };
}

/**
 * What the lines whose `at` falls in [since, until) count to, content-free (S38, rule 7): the lines, people's lines,
 * people's lines by action, by rule × action where a rule decided what they answered, how long people took to decide
 * (situation.facts.waitedMs, nearest-rank p50 and p90), and the gauge lines.
 * @param {object[]} lines @param {{since?:number, until?:number}} [o]
 * @returns {{lines:number, human:number, byAction:Record<string,number>, byRule:Record<string,Record<string,number>>, waited:{n:number, p50:number|null, p90:number|null}, gauge:number}}
 */
export function tallyOf(lines, o = {}) {
  const tally = tallier(o);
  for (const line of lines) tally.add(line);
  return tally.result();
}
