// A call that did not run — the human refused it, or a hook did (the tower's gate) — is no work done and no error: every
// surface that counts a step's, a turn's or a subagent's calls says how many of them did not run, in one wording (D46),
// after the errors where both stand, and never in their colour. The same calls, read by the watch and the cockpit's feed,
// the cockpit's flow window, the page's story (a snapshot draws the same one) and jobs tab, and the digest. A turn with no
// such call reads, and is sent, as it was.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fake, load, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { buildStory } from '../../src/core/story.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { inferStatus } from '../../src/core/status.js';
import { newMemory, observe } from '../../src/core/feed.js';
import { foldAuto, liteOf, turnIndex } from '../../src/core/flow.js';
import { digestOf } from '../../src/core/digest.js';
import { linesOf } from '../../src/cli/lines.js';
import { cells, paint } from '../../src/cli/term.js';
import { createFlow } from '../../src/cli/cockpit/overlays/flow.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';

// lib.js binds to the vendored Preact and htm, which a page loads as classic scripts. Here `h` records what a template
// would make, and htm is the vendored one (as in markdown.test.js); draw() runs the components in it. `states`: what the
// next useState calls hold, for a tab that draws only what it has read.
const noop = () => {};
const states = [];
const umd = (file) => { const module = { exports: {} }; new Function('module', 'exports', fs.readFileSync(fileURLToPath(new URL(`../../web/vendor/${file}`, import.meta.url)), 'utf8'))(module, module.exports); return module.exports; };
globalThis.window = {
  preact: { h: (type, props, ...children) => ({ type, props: props ?? {}, children }), render: noop }, htm: umd('htm.umd.js'),
  preactHooks: { useState: (init) => [states.length ? states.shift() : typeof init === 'function' ? init() : init, noop], useEffect: noop, useLayoutEffect: noop, useRef: () => ({ current: null }), useMemo: (fn) => fn(), useCallback: (fn) => fn },
  addEventListener: noop,
};
globalThis.localStorage ??= { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop };
const { Turn } = await import('../../web/js/story.js');
const { FlowTab } = await import('../../web/js/flow.js');
const { JobsTab } = await import('../../web/js/jobs.js');
const { MetaStrip } = await import('../../web/js/deck.js');
const { setLang, t } = await import('../../web/js/i18n.js');

/** The elements a node draws, its components run. */
const draw = (node) => {
  if (Array.isArray(node)) return node.flatMap(draw);
  if (!node || typeof node !== 'object') return node === null || node === undefined || node === false || node === true ? [] : [String(node)];
  if (typeof node.type === 'function') return draw(node.type({ ...node.props, children: node.children }));
  return [{ type: node.type, props: node.props, children: draw(node.children) }];
};
const all = (nodes) => nodes.flatMap((n) => (typeof n === 'string' ? [] : [n, ...all(n.children)]));
const words = (n) => (typeof n === 'string' ? n : n.children.map(words).join(''));
const classed = (nodes, name) => all(nodes).filter((n) => String(n.props.class ?? '').split(' ').includes(name));

const P = '/work/shop-api/';
/** How a record says a call did not run: the human's refusal, and a PreToolUse hook's (the tower's gate). */
const HUMAN = { error: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file).", denial: 'user-rejected' };
const GATE = { error: 'PreToolUse:Bash hook error: [Centaur Tower] force-push — Overwrites history on the remote.' };
const edit = (f, name, res) => f.tool('Edit', { file_path: `${P}${name}`, old_string: 'a', new_string: 'b' }, res);
const push = (f, res) => f.tool('Bash', { command: 'git push origin main' }, res);

/**
 * [what happened, the calls, the step's phrase, the turn's facts], in Korean and in English: what the watch says of the
 * step and of the turn. The page and the digest say the same counts in the same words.
 */
