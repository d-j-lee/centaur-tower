// Where a wake's reminder may land in the transcript, and what the tower makes of each shape (D93, W4 seam I6). Which
// record Claude Code writes it as has not been measured (asyncRewake: design-wake §1.2, GROUND-TRUTH §2 — graded 추정
// here, one line per shape, until the owner's wake measurement says which). normalize.js reads the reminder by its first
// words (isWakeText) wherever it is not the human's own typing, and marks the record `woke` with the directives its
// markers name; the session model files every such record alike: a turn the tower woke (wake 'tower'), unless it came
// as context into a turn that has not ended (A3, A4). A prompt the human typed (origin.kind 'human', measured) is never
// one, whatever it begins with (F3), and a text that only has the header somewhere is not one either.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';
import { normalize } from '../../src/core/normalize.js';
import { buildStory } from '../../src/core/story.js';
import { sinceOf, turnIndex } from '../../src/core/flow.js';
import { wakeText, WAKE_HEADER } from '../../src/core/wake.js';

const ID = 'mxabc123-0123456789';
const WORDS = 'Also run the linter.';
const text = wakeText([{ id: ID, text: WORDS }], null);
const iso = (ms) => new Date(ms).toISOString();

/**
 * Each shape a reminder may come in (등급: 추정 — none measured), written after the human's finished turn: how it is
 * written into the fake's records. `opens`: whether a record of this shape is one Claude Code writes to start a turn.
 */
const SHAPES = {
  // A plain user record with no origin, as the demo writes it.
  plain: (f) => f.promptRaw(text),
  // A user record with an origin of its own and a turnOrigin: how measured turns nobody typed look (GROUND-TRUTH §2).
  originTurn: (f) => f.raw({ type: 'user', timestamp: iso(f.clock), message: { role: 'user', content: text }, origin: { kind: 'hook' }, turnOrigin: 'hook' }),
  // A user record with an origin and no turnOrigin: context, as a task notice's transcript copy is.
  origin: (f) => f.raw({ type: 'user', timestamp: iso(f.clock), message: { role: 'user', content: text }, origin: { kind: 'hook' } }),
  // An injected (isMeta) record with no origin, as Claude Code writes its own reminders.
  isMeta: (f) => f.raw({ type: 'user', timestamp: iso(f.clock), message: { role: 'user', content: text }, isMeta: true }),
  // The same written by Claude Code's harness.
  harness: (f) => f.raw({ type: 'user', timestamp: iso(f.clock), message: { role: 'user', content: text }, isMeta: true, rowSource: 'harness' }),
  // A plain user record whose text is wrapped in a system reminder.
  wrapped: (f) => f.raw({ type: 'user', timestamp: iso(f.clock), message: { role: 'user', content: `<system-reminder>\n${text}\n</system-reminder>` } }),
  // An injected record wrapped in a system reminder.
  wrappedMeta: (f) => f.raw({ type: 'user', timestamp: iso(f.clock), message: { role: 'user', content: [{ type: 'text', text: `<system-reminder>\n${text}\n</system-reminder>` }] }, isMeta: true }),
  // A hook's attachment with the words in its content.
  hookContent: (f) => f.raw({ type: 'attachment', timestamp: iso(f.clock), attachment: { type: 'hook_async_rewake', hookEvent: 'Stop', hookName: 'Stop', content: text } }),
  // A hook's attachment with the words in another field (stderr): any field of a hook_* attachment.
  hookStderr: (f) => f.raw({ type: 'attachment', timestamp: iso(f.clock), attachment: { type: 'hook_async_rewake', hookEvent: 'Stop', stderr: text } }),
  // A queued command (the shape a message typed mid-turn comes in), here after the turn has ended.
  queued: (f) => f.raw({ type: 'attachment', timestamp: iso(f.clock), attachment: { type: 'queued_command', prompt: text, origin: { kind: 'human' } } }),
  // A queued command whose origin is not the human's.
  queuedOther: (f) => f.raw({ type: 'attachment', timestamp: iso(f.clock), attachment: { type: 'queued_command', prompt: text, origin: { kind: 'hook' } } }),
};

