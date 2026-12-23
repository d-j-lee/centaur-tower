import test from 'node:test';
import assert from 'node:assert/strict';
import { T0, growth } from '../helpers.js';
import { sha256 } from '../../src/core/redact.js';
import { RECORD_V, GENESIS, LINE_KINDS, ACTOR_KINDS, VERDICTS, WHY_MAX, PARAM_HEAD, LINE_DEPTH, canonicalJson, lineHash, sealLine, verifyChain, readLine, textParam, lineBody, tallyOf } from '../../src/core/pilot/record.js';

const P = '0a1b2c3d';
const human = (over = {}) => lineBody({
  kind: 'human', partition: P, actor: { kind: 'human', label: '페이지', runtime: null }, trigger: { kind: 'approval', sessionId: 's1', ref: 'a-1' },
  situation: { refs: ['a-1'], facts: { kind: 'gate', rule: 'force-push' }, gauge: { level: 0, cls: 'irreversible' } },
  choice: { action: 'deny', params: {} }, impact: { reversible: false, sessions: ['s1'], spend: null }, ...over,
});
const chain = (bodies) => { let prev = GENESIS; return bodies.map((b, i) => { const line = sealLine(b, { seq: i + 1, at: T0 + i, prev }); prev = line.h; return line; }); };
const pick = (v) => ({ ok: v.ok, brokeAt: v.brokeAt, index: v.index, why: v.why });

test('record: the shape of a line — every kind, actor and verdict there will be, v 1, and the first prev is 64 zeros', () => {
  assert.deepEqual([...LINE_KINDS], ['act', 'shadow', 'ask', 'draft', 'gauge', 'direction', 'runtime', 'rest', 'sample', 'human', 'codex']);
  assert.deepEqual([...ACTOR_KINDS], ['human', 'pilot', 'tower', 'session']);
  assert.deepEqual([...VERDICTS], ['apply', 'ask', 'draft', 'refuse', 'shadow']);
  assert.deepEqual([RECORD_V, GENESIS, WHY_MAX, PARAM_HEAD], [1, '0'.repeat(64), 600, 120]);
  const [line] = chain([human()]);
  assert.deepEqual(Object.keys(line).sort(), ['actor', 'at', 'choice', 'code', 'floor', 'h', 'impact', 'kind', 'outcome', 'partition', 'prev', 'seen', 'seq', 'situation', 'trigger', 'v', 'verdict', 'why']);
  assert.deepEqual([line.v, line.seq, line.prev, line.seen, line.why, line.verdict, line.outcome], [1, 1, GENESIS, { recommendation: false, followed: null }, { quote: null, directionRev: null, text: null }, null, null]);
});

test('record: h = sha256 of prev, a line break and the line without h and prev as JSON with its keys sorted at every depth — the order of keys does not move it', () => {
  const [line] = chain([human()]);
  const { h, prev, ...rest } = line;
  assert.equal(h, sha256(`${prev}\n${canonicalJson(rest)}`));
  assert.equal(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 0 }], c: undefined } }), '{"a":{"d":[2,{"y":0,"z":1}]},"b":1}');
  assert.equal(canonicalJson({ 10: 1, 9: 2 }), '{"10":1,"9":2}', 'sorted as text, where an object keeps the keys that look like numbers in numeric order');
  // The same line with the keys of every object, at every depth, in reverse order. (A list of keys as JSON.stringify's
  // replacer would keep only those names at every depth, and drop the fields inside actor, trigger and the rest.)
  const shuffled = JSON.parse(JSON.stringify(line, (key, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v)));
  assert.deepEqual(shuffled, line, 'the same fields and values');
  assert.notEqual(JSON.stringify(shuffled), JSON.stringify(line), 'in another order');
  assert.equal(lineHash(shuffled), h);
});