const TABLE = [
  ['one refused edit', (f) => edit(f, 'pay.js', HUMAN), { errors: 0, denied: 1 },
    ['편집 1 (실행되지 않음 1) (pay.js)', '도구 1 · 실행되지 않음 1'], ['Edit 1 (1 not run) (pay.js)', '1 tools · 1 not run']],
  ['two edits, one of them refused', (f) => edit(edit(f, 'a.js'), 'pay.js', HUMAN), { errors: 0, denied: 1 },
    ['편집 2 (실행되지 않음 1) (a.js, pay.js)', '파일 1 · 도구 2 · 실행되지 않음 1'], ['Edit 2 (1 not run) (a.js, pay.js)', '1 files · 2 tools · 1 not run']],
  ['three edits of files with ordinary names, the last of them refused', (f) => edit(edit(edit(f, 'refund-calculator.test.js'), 'payment-gateway-adapter.js'), 'invoice-summary.js', HUMAN), { errors: 0, denied: 1 },
    ['편집 3 (실행되지 않음 1) (refund-calculator.test.js', '파일 2 · 도구 3 · 실행되지 않음 1'], ['Edit 3 (1 not run) (refund-calculator.test.js', '2 files · 3 tools · 1 not run']],
  ['two edits of files with ordinary names, then a push the human refused', (f) => push(edit(edit(f, 'refund-calculator.test.js'), 'payment-adapter.js'), HUMAN), { errors: 0, denied: 1 },
    ['실행 1 (실행되지 않음 1)', '파일 2 · 도구 3 · 실행되지 않음 1'], ['Run 1 (1 not run)', '2 files · 3 tools · 1 not run']],
  ['a push the human refused', (f) => push(f, HUMAN), { errors: 0, denied: 1 },
    ['실행 1 (실행되지 않음 1)', '도구 1 · 실행되지 않음 1'], ['Run 1 (1 not run)', '1 tools · 1 not run']],
  ['a push the gate\'s hook refused', (f) => push(f, GATE), { errors: 0, denied: 1 },
    ['실행 1 (실행되지 않음 1)', '도구 1 · 실행되지 않음 1'], ['Run 1 (1 not run)', '1 tools · 1 not run']],
  ['one refused and one failed in one step', (f) => push(push(f, HUMAN), { error: 'Exit code 1\n! [rejected]' }), { errors: 1, denied: 1 },
    ['실행 2 (오류 1 · 실행되지 않음 1)', '도구 2 · 오류 1 · 실행되지 않음 1'], ['Run 2 (1 errors · 1 not run)', '2 tools · 1 errors · 1 not run']],
];
const inBoth = (fn) => { for (const [lang, at] of [['ko', 0], ['en', 1]]) { setLang(lang); try { fn(lang, at); } finally { setLang('ko'); } } };
const sessionOf = (calls) => load(calls(fake().prompt('고쳐줘').say('고칩니다')).end('고쳤습니다'));
/** The view the feed reads, from a session alone. */
const viewOf = (s) => ({ id: s.id, title: 't', project: 'p', branch: 'main', northStar: null, status: { ...inferStatus(s, { now: s.lastTs, alive: true }) }, attention: [], story: buildStory(s), evidence: evidenceFor(s), activity: null, context: null });
/** What the watch prints of it; `cols`: the room its terminal gives a line, which the watch tells linesOf too. */
const watched = (s, cols) => observe(newMemory(), viewOf(s)).flatMap((b) => linesOf(b, cols ? { width: cols } : {})).map((pieces) => paint(pieces, cols ? { cols } : {}));
/** Whether a line ends inside the words that say how many calls did not run: cut there, "실행되지 않음 1" reads as "실행되…", ran. */
const cutInside = (line, said) => [...said].some((_, i) => /[^\d ]/.test(said.slice(0, i)) && [' · ', '('].some((before) => line.endsWith(`${before}${said.slice(0, i)}…`)));

