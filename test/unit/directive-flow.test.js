// C1, end to end: the records Claude Code writes when a Stop hook hands the session the human's directive
// (GROUND-TRUTH §2–§3) go through the real ingest path (normalize → session) and come out of the story as a phase in
// the human's words, once per continuation. session.js and story.js each test their half with the other half faked;
// this file joins them, so a change to the event's shape on either side fails here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';
import { buildStory } from '../../src/core/story.js';
import { stopText } from '../../src/hooks/hook.js';

const directivePhases = (f) => buildStory(load(f)).turns.flatMap((turn) => turn.phases).filter((p) => p.src === 'directive').map((p) => [p.text, p.directives, p.hook]);

// The records as measured (GROUND-TRUTH §2 `attachment`, §3 injected messages): the reason a Centaur Stop hook gives.
const reason = (id, text) => `[Centaur Tower] The human left this for you.\n\n[centaur:directive:${id}]\n${text}`;
const at = (f) => new Date(f.clock).toISOString();
const attachment = (f, r) => ({ type: 'attachment', timestamp: at(f), attachment: { type: 'hook_blocking_error', hookEvent: 'Stop', hookName: 'Stop', toolUseID: 'toolu_x', blockingError: { blockingError: r, command: 'node' } } });
const feedback = (f, r) => ({ type: 'user', timestamp: at(f), message: { role: 'user', content: `Stop hook feedback:\n[command hook]: ${r}\n` }, isMeta: true, rowSource: 'hook', hookText: true, hookTextLead: 'The text below is the output of a hook that the user, their organization or this environment set up.' });
const summary = (f, r) => ({ type: 'system', timestamp: at(f), subtype: 'stop_hook_summary', hookCount: 1, hookInfos: [{ command: 'command hook' }], hookErrors: [`[command hook]: ${r}\n`], failedHookErrorIndexes: [], hookAdditionalContext: [], preventedContinuation: false, stopReason: '', hasOutput: true, level: 'suggestion', toolUseID: 'f819ed40' });

test('C1: the records of one Stop continuation, as 2.1.332 and as 2.1.334 wrote them, are one directive phase in the human\'s words', () => {
  const r = reason('abc-123', 'README도 갱신해줘');
  for (const [version, records] of [['2.1.332', (f) => [attachment(f, r), feedback(f, r), summary(f, r)]], ['2.1.334', (f) => [feedback(f, r), summary(f, r)]]]) {
    const f = fake().prompt('결제 버그 고쳐줘').end('고쳤습니다.');
    for (const rec of records(f)) f.raw(rec);
    f.tick(2000).say('README를 갱신합니다.').end('갱신했습니다.');
    assert.deepEqual(directivePhases(f), [['README도 갱신해줘', ['abc-123'], 'Stop']], version);
    assert.equal(buildStory(load(f)).turns.length, 1, `${version}: the continuation stays in the turn it continued`);
  }
});

test('the reason the hook itself writes gives each directive its own words, never the framing of the one after it', () => {
  // The tower hands a Stop its now items or one turn-end item, never both; a reason with both still reads right.
  const cases = [
    [[{ id: 'n-1', text: '테스트도 돌려줘', when: 'now' }], [['테스트도 돌려줘', ['n-1'], 'Stop']]],
    [[{ id: 'n-1', text: '테스트도 돌려줘', when: 'now' }, { id: 'n-2', text: '린트도 돌려줘', when: 'now' }], [['테스트도 돌려줘', ['n-1'], 'Stop'], ['린트도 돌려줘', ['n-2'], 'Stop']]],
    [[{ id: 't-1', text: 'README도 갱신해줘', when: 'turnEnd' }], [['README도 갱신해줘', ['t-1'], 'Stop']]],
    [[{ id: 'n-1', text: '테스트도 돌려줘', when: 'now' }, { id: 't-1', text: 'README도 갱신해줘', when: 'turnEnd' }], [['테스트도 돌려줘', ['n-1'], 'Stop'], ['README도 갱신해줘', ['t-1'], 'Stop']]],
  ];
  for (const [items, want] of cases) {
    const r = stopText(items);
    const f = fake().prompt('결제 버그 고쳐줘').end('고쳤습니다.');
    for (const rec of [feedback(f, r), summary(f, r)]) f.raw(rec);
    f.tick(2000).say('이어서 합니다.').end('했습니다.');
    assert.deepEqual(directivePhases(f), want, items.map((d) => d.when).join('+'));
  }
});

test('C1: what the demo fabricates for a Stop continuation reads the same as the measured records', () => {
  for (const withAttachment of [true, false]) {
    const f = fake().prompt('결제 버그 고쳐줘').end('고쳤습니다.').stopFeedback('d-1', 'README도 갱신해줘', { attachment: withAttachment }).say('README를 갱신합니다.').end('갱신했습니다.');
    assert.deepEqual(directivePhases(f), [['README도 갱신해줘', ['d-1'], 'Stop']], `attachment: ${withAttachment}`);
  }
});

