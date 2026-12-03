// Wrong-pane typing (SPEC §2.1 S4, Appendix B), through the real machines: prose meant for another window — this repository's
// README, docs and interface strings, and a block of commit hashes and short hash tokens like a5ee4 — at four typing speeds,
// ending with the habits people have (Enter, Ctrl+S once or twice, Ctrl+C twice), lands in the cockpit. Nothing may act: no
// decision, no directive, no memo, no pin, no page, no quit. The same model without the confirm code does act, so the test
// can fail; every deliberate sequence §6.3 names does act; and the analysis bound per accidental burst stays below 1e-6
// over the docs, over the hashes alone and over random hex — the worst prose there is for a code of digits.
//
// The episodes come from mulberry32, which is exact in doubles (Math.imul): a generator whose state loses bits repeats
// after a few thousand states and tests far fewer offsets than it seems to. WRONGPANE_EPISODES sets the episodes per
// configuration (28 configurations); 35,715 gives the 1,000,000-episode run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMMANDS, newKeys, step, QUIET_ACT_MS, CONFIRM_QUIET_MS, CONFIRM_MAX_MS, LOCK_WINDOW_MS, QUIET_VIEW_MS } from '../../src/core/keymap.js';
import { QUIET_MS, CODE_LENGTH, CODE_QUIET_MS, CODE_MAX_MS } from '../../src/core/arming.js';
import { createApproveOverlay } from '../../src/cli/tty/approve.js';

/** mulberry32: 32-bit state, every step exact in doubles. */
function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Lines like `git log --oneline` and prose that quotes hashes: digits right after a, d, c, o, b — the worst prose there is. */
function hashes(n) {
  const r = mulberry32(11);
  const hex = (k) => Array.from({ length: k }, () => '0123456789abcdef'[Math.floor(r() * 16)]).join('');
  const words = 'fix the gate reads tmux window docs arming binds to card test merge verify round see after before measured'.split(' ');
  const subject = () => Array.from({ length: 3 + Math.floor(r() * 6) }, () => words[Math.floor(r() * words.length)]).join(' ');
  const out = ['a5ee4 b5 c8 P4 d2 o7 q3 T9 — the tokens of VERIFICATION, a5ee4c1 and d29c3f0, typed as they stand.'];
  for (let i = 0; i < n; i += 1) {
    out.push(`${hex(7)} ${subject()}`);
    if (i % 5 === 0) out.push(`commit ${hex(40)}`);
    if (i % 4 === 0) out.push(`${subject()} (${hex(7)}, ${hex(5)}) and ${hex(7)}.`);
  }
  return out.join('\n');
}

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const docs = ['README.md', 'CLAUDE.md', ...fs.readdirSync(path.join(root, 'docs')).filter((f) => f.endsWith('.md')).sort().map((f) => `docs/${f}`), 'web/js/i18n.js'];
const corpus = `${docs.map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n')}\n${hashes(400)}`;
const SIZE = { cols: 120, rows: 40 };
const EPISODES = Math.max(1, Number(process.env.WRONGPANE_EPISODES) || 1000);
const LENGTH = 200;
const MEANS = [120, 150, 400, 800];
const SIGMA = 0.45;