test('a step and a turn count the calls that did not run apart from the errors; the calls and their names stay in the count', () => {
  for (const [what, calls, { errors, denied }] of TABLE) {
    const [turn] = buildStory(sessionOf(calls)).turns;
    const step = turn.phases[0].steps.find((x) => x.denied);
    assert.deepEqual([step.errors, step.denied, turn.phases[0].errors, turn.phases[0].denied, turn.stats.errors, turn.stats.denied], [errors, denied, errors, denied, errors, denied], what);
  }
  const [turn] = buildStory(sessionOf(TABLE[1][1])).turns;
  assert.deepEqual([turn.phases[0].steps[0].count, turn.phases[0].steps[0].labels, turn.stats.tools, turn.stats.files], [2, ['a.js', 'pay.js'], 2, 1]);
});

test('the watch says of a step and of a turn how many calls did not run, after the errors', () => {
  for (const [what, calls, , ...said] of TABLE) {
    inBoth((lang, at) => {
      const lines = watched(sessionOf(calls)).join('\n');
      for (const phrase of said[at]) assert.ok(lines.includes(phrase), `${lang} ${what}: ${phrase} in\n${lines}`);
    });
  }
});

test('the page says it on the step\'s chip and in the turn\'s head, in the words and not in the colour of an error', () => {
  for (const [what, calls, { errors, denied }] of TABLE) {
    const [turn] = buildStory(sessionOf(calls)).turns;
    inBoth((lang) => {
      const drawn = draw({ type: Turn, props: { turn, defaultOpen: true }, children: [] });
      const said = t('turn.notRun', { n: denied });
      const chips = classed(drawn, 'chip');
      const chip = chips.find((c) => words(c).includes(said));
      assert.ok(chip, `${lang} ${what}: the chips say ${chips.map(words)}`);
      assert.equal(classed([chip], 'chip')[0].props.class, errors ? 'chip has-error' : 'chip', `${lang} ${what}: an error's look is an error's`);
      assert.deepEqual(classed([chip], 'chip-not-run').map(words), [said], `${lang} ${what}: in a look of their own (web/styles.css), whatever the chip's`);
      const [stats] = classed(drawn, 'turn-stats');
      const facts = stats.children.map((x) => [words(x), x.props.class ?? null]);
      const tail = facts.slice(-1 - (errors ? 1 : 0));
      assert.deepEqual(tail, [...(errors ? [[t('turn.errors', { n: errors }), 'bad']] : []), [said, null]], `${lang} ${what}`);
    });
  }
});

test('the chip opened, the row of a call that did not run is not drawn as an error, and one that failed is', () => {
  for (const [what, calls] of TABLE) {
    const [turn] = buildStory(sessionOf(calls)).turns;
    const at = turn.phases[0].steps.findIndex((x) => x.denied);
    const { items } = turn.phases[0].steps[at];
    states.push(true, false, at);      // the turn open, nothing unfolded, and in its phase that step's chip opened
    const drawn = draw({ type: Turn, props: { turn, defaultOpen: true, report: '' }, children: [] });
    assert.deepEqual(classed(drawn, 'item').map((n) => n.props.class), items.map((it) => (it.err && !it.denied ? 'item is-error' : 'item')), what);
    assert.ok(items.some((it) => it.denied), `${what}: a call that did not run is among them`);
  }
});

test('the deck\'s strip counts them out of the errors and says how many there are in the title of that count; none, no title', async () => {
  const strip = async (calls) => {
    const root = tmpDir('centaur-claude-');
    const f = calls(fake().prompt('고쳐줘').say('고칩니다')).end('고쳤습니다');
    writeTree(root, [f]);
    const now = T0 + 30 * 60_000;
    const state = new State(tmpDir('centaur-home-'), () => now);
    const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true });
    await index.scan();
    const d = liteOf(await index.detail(f.id));
    return () => classed(draw({ type: MetaStrip, props: { d, row: null, now, onRaw: null, detail: null, onDetail: noop, onTab: noop, onInfo: noop }, children: [] }), 'gauge')
      .filter((g) => words(g).startsWith(t('g.errors'))).map((g) => [words(g), g.props.title]);
  };
  const one = await strip((f) => edit(push(push(f, HUMAN), { error: 'Exit code 1\n! [rejected]' }), 'a.js'));
  inBoth(() => assert.deepEqual(one(), [[`${t('g.errors')}1/ 3`, t('turn.notRun', { n: 1 })]]));
  const none = await strip((f) => edit(f, 'a.js'));
  assert.deepEqual(none(), [[`${t('g.errors')}0/ 1`, undefined]]);
});

