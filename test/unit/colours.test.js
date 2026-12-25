// One colour meaning on every surface (D78): the terminals' colours for a state are the page's — working (●) has no
// colour, needs you (⚑) bold yellow as the page's amber, your turn (◆) bold green as the page's green (--land), at rest
// (○) dim — and nothing else takes a state's colour: a piece that carries a state's glyph is drawn in that state's style
// only, a session's tag is drawn in colours no state has, a signal's first level is not the yellow of the human being
// needed, and the tab's ring (OSC 9;4) has the hook's three shapes. A table here, so no refactor puts the old colours back
// without a test saying so.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import * as words from '../../web/js/words.js';
import { setLang } from '../../web/js/i18n.js';
import { linesOf, awayRows } from '../../src/cli/lines.js';
import { chime } from '../../src/core/fleet.js';
import { createScreen } from '../../src/cli/tty/screen.js';
import { RING } from '../../src/hooks/signals.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const NOW = 1_000_000_000;
const { STATE_STYLE, STATE_GLYPH } = words;

/** A style's colours: its words other than bold and dim. */
const hues = (style) => String(style ?? '').split(/\s+/).filter((w) => w && w !== 'bold' && w !== 'dim');
/**
 * The colours a state or the alarm says somewhere: the terminals' state styles, the page's working (--air, blue: the
 * colour dj's terminal schemes give working too) and the alarm's red.
 */
const SAID = new Set([...Object.values(STATE_STYLE).flatMap(hues), 'blue', 'red']);
const STATE_OF_GLYPH = Object.fromEntries(Object.entries(STATE_GLYPH).map(([s, g]) => [g, s]));

/** Every piece that carries a state's glyph in another style than that state's, by where it was drawn. */
function glyphsOffStyle(pieces, where) {
  const wrong = [];
  for (const p of pieces ?? []) {
    if (!Array.isArray(p)) continue;
    for (const ch of String(p[1] ?? '')) {
      const state = STATE_OF_GLYPH[ch];
      if (state && p[0] !== STATE_STYLE[state]) wrong.push(`${where}: ${ch} drawn '${p[0]}', ${state} is '${STATE_STYLE[state]}' (${JSON.stringify(p[1])})`);
    }
  }
  return wrong;
}

test('the states\' terminal styles say what the page says: working has no colour, needs you bold yellow, your turn bold green, at rest dim', () => {
  assert.deepEqual(STATE_STYLE, { working: '', needs_you: 'bold yellow', your_turn: 'bold green', idle: 'dim' });
  // The one-line shape dj-assets' tower_check reads (contract `state-terminal-words`).
  assert.match(read('web/js/words.js'), /^export const STATE_STYLE = \{ working: '[^']*', needs_you: '[^']*', your_turn: '[^']*', idle: '[^']*' \};$/m);
});

test('a session\'s tag is drawn in colours no state and no alarm has, from one list the watch and the cockpit share', () => {
  assert.ok(Array.isArray(words.TAG_STYLES) && words.TAG_STYLES.length > 0, 'words.js exports TAG_STYLES');
  for (const style of words.TAG_STYLES) {
    assert.ok(!Object.values(STATE_STYLE).includes(style), `tag style '${style}' is a state's style`);
    assert.deepEqual(hues(style).filter((h) => SAID.has(h)), [], `tag style '${style}'`);
  }
  for (const file of ['src/cli/watch.js', 'src/cli/cockpit/app.js']) {
    const src = read(file);
    assert.doesNotMatch(src, /const TAG_STYLES\s*=/, `${file} keeps no copy of its own`);
    assert.match(src, /TAG_STYLES/, `${file} draws its tags from words.js`);
  }
});

test('a signal\'s levels: the first is neither a state\'s colour nor the alarm, the second the alarm, the third needs you; the context figure the same', () => {
  const style = (level, code = 'review') => words.signalLabel(code, 2, level)[0][0];
  for (const [what, s] of [['signal level 1', style(1)], ['context 80–91 %', words.contextStyle(80)], ['context 91 %', words.contextStyle(91)],
    ['a signal with no level', words.signalLabel('review', null)[0][0]]]) {
    assert.ok(!Object.values(STATE_STYLE).includes(s), `${what}: '${s}' is a state's style`);
    assert.deepEqual(hues(s).filter((h) => SAID.has(h)), [], `${what}: '${s}'`);
  }
  assert.deepEqual([style(2, 'error_loop'), style(2, 'blocked_loop')], ['red', 'red']);
  assert.equal(words.contextStyle(92), 'red');
  assert.equal(style(3, 'question'), STATE_STYLE.needs_you);
  assert.equal(words.contextStyle(79), 'dim');
});