// The judges' model (Appendix B): a fixed seed, 200-character episodes at a random offset, lognormal gaps with σ 0.45.
const rnd = mulberry32(20261203);
const gauss = () => { let u = 0; let v = 0; while (!u) u = rnd(); while (!v) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

// Keys as the decoder hands them over (SPEC §3.9). A lone jamo carries its 2-beolsik key.
const JAMO = { ㅂ: 'q', ㅈ: 'w', ㄷ: 'e', ㄱ: 'r', ㅅ: 't', ㅛ: 'y', ㅕ: 'u', ㅑ: 'i', ㅐ: 'o', ㅔ: 'p', ㅁ: 'a', ㄴ: 's', ㅇ: 'd', ㄹ: 'f', ㅎ: 'g', ㅗ: 'h', ㅓ: 'j', ㅏ: 'k', ㅣ: 'l', ㅋ: 'z', ㅌ: 'x', ㅊ: 'c', ㅍ: 'v', ㅠ: 'b', ㅜ: 'n', ㅡ: 'm' };
const base = { text: '', ctrl: false, meta: false, shift: false, burst: false, paste: false, escape: false, hangul: null, latin: null };
const key = (name, at, extra) => ({ ...base, name, at, ...extra });
function keyOfChar(c, at) {
  if (c === '\n') return key('return', at);
  if (c === '\t') return key('tab', at);
  if (c === ' ') return key('space', at, { text: ' ' });
  const code = c.codePointAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return key(c, at, { text: c, hangul: 'syllable' });
  if (code >= 0x3131 && code <= 0x318e) return key(c, at, { text: c, hangul: 'jamo', latin: JAMO[c] ?? null });
  if (/^[A-Z]$/.test(c)) return key(c.toLowerCase(), at, { text: c, shift: true });
  if (code < 0x20) return null;
  return key(c, at, { text: c });
}

const CARD = { id: 'a1', sessionId: 's-2', label: 'mobile-app', tool: 'Bash', command: 'git push --force-with-lease origin release/2.4', segment: 'git push --force-with-lease origin release/2.4',
  rule: 'force-push', why: 'Overwrites history on the remote.', cwd: '/work/mobile-app', requestedAt: 0, deadline: 3_600_000, timeoutSec: 3600, decision: null };

/**
 * The cockpit as P8 drives these machines: every key through step(); the approval window, when open, takes the key and
 * step's answer; the keys typed into its reason editor go to typed(); an editor collects text; acts are counted. `noCode`:
 * the same cockpit with the confirm code removed — a confirm line acts at once, and arming decides at once.
 */
function cockpit({ rand, overlayOpen = false, noCode = false, at = 0 }) {
  let clock = at;
  const acts = [];
  const overlay = createApproveOverlay({ now: () => clock, rand, onDecide: (id, decision) => { acts.push(decision); return { ok: true }; } });
  overlay.cards([CARD]);
  let s = newKeys({ rand });
  let mode = 'normal';
  let open = null;            // the overlay open: 'approval' or another
  let editor = null;          // the editor open
  let text = '';
  const showApproval = () => { mode = 'overlay'; open = 'approval'; overlay.open(clock); overlay.render(SIZE); };
  if (overlayOpen) showApproval();
  // The reason editor sits in the footer while the window stays open: leaving it redraws the window, it does not open it again.
  const back = () => { if (editor === 'reason') { mode = 'overlay'; open = 'approval'; overlay.render(SIZE); } else { mode = 'normal'; open = null; } editor = null; text = ''; };
  return {
    acts,
    lastOut: null,
    overlay,
    press(k) {
      clock = k.at;
      const was = mode;
      if (editor === 'reason') overlay.typed(k.at);
      const r = step(s, k, { now: clock, mode, overlay: open, editorText: text, editor, armed: overlay.armed() });
      s = r.s;
      const out = r.out;
      this.lastOut = out;
      if (out?.kind === 'act' || (noCode && out?.kind === 'confirm')) acts.push(out.id);
      if (was === 'overlay' && open === 'approval') {
        const res = overlay.key(k, out);
        if (noCode && res.armed) acts.push(res.armed);
        if (res.close) { mode = 'normal'; open = null; }
        if (res.edit === 'reason') { mode = 'edit'; editor = 'reason'; text = res.text ?? ''; }
        return out;
      }
      if (!out) return out;
      if (was === 'edit' && (out.kind === 'act' || (noCode && out.kind === 'confirm'))) back();
      if (out.kind === 'edit' && was === 'edit' && !k.ctrl && !k.meta) text += k.name === 'return' ? '\n' : k.text;
      if (out.kind !== 'command') return out;
      if (was === 'normal') {
        if (out.id === 'overlay.approval') showApproval();
        else if (out.id.startsWith('overlay.')) { mode = 'overlay'; open = out.id; }
        else if (COMMANDS[out.id] === 'open') { mode = 'edit'; editor = out.id; text = ''; }
      } else if (was === 'overlay' && out.id === 'overlay.close') { mode = 'normal'; open = null; }
      else if (was === 'edit' && out.id === 'edit.close') back();
      else if (was === 'edit' && out.id === 'approve.denyNote') {
        const armed = overlay.reason(text, clock);
        if (noCode && armed.armed) acts.push(armed.armed);
        back();
      }
      return out;
    },
  };
}

/** One episode: prose from a random place in the corpus at one speed, then a habit. */
function episode(mean, habit) {
  const from = Math.floor(rnd() * (corpus.length - LENGTH));
  const keys = [];
  let t = 60_000;
  for (const c of corpus.slice(from, from + LENGTH)) {
    t += Math.max(20, mean * Math.exp(SIGMA * gauss()));
    const k = keyOfChar(c, t);
    if (k) keys.push(k);
  }
  const ctrl = (name, at) => key(name, at, { ctrl: true });
  if (habit === 'enter') keys.push(key('return', t + 300 + rnd() * 900));
  if (habit === 'save') keys.push(ctrl('s', t + 600 + rnd() * 1900));
  if (habit === 'save2') { const a = t + 600 + rnd() * 1900; keys.push(ctrl('s', a), ctrl('s', a + 150 + rnd() * 900)); }
  if (habit === 'ctrlc2') { const a = t + 300 + rnd() * 900; keys.push(ctrl('c', a), ctrl('c', a + 150 + rnd() * 600)); }
  return keys;
}

function simulate({ mean, habit, overlayOpen = false, noCode = false, n = EPISODES }) {
  let acted = 0;
  const what = {};
  for (let i = 0; i < n; i += 1) {
    const c = cockpit({ rand: rnd, overlayOpen, noCode });
    for (const k of episode(mean, habit)) c.press(k);
    if (c.acts.length) acted += 1;
    for (const a of c.acts) what[a] = (what[a] ?? 0) + 1;
  }
  return { acted, what };
}

test('the generator is exact: no short cycle, and the episodes start from as many offsets as there are episodes', () => {
  const r = mulberry32(20261203);
  const first = r();
  let back = 0;
  for (let i = 1; i <= 200_000 && !back; i += 1) if (r() === first) back = i;
  assert.equal(back, 0, `the first value came back after ${back} steps`);
  const o = mulberry32(7);
  const offsets = new Set(Array.from({ length: 28_000 }, () => Math.floor(o() * (corpus.length - LENGTH))));
  assert.ok(offsets.size > 26_000, String(offsets.size));
});

test('wrong-pane typing: 0 acts at every speed with every habit, and with the approval window open', (t) => {
  const t0 = performance.now();
  const lines = [];
  let total = 0;
  for (const mean of MEANS) {
    for (const habit of [null, 'enter', 'save', 'save2', 'ctrlc2']) {
      const r = simulate({ mean, habit });
      total += EPISODES;
      lines.push(`${mean} ms, ${habit ?? 'none'}: ${r.acted}/${EPISODES} ${JSON.stringify(r.what)}`);
      assert.equal(r.acted, 0, `${mean} ms, habit ${habit}: ${JSON.stringify(r.what)}`);
    }
    for (const habit of [null, 'save2']) {
      const r = simulate({ mean, habit, overlayOpen: true });
      total += EPISODES;
      lines.push(`${mean} ms, approval window open, ${habit ?? 'none'}: ${r.acted}/${EPISODES} ${JSON.stringify(r.what)}`);
      assert.equal(r.acted, 0, `${mean} ms with the approval window open, habit ${habit}: ${JSON.stringify(r.what)}`);
    }
  }
  t.diagnostic(`0 acts in ${total} episodes of ${LENGTH} characters in ${Math.round(performance.now() - t0)} ms (${corpus.length} characters of corpus)`);
  for (const line of lines) t.diagnostic(line);
});

test('the test can fail: the same cockpit without the confirm code acts on wrong-pane typing', (t) => {
  const r = simulate({ mean: 400, habit: 'save2', noCode: true });
  t.diagnostic(`without the code: ${r.acted}/${EPISODES} ${JSON.stringify(r.what)}`);
  assert.ok(r.acted > 0, JSON.stringify(r.what));
  const o = simulate({ mean: 800, habit: null, overlayOpen: true, noCode: true });
  t.diagnostic(`without the code, approval window open: ${o.acted}/${EPISODES} ${JSON.stringify(o.what)}`);
});

// ── the analysis bound: how likely one accidental burst is to act, over every place it could start ──

// Standard normal CDF (Abramowitz–Stegun 26.2.17, error below 7.5e-8).
function phi(x) { const k = 1 / (1 + 0.2316419 * Math.abs(x)); const d = 0.3989423 * Math.exp(-x * x / 2); const p = d * k * (0.3193815 + k * (-0.3565638 + k * (1.781478 + k * (-1.821256 + k * 1.330274)))); return x > 0 ? 1 - p : p; }
/** P(a gap ≥ x ms) under the model: max(20, mean · e^(σZ)). */
const atLeast = (mean, x) => (x <= 20 ? 1 : 1 - phi(Math.log(x / mean) / SIGMA));

/**
 * An upper bound on P(an episode acts), averaged over every start in `text`. A key can start a decision or a confirm line
 * only if it is one of a d c o b P T q, typed after a pause (QUIET; or it is the episode's first key), and nothing locked
 * the keys before it; it acts only if the next key comes CODE_QUIET to CODE_QUIET + the longest window later and it and
 * the keys after it are the code's CODE_LENGTH digits, each drawn 2–9 (1 in 8). Two strays within LOCK_WINDOW lock every key but
 * Esc, which prose does not type: the bound counts only disjoint pairs, each independent of the others, and drops the
 * lock whenever an overlay whose keys are no strays may have opened (h g p w s ?) until q could have closed it.
 * `mech` overrides the mechanism to show that the bound can fail.
 */
function bound(text, mean, mech = {}) {
  const { arm = Math.max(QUIET_MS, QUIET_ACT_MS), quiet = Math.min(CODE_QUIET_MS, CONFIRM_QUIET_MS), window = Math.max(CODE_MAX_MS, CONFIRM_MAX_MS), digits = CODE_LENGTH } = mech;
  const ARM = new Set([...'adcobPTq']);
  const VIEW = new Set([...'0123456789fvhgpwsy?']);
  const OPEN = new Set([...'inmMe']);
  const OUT = new Set([...'cobPT']);
  const NONE = new Set([...'adqjk[]']);
  const OPENER = new Set([...'hgpws?']);
  const kind = (c) => {
    const cp = c.codePointAt(0);
    if (c === '\t' || (cp >= 0x3131 && cp <= 0x318e)) return 'none';
    if (cp < 0x20 && c !== '\n') return 'skip';
    if (VIEW.has(c)) return 'view';
    if (OPEN.has(c)) return 'def';        // a stray, or an editor opened: no act after it either way
    if (OUT.has(c)) return 'quiet';
    if (NONE.has(c)) return 'none';
    return 'def';                         // space, Enter, other letters, punctuation, Hangul syllables
  };
  const pArm = atLeast(mean, arm);
  const pCode = atLeast(mean, quiet) - atLeast(mean, quiet + window);
  const stray = { def: 1, view: 1 - atLeast(mean, QUIET_VIEW_MS), quiet: 1 - atLeast(mean, QUIET_ACT_MS), none: 0, skip: 0 };
  const strayClose = { def: 1 - atLeast(mean, LOCK_WINDOW_MS), view: 1 - atLeast(mean, QUIET_VIEW_MS), quiet: 1 - atLeast(mean, QUIET_ACT_MS), none: 0, skip: 0 };
  const N = text.length;
  const kinds = Array.from(text, kind);
  // a: the chance the key at p starts something that the keys after it can finish
  const a = new Float64Array(N);
  for (let p = 0; p < N; p += 1) {
    if (!ARM.has(text[p])) continue;
    let q = p + 1;
    let skipped = false;
    let ok = true;
    for (let i = 0; i < digits && ok; i += 1) {
      while (q < N && kinds[q] === 'skip') { q += 1; skipped = true; }
      ok = q < N && text[q] >= '2' && text[q] <= '9';
      q += 1;
    }
    if (ok) a[p] = (skipped ? 1 : pCode) * 8 ** -digits;
  }
  // last[i]: the last key at or before i that can start something (-1: none). A burst adds only up to its last such key.
  const last = new Int32Array(N);
  for (let p = 0, l = -1; p < N; p += 1) { if (a[p]) l = p; last[p] = l; }
  let total = 0;
  for (let from = 0; from < N - LENGTH; from += 1) {
    const end = last[from + LENGTH - 1] - from;
    if (end < 0) continue;
    let free = 1;               // an upper bound on P(nothing locked the keys yet)
    let open = false;
    let used = -1;
    let e = 0;
    for (let j = 0; j <= end && free > 1e-40; j += 1) {
      const p = from + j;
      if (a[p]) e += free * (j === 0 || kinds[p - 1] === 'skip' || text[p - 1] === '\t' ? 1 : pArm) * a[p];
      if (j >= 1 && !open && used < j - 1 && !'ad'.includes(text[p - 1]) && !(j >= 2 && 'ad'.includes(text[p - 2]))) {
        const s0 = j - 1 === 0 ? (kinds[p - 1] === 'def' ? 1 : 0) : stray[kinds[p - 1]];
        const lock = s0 * strayClose[kinds[p]];
        if (lock > 0) { free *= 1 - lock; used = j; }
      }
      if (OPENER.has(text[p])) open = true; else if (text[p] === 'q') open = false;
    }
    total += e;
  }
  return total / (N - LENGTH);
}

/** Random hexadecimal digits, as a hash, a UUID or a dump typed in the wrong window: a letter a–d before digits 2–9 at every turn. */
function hex(n, seed) {
  const r = mulberry32(seed);
  return Array.from({ length: n }, () => '0123456789abcdef'[Math.floor(r() * 16)]).join('');
}

test('the analysis bound: below 1e-6 per accidental burst at every speed, over the docs, the hashes alone and random hex', (t) => {
  const texts = [['docs and hashes', corpus], ['the hashes alone', hashes(400)], ['random hex', hex(60_000, 5)], ['random hex, another seed', hex(60_000, 6)]];
  for (const [name, text] of texts) {
    for (const mean of MEANS) {
      const b = bound(text, mean);
      t.diagnostic(`${name}, ${mean} ms: at most ${b.toExponential(2)} per burst`);
      assert.ok(b <= 1e-6, `${name}, ${mean} ms: ${b}`);
    }
  }
  // the bound can fail: one digit 0.4 s after the key, as before
  const before = bound(corpus, 800, { quiet: 400, window: 4600, digits: 1 });
  t.diagnostic(`one digit 0.4–5 s after the key: at most ${before.toExponential(2)} per burst at 800 ms`);
  assert.ok(before > 1e-4, String(before));
});

test('every deliberate sequence of §6.3 acts', () => {
  const ctrl = (name, at) => key(name, at, { ctrl: true });
  const typed = (from, s, gap = 150) => [...s].map((c, j) => keyOfChar(c, from + j * gap));
  // Every code is drawn from rand: fixed here, so the code on screen is 2 + floor(0.42 · 8) three times = 555, which a person reads and types.
  const CODE = String(2 + Math.floor(0.42 * 8)).repeat(CODE_LENGTH);
  /** The code, typed by a person who waited for it: from `at`, a digit every 400 ms. */
  const code = (at) => [...CODE].map((c, i) => ({ name: 'code', at: at + i * 400, c }));
  const run = (keys, opts = {}) => {
    const c = cockpit({ rand: () => 0.42, ...opts });
    for (const k of keys) {
      if (k.name === 'code') {
        const confirm = c.lastOut?.kind === 'confirm' ? c.lastOut : null;
        if (confirm) assert.equal(confirm.code, CODE);
        c.press(keyOfChar(k.c, k.at));
      } else c.press(k);
    }
    return c.acts;
  };
  const W = CONFIRM_QUIET_MS + 300;
  const directive = [keyOfChar('i', 3000), ...typed(3300, '반올림은 버림으로 해'), ctrl('s', 3300 + 11 * 150 + 800), ...code(3300 + 11 * 150 + 800 + W)];
  assert.deepEqual(run(directive), ['edit.send'], 'directive: i, text, Ctrl+S, the code');
  assert.deepEqual(run([key('tab', 3000), keyOfChar('i', 3250), ...typed(3600, 'go on'), ctrl('s', 5000), ...code(5000 + W)]), ['edit.send'], 'Tab then i at once');
  assert.deepEqual(run([keyOfChar('n', 3000), ...typed(3300, 'next: run the e2e'), key('tab', 6500), ctrl('s', 7000), ...code(7000 + W)]), ['edit.send'], 'next prompt, its delivery time changed');
  assert.deepEqual(run([keyOfChar('q', 4000), ...code(4000 + W)]), ['quit'], 'quit: q, the code');
  assert.deepEqual(run([ctrl('c', 4000), ...code(4000 + W)]), ['quit'], 'quit: Ctrl+C, the code');
  assert.deepEqual(run([keyOfChar('o', 4000), ...code(4000 + W)]), ['page'], 'open the page: o, the code');
  assert.deepEqual(run([keyOfChar('c', 4000), ...code(4000 + W)]), ['seen'], 'mark seen');
  assert.deepEqual(run([keyOfChar('P', 4000), ...code(4000 + W)]), ['policy.ack'], 'acknowledge the policy');
  assert.deepEqual(run([keyOfChar('e', 3000), ...typed(3300, '환불 API'), ctrl('s', 5000), ...code(5000 + W)]), ['edit.send'], 'pin the north star');
  // allow and deny from the approval window: v, read, a or d, the code
  assert.deepEqual(run([keyOfChar('v', 4000), keyOfChar('a', 6000), ...code(6000 + W)]), ['allow'], 'allow: v, a pause, a, the code');
  assert.deepEqual(run([keyOfChar('v', 4000), keyOfChar('d', 6000), ...code(6000 + W)]), ['deny'], 'deny: v, a pause, d, the code');
  assert.deepEqual(run([keyOfChar('a', 3000), ...code(3000 + W)], { overlayOpen: true, at: 0 }), ['allow'], 'allow with the window already open');
  assert.deepEqual(run([keyOfChar('v', 4000), keyOfChar('n', 6000), ...typed(6300, 'no force push'), ctrl('s', 9000), ...code(9000 + W)]), ['deny'], 'deny with a reason');
  // and what must not: prose typed into an open editor, then Ctrl+S twice
  assert.deepEqual(run([keyOfChar('i', 3000), ...typed(3300, 'const x = 1; // note'), ctrl('s', 7000), ctrl('s', 7300)]), []);
  // the code typed before it appears, a key between, one digit wrong: nothing
  assert.deepEqual(run([keyOfChar('q', 4000), ...code(4700)]), [], 'the code 0.7 s after the line, before it appeared');
  assert.deepEqual(run([keyOfChar('v', 4000), keyOfChar('a', 6000), ...code(6000 + 1000)]), [], 'the code 1 s after a');
  assert.deepEqual(run([keyOfChar('q', 4000), keyOfChar('x', 4500), ...code(4500 + W)]), [], 'a key between');
  assert.deepEqual(run([keyOfChar('q', 4000), keyOfChar(CODE[0], 4000 + W), keyOfChar('7', 4000 + W + 400)]), [], 'the second digit wrong');
  assert.deepEqual(run([keyOfChar('q', 4000), ...code(4000 + W).slice(0, -1), keyOfChar('7', 4000 + W + 400 * (CODE_LENGTH - 1))]), [], 'the last digit wrong');
  assert.deepEqual(run([keyOfChar('v', 4000), keyOfChar('a', 6000), ...code(6000 + W).slice(0, -1)]), [], 'allow: all but the last digit');
  assert.deepEqual(run([keyOfChar('v', 4000), keyOfChar('a', 4500), ...code(4500 + W)]), [], 'a right after v: the card had not settled');
  // typing in the reason editor, Esc, then a and the code at once: the keys in the editor count
  assert.deepEqual(run([keyOfChar('v', 4000), keyOfChar('n', 6000), ...typed(6300, 'hello there for the other pane'), key('escape', 6300 + 30 * 150 + 50), keyOfChar('a', 6300 + 30 * 150 + 150), ...code(6300 + 30 * 150 + 150 + W)]), [], 'a right after the editor closed');
});