test('the cockpit\'s flow window says it of a turn, of the phase it was in, and of a folded run of automatic turns', async () => {
  const windowOf = async (s) => {
    const detail = { story: buildStory(s), commands: s.commands };
    const pending = [];
    const kept = {};
    const win = createFlow({ focus: () => s.id, label: () => 'shop-api', kept: () => kept, port: { detail: async () => detail }, track: (p) => { pending.push(p); return p; }, redraw: noop });
    for (let i = 0; i < 5; i += 1) await new Promise((r) => { setImmediate(r); });
    return { win, rows: (cols = 120) => win.render({ cols, rows: 30 }).map((row) => (Array.isArray(row) ? row : [row])) };
  };
  const plain = (row) => row.map((p) => (Array.isArray(p) ? p[1] : p)).join('');
  for (const [what, calls, { errors, denied }] of TABLE) {
    const { win, rows } = await windowOf(sessionOf(calls));
    inBoth((lang) => {
      const said = t('turn.notRun', { n: denied });
      const stats = t('ov.fl.stats', { tools: buildStory(sessionOf(calls)).turns[0].stats.tools, edits: buildStory(sessionOf(calls)).turns[0].stats.edits, errors });
      assert.ok(rows().some((r) => plain(r).includes(`${stats} · ${said}`)), `${lang} ${what}: ${rows().map(plain).join('\n')}`);
      for (let cols = 20; cols <= 100; cols += 1) for (const r of rows(cols)) assert.ok(!cutInside(plain(r), said), `${lang} ${what} at ${cols}: ${plain(r)}`);
    });
    win.key({ name: 'return' });
    const phase = rows().find((r) => /^ +· .*고칩니다$/.test(plain(r)));
    assert.equal(plain(phase).trim(), `· ${t('turn.notRun', { n: denied })} · 고칩니다`, `${what}: before the title, which a narrow row cuts`);
    assert.equal(phase.some((p) => p[0] === 'red'), errors > 0, `${what}: red is an error's`);
  }
  // Two automatic turns in one row, one of them with a call that did not run.
  const f = fake().prompt('go').end('네');
  push(f.wake('task', { taskId: 'b1' }), HUMAN).end('거부됨');
  f.wake('task', { taskId: 'b2' }).tool('Bash', { command: 'ls' }, { text: 'x' }).end('끝');
  const s = load(f);
  const fold = foldAuto(turnIndex(buildStory(s), { commands: s.commands })).find((r) => r.auto);
  assert.deepEqual(fold.stats, { tools: 2, edits: 0, errors: 0, denied: 1 });
  const { rows } = await windowOf(s);
  assert.ok(rows().some((r) => plain(r).includes(`${t('ov.fl.auto', { count: 2, from: 2, to: 3 })} · ${t('ov.fl.stats', fold.stats)} · ${t('turn.notRun', { n: 1 })}`)), rows().map(plain).join('\n'));
  for (let cols = 20; cols <= 100; cols += 1) for (const r of rows(cols)) assert.ok(!cutInside(plain(r), t('turn.notRun', { n: 1 })), `${cols}: ${plain(r)}`);
});