test('C1: two continuations hand over two directives: a phase each, in order, in one turn', () => {
  const f = fake().prompt('결제 버그 고쳐줘').end('고쳤습니다.')
    .stopFeedback('d-1', '테스트도 돌려줘').say('테스트를 돌립니다.').end('통과했습니다.')
    .stopFeedback('d-2', '문서도 고쳐줘', { attachment: false }).end('고쳤습니다.');
  assert.deepEqual(directivePhases(f), [['테스트도 돌려줘', ['d-1'], 'Stop'], ['문서도 고쳐줘', ['d-2'], 'Stop']]);
  assert.equal(buildStory(load(f)).turns.length, 1);
});

// ── the release guard's order with a stopped turn (D85) ───────────────────────────────────────────────────────────
test('releaseFor: a turn stopped since the human last prompted holds as `stopped`, after off and the chain and before everything the turn said', async () => {
  const { releaseFor, HELD_WHY, SELF_LIFTING } = await import('../../src/core/release.js');
  const clear = { chain: 2, chainUsed: 0, endsOnQuestion: false, deniedSince: false, withdrawnSince: false, passedOnly: false };
  const rows = [
    [{ ...clear, stoppedSince: true }, { ok: false, why: 'stopped' }],
    [{ ...clear, stoppedSince: true, chain: 0 }, { ok: false, why: 'off' }, 'off comes first'],
    [{ ...clear, stoppedSince: true, chainUsed: 2 }, { ok: false, why: 'chain' }, 'a spent chain comes before it'],
    [{ ...clear, stoppedSince: true, endsOnQuestion: true }, { ok: false, why: 'stopped' }, 'before a question'],
    [{ ...clear, stoppedSince: true, endsOnQuestion: null }, { ok: false, why: 'stopped' }, 'before an unknown end'],
    [{ ...clear, stoppedSince: true, deniedSince: true, withdrawnSince: true }, { ok: false, why: 'stopped' }, 'before a denial or a withdrawal'],
    [{ ...clear, stoppedSince: false }, { ok: true }],
    [{ ...clear }, { ok: true }, 'a caller that does not say (an older tower) holds nothing for it: only true holds'],
    [{ ...clear, stoppedSince: 'yes' }, { ok: true }],
  ];
  for (const [facts, want, note] of rows) assert.deepEqual(releaseFor(facts), want, note ?? JSON.stringify(facts));
  assert.ok(HELD_WHY.includes('stopped'), 'a desk item may be held for it');
  assert.ok(!SELF_LIFTING.has('stopped'), 'the human lifts it, item by item');
});

// ── a woken turn and the chain (D93, design-wake §6.3(3), I6) ─────────────────────────────────────────────────────────
test('a woken turn is not the human\'s prompt: the turn-end chain counts on from the human\'s last prompt, as the release guard reads it', async () => {
  const fs = await import('node:fs');
  const { tmpDir } = await import('../helpers.js');
  const { writeTree } = await import('../../src/demo/fabricate.js');
  const { State } = await import('../../src/store/state.js');
  const { Desk } = await import('../../src/store/desk.js');
  const { Index } = await import('../../src/store/index.js');
  const { wakeText } = await import('../../src/core/wake.js');
  const { releaseFor } = await import('../../src/core/release.js');
  const run = async (next) => {
    const f = fake({ version: '2.1.346' }).prompt('결제 버그 고쳐줘').end('고쳤습니다.').live('idle');
    const root = tmpDir('centaur-claude-');
    writeTree(root, [f]);
    const clock = { t: f.clock + 10_000 };
    const state = new State(tmpDir('centaur-home-'), () => clock.t);
    fs.writeFileSync(state.configFile(), JSON.stringify({ directives: { chain: 1 } }));
    const desk = new Desk({ state, clock: () => clock.t });
    const index = new Index({ roots: [root], state, desk, now: () => clock.t, isAlive: () => true });
    await index.scan();
    // The turn ends; the first turn-end item goes as the session's next prompt (the chain's one).
    desk.queueDirective(f.id, '테스트도 돌려줘', { when: 'turnEnd' });
    desk.queueDirective(f.id, '문서도 고쳐줘', { when: 'turnEnd' });
    const guard = () => {
      const facts = desk.turnFacts(f.id, { lastPromptTs: index.facts(f.id).lastPromptTs });
      return releaseFor({ chain: 1, chainUsed: facts.chainUsed, stoppedSince: false, endsOnQuestion: false, deniedSince: false, withdrawnSince: false, passedOnly: false });
    };
    clock.t += 1_000;
    assert.equal(desk.claim(f.id, { via: 'Stop', release: guard() }).length, 1);
    // Then a turn opens: `next` writes what opened it.
    clock.t += 5_000;
    next(f);
    f.end('했습니다.');
    writeTree(root, [f]);
    clock.t += 5_000;
    await index.scan();
    return guard();
  };
  // Woken: its words open with the wake header, in a plain user record (estimated — where they land is not measured:
  // design-wake §1.2; a prompt the human typed, origin.kind human, is the human's whatever it begins with: W4 F3).
  assert.deepEqual(await run((f) => f.tick(2_000).promptRaw(wakeText([{ id: 'd-1', text: '깨워서 미안' }], null))), { ok: false, why: 'chain' }, 'the chain is spent: a wake is no prompt of the human\'s');
  // Typed by the human: the chain starts again.
  assert.deepEqual(await run((f) => f.tick(2_000).prompt('계속해줘')), { ok: true });
});