test('a piece that carries a state\'s glyph is drawn in that state\'s style only — the shared words and the stream\'s lines', () => {
  setLang('ko');
  const wrong = [];
  const STATES = Object.keys(STATE_STYLE);
  for (const s of STATES) {
    wrong.push(...glyphsOffStyle(words.stateLabel(s, 'inferred'), `stateLabel ${s}`));
    wrong.push(...glyphsOffStyle(words.liveLine({ state: s, since: NOW - 60_000, turnStart: NOW - 60_000, evidence: 'na' }, NOW), `liveLine ${s}`));
    for (const width of [200, 40, 12, 4]) {
      const approvals = s === 'needs_you' ? [{ rule: 'git push', deadline: NOW + 60_000 }] : [];
      wrong.push(...glyphsOffStyle(words.glanceLine({ label: 'shop-api', state: s, since: NOW - 60_000, approvals, unread: true, evidence: 'na' }, NOW, { width }), `glanceLine ${s} ${width}`));
    }
  }
  const entries = STATES.map((s, i) => ({ id: s, badge: i + 1, label: `s-${s}`, state: s, since: NOW - 60_000, unread: s === 'your_turn' }));
  for (const width of [200, 40, 16]) wrong.push(...glyphsOffStyle(words.fleetLine({ entries }, { now: NOW, width }), `fleetLine ${width}`));
  wrong.push(...glyphsOffStyle(words.fleetLine({ counts: { needs_you: 1, working: 2, your_turn: 1, idle: 3, approvals: 1, queued: 2 } }, { width: 200 }), 'fleet counts'));
  // The stream: a turn's end in every way it ends, a turn handed back, a wait, an approval asked.
  const beats = [
    { kind: 'end', sid: 'a', ts: NOW, report: '끝났습니다', stats: {}, yourTurn: true },
    { kind: 'end', sid: 'a', ts: NOW, state: 'interrupted', report: null, stats: {} },
    { kind: 'end', sid: 'a', ts: NOW, failed: true, report: 'API 오류', stats: {} },
    { kind: 'end', sid: 'a', ts: NOW, until: NOW + 3_600_000, report: null, stats: {} },
    { kind: 'wake', sid: 'a', ts: NOW, wake: 'task_done', report: '확인', ms: 1000, yourTurn: true },
    { kind: 'signal', sid: 'a', ts: NOW, code: 'question', level: 3, needsYou: true, text: '어느 쪽?' },
    { kind: 'approval', sid: 'a', ts: NOW, step: 'requested', head: 'git push' },
  ];
  for (const beat of beats) for (const line of linesOf(beat)) wrong.push(...glyphsOffStyle(line, `linesOf ${beat.kind} ${beat.state ?? (beat.failed ? 'failed' : beat.until ? 'limited' : '')}`));
  // The cockpit's recap when the human is back: who waited (⚑), what reported (◆), and the rest.
  const digest = { waiting: 2, reports: 3, withdrawn: 1, agentsEnded: 1, agentsFailed: 1, delivered: 2, held: 1, health: 1 };
  for (const row of awayRows(digest, 11 * 60_000)) wrong.push(...glyphsOffStyle(row, 'awayRows'));
  const glyphs = awayRows(digest, 11 * 60_000).flat().filter((p) => Array.isArray(p) && /[⚑◆]/.test(p[1] ?? ''));
  assert.ok(glyphs.length >= 2, `the recap says ⚑ and ◆: ${JSON.stringify(awayRows(digest, 11 * 60_000))}`);
  assert.deepEqual(wrong, []);
});

test('the stream\'s warning line for a first-level signal (context 85%) is in no state\'s colour', () => {
  setLang('ko');
  const [[, , [style, text]]] = linesOf({ kind: 'signal', sid: 'a', ts: NOW, code: 'context_high', level: 1, n: 85 });
  assert.match(text, /^⚠ /);
  assert.deepEqual(hues(style).filter((h) => SAID.has(h)), [], `'${style}' is a state's or the alarm's colour`);
  const [[, , [hot]]] = linesOf({ kind: 'signal', sid: 'a', ts: NOW, code: 'context_high', level: 2, n: 95 });
  assert.equal(hot, 'red', 'the second level is the alarm');
});