/** The human's turn, a rest, the reminder in `shape`, and the woken turn's work. */
function woken(shape) {
  const f = fake({ version: '2.1.346' }).prompt('Fix the parser.').end('Fixed.').tick(120_000);
  const seenAt = f.clock - 60_000;
  SHAPES[shape](f);
  f.tick(1_000).say('Running the linter now.').tool('Bash', { command: 'npm run lint' }, { text: 'ok' }).end('Lint is clean.');
  return { f, s: load(f), seenAt };
}

test('normalize: the reminder carries the woke mark and its directives in every shape that is not the human\'s typing (추정, one line per shape)', () => {
  for (const shape of Object.keys(SHAPES)) {
    const { f } = woken(shape);
    const raw = f.records.find((r) => JSON.stringify(r).includes(`[centaur:directive:${ID}]`));
    const n = normalize(raw, 0);
    assert.equal(n.woke, true, `${shape}: woke`);
    assert.deepEqual(n.directives.map((d) => [d.id, d.text]), [[ID, WORDS]], `${shape}: the directive and its words`);
    assert.notEqual(n.human, true, `${shape}: never the human's prompt`);
  }
});

test('every shape opens a turn the tower woke once the human\'s turn has ended: the woken work is the tower\'s turn, not the finished one (F1, A4)', () => {
  for (const shape of Object.keys(SHAPES)) {
    const { s, seenAt } = woken(shape);
    const { turns } = buildStory(s);
    assert.deepEqual(turns.map((t) => [t.human, t.wake, t.final?.text ?? null]), [[true, null, 'Fixed.'], [false, 'tower', 'Lint is clean.']], shape);
    assert.deepEqual(turns[1].phases[0].directives, [ID], `${shape}: the directive is the tower turn's first phase`);
    assert.equal(turns[1].phases[0].text, WORDS, shape);
    // The counts since the human last looked say one turn of the tower's, none of the human's.
    const since = sinceOf(s, seenAt);
    assert.deepEqual([since.turns.human, since.turns.auto.tower], [0, 1], `${shape}: since`);
    // The turn index (the flow) has the tower's turn as a row of its own.
    assert.deepEqual(turnIndex(buildStory(s), { commands: s.commands }).map((r) => [r.n, r.human, r.wake]), [[1, true, null], [2, false, 'tower']], `${shape}: flow`);
    // Delivered as its marker says, and never the human's prompt or intent.
    assert.ok(s.deliveredDirectives.has(ID), `${shape}: delivered`);
    assert.deepEqual([s.intents.length, s.counts.prompts], [1, 1], `${shape}: no intent of the human's`);
  }
});

test('the session looks at work, not at rest, once the reminder is written in any shape: its last record opens a turn (F2 (3))', () => {
  for (const shape of Object.keys(SHAPES)) {
    const f = fake({ version: '2.1.346' }).prompt('Fix the parser.').end('Fixed.').tick(120_000);
    SHAPES[shape](f);
    const s = load(f);
    assert.equal(s.last.kind, 'prompt', shape);
  }
});

test('a reminder that comes as context into a turn that has not ended is filed in that turn, in the human\'s words — and since counts no tower turn (A4, M10)', () => {
  // Context shapes only: a record Claude Code writes to start a turn (plain, originTurn) starts one wherever it comes.
  for (const shape of ['origin', 'isMeta', 'harness', 'wrapped', 'wrappedMeta', 'hookContent', 'hookStderr', 'queued', 'queuedOther']) {
    const f = fake({ version: '2.1.346' }).prompt('Build the importer.').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
    const seenAt = f.clock - 60_000;
    SHAPES[shape](f);
    f.tool('Write', { file_path: '/work/shop-api/importer.js', content: 'x' }).end('Done.');
    const s = load(f);
    const { turns } = buildStory(s);
    assert.equal(turns.length, 1, shape);
    assert.deepEqual(turns[0].phases.map((p) => [p.src, p.directives ?? null]), [['auto', null], ['directive', [ID]]], shape);
    assert.equal(sinceOf(s, seenAt).turns.auto.tower, 0, `${shape}: a wake queued into a running turn is no tower turn`);
    assert.ok(s.deliveredDirectives.has(ID), shape);
  }
});

test('a record Claude Code writes to start a turn opens the tower\'s turn even while the last one looks open', () => {
  for (const shape of ['plain', 'originTurn']) {
    const f = fake({ version: '2.1.346' }).prompt('Build the importer.').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
    SHAPES[shape](f);
    f.end('Done.');
    const { turns } = buildStory(load(f));
    assert.deepEqual(turns.map((t) => [t.human, t.wake]), [[true, null], [false, 'tower']], shape);
  }
});