test('record: verifyChain names the first break and why — a changed letter (hash), a line chained elsewhere (prev), a seq that skips (seq), a line that does not parse (parse); the head is the last line as written', () => {
  const lines = chain([human(), human({ choice: { action: 'allow', params: {} } }), human()]);
  const texts = lines.map((l) => JSON.stringify(l));
  assert.deepEqual(verifyChain(texts), { ok: true, head: { seq: 3, h: lines[2].h }, brokeAt: null, index: null, why: null, count: 3 });
  assert.deepEqual(verifyChain([]), { ok: true, head: null, brokeAt: null, index: null, why: null, count: 0 });
  assert.deepEqual(pick(verifyChain([texts[0], texts[1].replace('"allow"', '"deny"'), texts[2]])), { ok: false, brokeAt: 2, index: 1, why: 'hash' });
  const elsewhere = JSON.stringify(sealLine(human(), { seq: 2, at: T0 + 1, prev: 'f'.repeat(64) }));
  assert.deepEqual(pick(verifyChain([texts[0], elsewhere, texts[2]])), { ok: false, brokeAt: 2, index: 1, why: 'prev' });
  const skipped = verifyChain([texts[0], texts[2]]);
  assert.deepEqual([pick(skipped), skipped.head], [{ ok: false, brokeAt: 2, index: 1, why: 'seq' }, { seq: 3, h: lines[2].h }]);
  assert.deepEqual(pick(verifyChain([texts[0], '{"v":1,', texts[2]])), { ok: false, brokeAt: 2, index: 1, why: 'parse' });
  assert.equal(verifyChain(texts.slice(1), { prev: lines[0].h, seq: 2 }).ok, true, 'a file that goes on from an earlier one');
  assert.equal(verifyChain([JSON.stringify({ ...lines[0], later: 'a field this version does not know' })]).ok, false, 'a field added after sealing is a change');
  const deep = `{"v":1,"seq":1,"at":${T0},"prev":"${GENESIS}","h":"${'0'.repeat(64)}","situation":{"facts":${'{"d":'.repeat(100_000)}{}${'}'.repeat(100_000)}}}`;
  assert.deepEqual(pick(verifyChain([deep])), { ok: false, brokeAt: 1, index: 0, why: 'hash' }, 'a line nested deeper than it can be hashed is a break, not a throw');
});

test('record: readLine takes a line as its fields, and drops one whose kind, actor or verdict it does not know', () => {
  const [line] = chain([human()]);
  assert.deepEqual(readLine(line), line);
  for (const bad of [{ ...line, kind: 'robot' }, { ...line, actor: { ...line.actor, kind: 'page' } }, { ...line, verdict: 'maybe' }, { ...line, seq: '1' }, null, 'x']) assert.equal(readLine(bad), null, JSON.stringify(bad));
  assert.equal(readLine({ ...line, why: { ...line.why, text: 'x'.repeat(700) } }).why.text.length, WHY_MAX, 'why.text no longer than a sealed line keeps it');
});

test('record: readLine reads a line nested deeper than LINE_DEPTH as no line — a page that held it could not be written out — and keeps one within it', () => {
  const nest = (n) => { let v = 0; for (let i = 0; i < n; i += 1) v = [v]; return v; };
  const [line] = chain([human()]);
  // The line is depth 1, situation 2, facts 3: what facts holds starts at 4.
  const within = { ...line, situation: { ...line.situation, facts: { x: nest(LINE_DEPTH - 3) } } };
  assert.deepEqual(readLine(within)?.situation.facts, within.situation.facts, 'as deep as a line may be');
  const deeper = [
    { ...line, situation: { ...line.situation, facts: { x: nest(LINE_DEPTH - 2) } } },
    { ...line, situation: { ...line.situation, facts: { x: nest(200_000) } } },
    { ...line, choice: { action: 'allow', params: { x: nest(LINE_DEPTH) } } },
    { ...line, outcome: nest(200_000) },
  ];
  for (const deep of deeper) assert.equal(readLine(deep), null);
  assert.ok(LINE_DEPTH >= 16, String(LINE_DEPTH));
});

test('record: lineBody refuses a kind, an actor or a verdict the shape does not have', () => {
  assert.throws(() => human({ kind: 'robot' }), TypeError);
  assert.throws(() => human({ actor: { kind: 'page', label: 'x', runtime: null } }), TypeError);
  assert.throws(() => human({ verdict: 'maybe' }), TypeError);
});

test('record: a text parameter is its masked head, its length and its hash — never the secret, never the mail address', () => {
  const text = `배포 토큰 sk_live_51H8abcdefghijklmnopqrstuv 으로 올려 줘 ${'가'.repeat(300)}`;
  const p = textParam(text);
  assert.ok(!p.head.includes('sk_live_51H8abcdefghijklmnopqrstuv'));
  assert.ok(p.head.length <= PARAM_HEAD);
  assert.deepEqual([p.len, p.sha], [text.length, sha256(text).slice(0, 16)]);
  assert.ok(!textParam('kim.lee@example.co.kr 에게').head.includes('@'));
  assert.deepEqual(textParam(''), { head: '', len: 0, sha: sha256('').slice(0, 16) });
  assert.ok(!/[\ud800-\udbff]$/.test(textParam(`${'a'.repeat(119)}😀`).head), 'never half a surrogate pair');
});