test('what says it is the human\'s turn is drawn as your turn is: the rule under a turn, the report\'s ◆, the fleet\'s "보고", an answer come back', () => {
  setLang('ko');
  const styleOf = (lines, needle) => lines.flat().find((p) => Array.isArray(p) && String(p[1]).includes(needle))?.[0];
  const end = linesOf({ kind: 'end', sid: 'a', ts: NOW, report: '끝났습니다', stats: {}, yourTurn: true });
  assert.equal(styleOf(end, '◆'), STATE_STYLE.your_turn, 'the report');
  assert.equal(styleOf(end, '────'), STATE_STYLE.your_turn, 'the rule under the turn');
  const fleet = words.fleetLine({ entries: [{ id: 'b', badge: 3, label: 'web', state: 'your_turn', since: NOW - 60_000, unread: true }] }, { now: NOW, width: 200 });
  assert.equal(styleOf([fleet], ' 보고'), STATE_STYLE.your_turn, 'the fleet badge\'s report tag');
  const assist = linesOf({ kind: 'assist', sid: 'a', ts: NOW, step: 'ready', of: 'brief' });
  assert.equal(styleOf(assist, '✦'), STATE_STYLE.your_turn, 'an assisting session\'s answer to read');
  // A turn that ended badly keeps its words' colour beside the ◆.
  const failed = linesOf({ kind: 'end', sid: 'a', ts: NOW, failed: true, report: null, stats: {} });
  assert.equal(failed[0].find((p) => Array.isArray(p) && p[0] === 'red')?.[0], 'red', JSON.stringify(failed[0]));
});

test('your turn\'s style is said only as STATE_STYLE.your_turn: no other line borrows bold green (a success is green)', () => {
  const files = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
    .flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name)) : d.name.endsWith('.js') ? [path.join(dir, d.name)] : []));
  const borrowed = [];
  for (const file of [...files('src'), ...files('web/js')]) {
    const lines = read(file).split('\n');
    lines.forEach((l, i) => { if (/'bold green'/.test(l) && !/^export const STATE_STYLE = /.test(l)) borrowed.push(`${file}:${i + 1}`); });
  }
  assert.deepEqual(borrowed, []);
});

test('the page draws no piece in a colour that is not a state\'s or the alarm\'s: green is your turn\'s ink, yellow needs you\'s, and no other colour borrows them', () => {
  const css = read('web/styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({ selectors: m[1].split(',').map((x) => x.trim()), body: m[2] }));
  const colourOf = (word) => rules.find((r) => r.selectors.includes(`.pieces .is-${word}`))?.body.match(/color:\s*var\(--([\w-]+)\)/)?.[1] ?? null;
  assert.deepEqual(['green', 'yellow', 'red', 'dim'].map(colourOf), ['land-ink', 'hold-ink', 'alarm-ink', 'pencil']);
  for (const word of ['cyan', 'magenta', 'blue']) assert.equal(colourOf(word), null, `.pieces .is-${word} takes a state's ink`);
});

/** The fleet's entries for chime(): one session per given state; `unread` marks a your-turn one's report as not read. */
const fleetOf = (...states) => ({ entries: states.map((s, i) => ({ id: `s${i}`, badge: i + 1, label: `s${i}`, state: s.replace('+unread', ''), unread: s.endsWith('+unread'), since: NOW - 1000 })) });

/**
 * The OSC 9;4 state a screen writes under Windows Terminal when the taskbar goes to `state` from another one, or null
 * when it writes none.
 */
async function ringOf(state) {
  const writes = [];
  const out = Object.assign(new EventEmitter(), { isTTY: true, columns: 80, rows: 24, write(d, cb) { writes.push(String(d)); cb?.(); return true; } });
  const screen = createScreen({ out, now: () => NOW, color: false, wt: true, sync: 'off', cursorRow: 'keep', resizeDelayMs: 0, pollMs: 0 });
  screen.taskbar(state === 'indeterminate' ? 'warning' : 'indeterminate');
  await screen.flush();
  const from = writes.length;
  screen.taskbar(state);
  await screen.flush();
  const m = /\u001b\]9;4;(\d+)(?:;(\d+))?\u0007/.exec(writes.slice(from).join(''));
  return m ? m[1] : null;
}
const hookState = (seq) => /\u001b\]9;4;(\d+)/.exec(seq)[1];

test('the cockpit\'s tab ring has the hook\'s three shapes: a spinning ring while one works, the warning bar while one needs you, else none', async () => {
  assert.equal(chime(null, fleetOf('needs_you', 'working', 'your_turn+unread')).taskbar, 'warning');
  assert.equal(chime(null, fleetOf('working', 'your_turn+unread')).taskbar, 'indeterminate', 'an unread report is not a bar of its own');
  assert.equal(chime(null, fleetOf('your_turn+unread', 'idle')).taskbar, 'none');
  assert.equal(chime(null, fleetOf('idle')).taskbar, 'none');
  // The OSC 9;4 states the screen writes for them are the hook's (src/hooks/signals.js RING): 4 warning, 3 busy, 0 none.
  assert.deepEqual(await Promise.all(['warning', 'indeterminate', 'none'].map(ringOf)), [hookState(RING.needs), hookState(RING.busy), hookState(RING.clear)]);
  // The old error bar (2) and paused bar are no state of the screen's any more.
  assert.deepEqual(await Promise.all(['error', 'paused'].map(ringOf)), [null, null]);
});