test('a prompt the human typed is the human\'s, whatever it begins with (origin.kind human, measured: F3) — intents, prompt counts, the last prompt and nothing delivered', () => {
  const f = fake({ version: '2.1.346' }).prompt('Fix the parser.').end('Fixed.').tick(60_000);
  const typedAt = f.clock;
  // A human pastes another session's reminder (marker and all) as a prompt: the fake's prompt() writes origin.kind human.
  f.prompt(text).end('That is a reminder text.');
  const s = load(f);
  assert.deepEqual([s.intents.length, s.counts.prompts, s.lastPromptTs], [2, 2, typedAt]);
  assert.equal(s.deliveredDirectives.has(ID), false, 'a pasted marker delivers nothing');
  const { turns } = buildStory(s);
  assert.deepEqual(turns.map((t) => [t.human, t.wake]), [[true, null], [true, null]]);
  assert.equal(sinceOf(s, typedAt - 1).turns.human, 1);
  assert.equal(normalize(f.records.find((r) => r.message?.content === text), 0).woke, undefined);
});

test('the header somewhere in a text is no wake: only its first words, or a system reminder\'s first words, make one', () => {
  const ts = '2026-12-14T00:00:00.000Z';
  const read = (o) => normalize({ type: 'user', uuid: 'u', timestamp: ts, ...o }, 0);
  // A plain record whose text has something before the header stays a prompt of the human's (the lead: not broadened).
  const prefixed = read({ message: { role: 'user', content: `Stop hook feedback:\n${text}` } });
  assert.deepEqual([prefixed.kind, prefixed.human, prefixed.woke ?? null], ['prompt', true, null]);
  // A reminder whose wrapper holds other words before the header is not one.
  const late = read({ message: { role: 'user', content: `<system-reminder>\nNote: ${text}\n</system-reminder>` } });
  assert.equal(late.woke ?? null, null);
  // A hook's attachment whose field only quotes the header carries no wake (its markers still deliver, as any hook's do).
  const quoted = normalize({ type: 'attachment', timestamp: ts, attachment: { type: 'hook_success', hookEvent: 'PostToolUse', stdout: `log: ${WAKE_HEADER}x` } }, 0);
  assert.equal(quoted.woke ?? null, null);
});

test('a hook\'s markers are read in any field of its attachment, not only content and blockingError (directivesIn over the whole attachment)', () => {
  const f = fake().prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  f.raw({ type: 'attachment', timestamp: iso(f.clock), attachment: { type: 'hook_success', hookEvent: 'PostToolBatch', stdout: `[Centaur Tower] Waiting for you.\n\n[centaur:directive:d-out]\nAlso check the CSV header.` } });
  f.end('Done.');
  const s = load(f);
  assert.ok(s.deliveredDirectives.has('d-out'));
  assert.deepEqual(s.events.filter((e) => e.k === 'D').map((e) => e.directives.map((d) => [d.id, d.text])), [[['d-out', 'Also check the CSV header.']]]);
  // The same marker twice in one attachment is told once.
  const g = fake().prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  g.raw({ type: 'attachment', timestamp: iso(g.clock), attachment: { type: 'hook_success', hookEvent: 'PostToolBatch', content: '[centaur:directive:d-2]\nx', stdout: '[centaur:directive:d-2]\nx' } });
  assert.deepEqual(load(g).events.filter((e) => e.k === 'D').map((e) => e.directives.map((d) => d.id)), [['d-2']]);
});

test('a woke prompt counts its directives as told: a hook\'s copy of the same marker after it is not told again (M9)', () => {
  // The Stop hook's feedback copy and an additional-context attachment both carry the same marker, before the model spoke.
  const f = fake({ version: '2.1.346' }).prompt('Fix the parser.').end('Fixed.').tick(60_000).promptRaw(text);
  f.raw({ type: 'user', timestamp: iso(f.clock), message: { role: 'user', content: `Stop hook feedback:\n[command hook]: [Centaur Tower] The human left this for you.\n\n[centaur:directive:${ID}]\n${WORDS}\n` }, isMeta: true, rowSource: 'hook', hookText: true });
  f.raw({ type: 'attachment', timestamp: iso(f.clock), attachment: { type: 'hook_additional_context', hookEvent: 'UserPromptSubmit', content: [`[centaur:directive:${ID}]\n${WORDS}`] } });
  f.end('Lint is clean.');
  const s = load(f);
  assert.deepEqual(s.events.filter((e) => e.k === 'D'), [], 'no D event: the woke prompt told it');
  const { turns } = buildStory(s);
  assert.deepEqual(turns[1].phases.filter((p) => p.src === 'directive').map((p) => p.directives), [[ID]], 'one phase for it');
});