test('a row of the page\'s turn list marks it with a sign of another shape than an error\'s, which says how many; a fold does too', () => {
  const marksOf = (d) => classed(draw({ type: FlowTab, props: { d, now: T0, lookedAt: Infinity, onRaw: null, keys: null }, children: [] }), 'trow-marks')
    .map((n) => classed([n], 'trow-dot').map((i) => [i.props.class, i.props.title]));
  for (const [what, calls, { errors, denied }] of TABLE) {
    const s = sessionOf(calls);
    const d = { id: s.id, ...liteOf({ story: buildStory(s), commands: s.commands, files: [] }) };
    assert.equal(d.story.index[0].stats.denied, denied, what);
    inBoth((lang) => assert.deepEqual(marksOf(d), [[...(errors ? [['trow-dot', t('turn.errors', { n: errors })]] : []), ['trow-dot is-not-run', t('turn.notRun', { n: denied })]]], `${lang} ${what}`));
  }
  const f = fake().prompt('go').end('네');
  push(f.wake('task', { taskId: 'b1' }), HUMAN).end('거부됨');
  f.wake('task', { taskId: 'b2' }).end('끝').prompt('다음').end('네');
  const s = load(f);
  assert.deepEqual(marksOf({ id: s.id, ...liteOf({ story: buildStory(s), commands: s.commands, files: [] }) }), [[], [['trow-dot is-not-run', t('turn.notRun', { n: 1 })]], []]);
});

test('the digest says it after the errors, in the words of every surface', () => {
  for (const [what, calls, { errors, denied }] of TABLE) {
    const s = sessionOf(calls);
    const story = buildStory(s);
    for (const [lang, before, after] of [['ko', `오류 ${errors}`, '편집'], ['en', `errors ${errors}`, 'edits']]) {
      setLang(lang);
      const line = `${before} · ${t('turn.notRun', { n: denied })} · ${after}`;
      setLang('ko');
      const { text } = digestOf({ id: s.id, story, evidenceDetail: evidenceFor(s) }, { now: T0, fence: 'a1b2c3d4e5f6', lang });
      assert.ok(text.includes(line), `${lang} ${what}: ${text}`);
    }
  }
});

test('a subagent whose call did not run says it as it ends, as the session\'s own turn does', async () => {
  const root = tmpDir('centaur-claude-');
  const f = fake().prompt('나눠서').agent({ type: 'Explore', description: '거부된 편집', build: (a) => edit(a, 'pay.js', HUMAN).end('고쳤습니다') })
    .agent({ type: 'Explore', description: '읽기만', build: (a) => a.tool('Read', { file_path: `${P}a.js` }, { text: 'x' }).end('읽었습니다') }).end('끝');
  writeTree(root, [f]);
  const now = T0 + 30 * 60_000;
  const state = new State(tmpDir('centaur-home-'), () => now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true });
  await index.scan();
  const [refused, read] = (await index.detail(f.id)).agents;
  assert.deepEqual([refused.tools, refused.errors, refused.denied, 'denied' in read], [1, 0, 1, false]);
  const end = (a, cols = Infinity) => linesOf({ kind: 'agent', step: 'end', ts: T0, agents: [a] }, { width: cols }).map((p) => paint(p, { cols })).join('\n');
  const mem = newMemory();
  observe(mem, { ...viewOf(load(f)), agents: [{ ...refused, status: 'running' }] });
  const [seen] = observe(mem, { ...viewOf(load(f)), agents: [refused] }).filter((b) => b.kind === 'agent').flatMap((b) => b.agents);
  assert.equal(seen.denied, 1, 'the feed carries it');
  inBoth(() => {
    assert.ok(end(seen).includes(`${t('turn.tools', { n: 1 })} · ${t('turn.notRun', { n: 1 })}`), end(seen));
    for (let cols = 20; cols <= 100; cols += 1) assert.ok(!cutInside(end(seen, cols), t('turn.notRun', { n: 1 })), `${cols}: ${end(seen, cols)}`);
    states.push({ agents: [refused, read], background: [] }, '', null, '');
    const cells = all(draw({ type: JobsTab, props: { d: { id: f.id }, now }, children: [] })).filter((n) => n.type === 'td' && n.props.class === 'num').map(words);
    assert.deepEqual(cells, [`1 ${t('turn.notRun', { n: 1 })}`, '1'], 'and the page, in its list of subagents');
  });
});