// An act line of the pilot's whose why.text is `text`: the two why.text tests below differ only there.
const actWith = (text) => lineBody({ kind: 'act', partition: P, actor: { kind: 'pilot', label: 'pilot·A·개인', runtime: 'a' }, trigger: { kind: 'turn_back', sessionId: 's1', ref: 'x' },
  situation: { refs: [], facts: {}, gauge: { level: 3, cls: 'reversible' } }, choice: { action: 'note', params: {} }, impact: { reversible: true, sessions: ['s1'], spend: null },
  verdict: 'apply', why: { quote: null, directionRev: null, text } });

test('record: why.text is masked and then cut to 600 characters', () => {
  const [line] = chain([actWith(`password=hunter2hunter2 ${'x'.repeat(700)}`)]);
  assert.ok(line.why.text.length <= WHY_MAX);
  assert.ok(!line.why.text.includes('hunter2hunter2'));
  assert.match(line.why.text, /‹redacted›/);
});

test('record: a secret that runs across the cut is masked before the cut — no piece of it is left in a text parameter\'s head or in why.text (rule 7)', () => {
  const key = 'sk_live_51H8abcdefghijklmnopqrstuv';
  assert.ok(!textParam(`${'가'.repeat(110)} ${key} 뒤`).head.includes('sk_live'), 'cut first, redact no longer knows the piece');
  const [line] = chain([actWith(`${'x'.repeat(590)} ${key}`)]);
  assert.ok(!line.why.text.includes('sk_live'));
});

test('record: tallyOf counts people\'s lines by action, rule × decision and the time to decide — numbers and the code\'s words only (S38, rule 7)', () => {
  const secret = 'TEXT-THE-HUMAN-WROTE';
  const at = (facts, cls = 'irreversible') => ({ refs: ['a'], facts: { kind: 'gate', rule: 'force-push', ...facts }, gauge: { level: 0, cls } });
  const lines = chain([
    human({ choice: { action: 'deny', params: { note: textParam(secret) } }, situation: at({ waitedMs: 4000 }) }),
    human({ choice: { action: 'allow', params: {} }, situation: at({ waitedMs: 2000 }) }),
    human({ trigger: { kind: 'directive', sessionId: 's1', ref: 'd-1' }, choice: { action: 'queue', params: { text: textParam(secret) } }, situation: { refs: ['d-1'], facts: {}, gauge: { level: 0, cls: 'reversible' } } }),
    lineBody({ kind: 'gauge', partition: P, actor: { kind: 'human', label: '페이지', runtime: null }, trigger: { kind: 'gauge', sessionId: null, ref: null },
      situation: { refs: [], facts: {}, gauge: { level: 0, cls: 'scope' } }, choice: { action: 'off', params: {} }, impact: { reversible: true, sessions: [], spend: null } }),
  ]);
  const t = tallyOf(lines);
  assert.deepEqual(t, { lines: 4, human: 4, byAction: { deny: 1, allow: 1, queue: 1, off: 1 }, byRule: { 'force-push': { deny: 1, allow: 1 } }, waited: { n: 2, p50: 2000, p90: 4000 }, gauge: 1 });
  assert.ok(!JSON.stringify(t).includes(secret));
  assert.equal(tallyOf(lines, { since: T0 + 2 }).lines, 2);
  assert.equal(tallyOf(lines, { until: T0 + 1 }).lines, 1, 'the window ends before until');
  const pilot = sealLine(lineBody({ kind: 'act', partition: P, actor: { kind: 'pilot', label: 'pilot·A·개인', runtime: 'a' }, trigger: { kind: 'turn_back', sessionId: 's1', ref: 'x' },
    situation: { refs: [], facts: { rule: 'force-push', waitedMs: 1 }, gauge: { level: 0, cls: 'reversible' } }, choice: { action: 'note', params: {} }, impact: { reversible: true, sessions: ['s1'], spend: null }, verdict: 'apply' }), { seq: 5, at: T0 + 4, prev: lines[3].h });
  assert.deepEqual(tallyOf([...lines, pilot]).waited, t.waited, 'only people take time to decide');
  assert.deepEqual(tallyOf([]).waited, { n: 0, p50: null, p90: null });
});

test('record: verifying a chain grows with its lines, not their square (D21)', () => {
  const make = (n) => chain(Array.from({ length: n }, () => human())).map((l) => JSON.stringify(l)).join('\n');
  const g = growth(make(4000), make(1000), (text) => verifyChain(text.split('\n')));
  assert.ok(g.ok, g.detail);
});