test('a second copy of the same reminder in another shape opens no second turn and tells nothing twice', () => {
  for (const second of ['hookContent', 'isMeta', 'queued', 'plain']) {
    const f = fake({ version: '2.1.346' }).prompt('Fix the parser.').end('Fixed.').tick(60_000).promptRaw(text);
    SHAPES[second](f);
    f.end('Lint is clean.');
    const s = load(f);
    const { turns } = buildStory(s);
    assert.deepEqual(turns.map((t) => [t.human, t.wake]), [[true, null], [false, 'tower']], second);
    assert.deepEqual(turns[1].phases.filter((p) => p.src === 'directive').map((p) => p.directives), [[ID]], second);
    assert.equal(sinceOf(s, s.firstTs).turns.auto.tower, 1, second);
  }
});

test('the session model keeps when the newest record that opens a turn came, and whether a prompt or a notification opened it (A1)', () => {
  const f = fake({ version: '2.1.346' }).prompt('Fix the parser.');
  const promptAt = f.clock - 900;
  f.end('Fixed.').tick(60_000);
  let s = load(f);
  assert.deepEqual([s.lastTurnOpenTs, s.lastTurnOpenBy], [promptAt, 'prompt']);
  // A turn Claude Code opened by itself (a task notification).
  const wakeAt = f.clock;
  f.wake('task', { taskId: 'b1', status: 'completed' }).end('The build passed.');
  s = load(f);
  assert.deepEqual([s.lastTurnOpenTs, s.lastTurnOpenBy], [wakeAt, 'wake']);
  // A wake's reminder (the tower's turn) is a prompt's opening, not a notification's.
  const wokeAt = f.clock;
  f.promptRaw(text).end('Lint is clean.');
  s = load(f);
  assert.deepEqual([s.lastTurnOpenTs, s.lastTurnOpenBy, s.lastPromptTs], [wokeAt, 'prompt', promptAt]);
  // A slash command that ran locally opens nothing.
  f.localCommand('autocompact', 'ok');
  s = load(f);
  assert.deepEqual([s.lastTurnOpenTs, s.lastTurnOpenBy], [wokeAt, 'prompt']);
});

test('rawShapeOf: a record\'s four raw fields as short words — what the measure keeps of a record to tell its shape, never its text (A7, CLAUDE.md rule 2)', async () => {
  const { rawShapeOf } = await import('../../src/core/normalize.js');
  assert.deepEqual(rawShapeOf({ type: 'user', origin: { kind: 'hook' }, isMeta: true, message: { content: text } }), { type: 'user', origin: 'hook', isMeta: true, attachment: null });
  assert.deepEqual(rawShapeOf({ type: 'attachment', attachment: { type: 'hook_async_rewake', content: text } }), { type: 'attachment', origin: null, isMeta: null, attachment: 'hook_async_rewake' });
  assert.deepEqual(rawShapeOf({ type: 'user', origin: 'peer' }), { type: 'user', origin: 'peer', isMeta: null, attachment: null }, 'an origin written as a word');
  assert.deepEqual(rawShapeOf({ type: 7, origin: { kind: 9 }, isMeta: 'yes', attachment: 'x' }), { type: null, origin: null, isMeta: null, attachment: null }, 'anything else is not said');
  assert.equal(rawShapeOf({ type: 'x'.repeat(500) }).type.length, 60, 'a word is never long');
  for (const v of [null, undefined, 3, 'user', []]) assert.deepEqual(rawShapeOf(v), { type: null, origin: null, isMeta: null, attachment: null });
  assert.ok(!JSON.stringify(rawShapeOf({ type: 'user', message: { content: text } })).includes('Wake'), 'no words of the record');
});