test('a turn with no such call is what it was: no key for it in the story, the turn list or a folded row, and no word on any line', () => {
  const s = load(push(edit(fake().prompt('고쳐줘').say('고칩니다'), 'a.js'), { error: 'Exit code 1\n! [rejected]' }).end('끝'));
  const story = buildStory(s);
  assert.ok(!JSON.stringify([story, liteOf({ story, commands: s.commands, files: [] })]).includes('denied'));
  assert.deepEqual(turnIndex(story)[0].stats, { tools: 2, edits: 1, errors: 1 });
  inBoth((lang) => {
    const text = [watched(s).join('\n'), draw({ type: Turn, props: { turn: story.turns[0], defaultOpen: true }, children: [] }).map(words).join('\n')].join('\n');
    assert.ok(!text.includes(lang === 'ko' ? '실행되지 않음' : 'not run'), text);
  });
});

test('at 80 columns the watch says each of them whole, whatever the names of the files; at 60 it still says how many of a step\'s, and at no width does a line end inside the words', () => {
  for (const [what, calls, { denied }, ...said] of TABLE) {
    const s = sessionOf(calls);
    inBoth((lang, at) => {
      // An 80-column terminal gives a line 79 cells (watch.js: one short of its width).
      const lines = watched(s, 79);
      for (const phrase of said[at]) assert.ok(lines.some((l) => l.includes(phrase)), `${lang} ${what}: ${phrase} in\n${lines.join('\n')}`);
      const count = said[at][0].slice(0, said[at][0].indexOf(')') + 1);
      assert.ok(watched(s, 60).some((l) => l.includes(count)), `${lang} ${what}: ${count} in\n${watched(s, 60).join('\n')}`);
      for (let cols = 20; cols <= 100; cols += 1) {
        for (const l of watched(s, cols)) {
          assert.ok(cells(l) <= cols, `${lang} ${what} at ${cols}: ${l}`);
          assert.ok(!cutInside(l, t('turn.notRun', { n: denied })), `${lang} ${what} at ${cols}: ${l}`);
        }
      }
    });
  }
});

test('the names of a step\'s files take the room its counts and its time leave: cut first, and gone before any count is', () => {
  const s = sessionOf((f) => push(edit(edit(f, 'refund-calculator.test.js'), 'payment-adapter.js'), HUMAN));
  const stepAt = (cols) => watched(s, cols).find((l) => l.includes(t('cls.edit')))?.trim();
  const at = (widths) => widths.map(stepAt);
  const full = '편집 2 (refund-calculator.test.js, payment-adapter.js) · 실행 1 (실행되지 않음 1) · 3초';
  assert.deepEqual(at([undefined, 8 + cells(full), 7 + cells(full), 79, 51, 50, 47, 42, 41]), [full, full,
    '편집 2 (refund-calculator.test.js, payment-adapter.…) · 실행 1 (실행되지 않음 1) · 3초',
    '편집 2 (refund-calculator.test.js, p…) · 실행 1 (실행되지 않음 1) · 3초',
    '편집 2 (…) · 실행 1 (실행되지 않음 1) · 3초',
    '편집 2 · 실행 1 (실행되지 않음 1) · 3초', '편집 2 · 실행 1 (실행되지 않음 1) · 3초',
    '편집 2 · 실행 1 (실행되지 않음 1)…', '편집 2 · 실행 1…']);
  inBoth((lang) => { if (lang === 'en') assert.equal(stepAt(79), 'Edit 2 (refund-calculator.test.js, payment-a…) · Run 1 (1 not run) · 3s'); });
});
