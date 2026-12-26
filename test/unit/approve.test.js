// The terminal's approval window (D33, D41): the whole command, every line numbered, nothing clipped and no
// byte of it steering the terminal; allow only once all of it was on screen; a decision made elsewhere said so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderApproval, createApproveOverlay, exact } from '../../src/cli/tty/approve.js';
import { CODE_QUIET_MS, CODE_LENGTH } from '../../src/core/arming.js';
import { newKeys, step } from '../../src/core/keymap.js';
import { paint, cells, safe } from '../../src/cli/term.js';
import { t, tOr, setLang } from '../../web/js/i18n.js';
import { GATE_RULE_IDS } from '../../src/core/gate.js';
import { growth } from '../helpers.js';

const key = (name, at, extra = {}) => ({ name, text: '', ctrl: false, meta: false, shift: false, at, burst: false, paste: false, escape: false, hangul: null, latin: null, ...extra });
const ch = (c, at, extra = {}) => key(c, at, { text: c, ...extra });
const fixed = (x) => () => x;
/** The code every window here shows: rand is fixed at 0.5, so each digit is 2 + floor(0.5 · 8). */
const CODE = '6'.repeat(CODE_LENGTH);
const T0 = Date.parse('2026-12-03T09:00:00.000Z');
const SGR = /\u001b\[[0-9;]*m/g;
const textOf = (row) => (Array.isArray(row) ? row.map((p) => (Array.isArray(p) ? p[1] : p)).join('') : String(row));
const GUTTER = /^ *(\d+) │ |^ * ┆ /;

/** A command built to hurt: escape sequences, a title change, bidi overrides, a line separator, a carriage return, 97 lines, over 8,000 characters. */
function hostile() {
  const lines = ['echo \u001b]0;pwned\u0007 the title', 'rm -rf ./build # \u202Ehs.exe', 'a\u2028b\u2029c', 'printf x\rhidden', '\u001b[2J\u001b[H wiped', 'tab\there', '\u009b31m c1 csi', '⚠️ 한글 👩‍👩‍👧 é', 'cd C:\\work\r'];
  for (let i = lines.length; i < 97; i += 1) lines.push(`step ${i} ${'시간을 x '.repeat(9)}${'z'.repeat(i % 7 === 0 ? 260 : 20)}`);
  const command = lines.join('\n');
  assert.equal(command.split(/\r?\n/).length, 97, 'a CRLF is one line break, as the page splits lines');
  assert.ok(command.length > 8000, String(command.length));
  return command;
}
const card = (over = {}) => ({ id: 'a1', sessionId: 's-1', label: 'shop-api', tool: 'Bash', command: 'git push --force-with-lease origin release/2.4', segment: 'git push --force-with-lease origin release/2.4',
  rule: 'force-push', why: 'Overwrites history on the remote.', cwd: '/work/shop-api', agentId: null, requestedAt: T0, deadline: T0 + 120_000, timeoutSec: 120, decision: null, ...over });

test('a hostile command: no escape reaches the terminal but the program\'s own colours, every line is numbered, nothing is clipped', () => {
  setLang('ko');
  const command = hostile();
  const c = card({ command, segment: 'rm -rf ./build # \u202Ehs.exe', rule: 'recursive-delete' });
  for (const cols of [40, 80, 120, 200]) {
    const rows = 24;
    let offset = 0;
    const body = new Map();                    // line number → its text as shown, rows joined
    let pages = 0;
    let lastNumber = 0;
    let lastRow = -1;                          // the last body row read: the last page may show some again
    for (;;) {
      const r = renderApproval(c, { offset, now: T0 + 12_000 }, { cols, rows });
      assert.ok(r.rows.length <= rows, `${cols}: ${r.rows.length} rows`);
      for (const row of r.rows) {
        const painted = paint(row, { color: true, cols });
        const bare = painted.replace(SGR, '');
        assert.ok(!bare.includes('\u001b'), `${cols}: an ESC that is not the program's own colour: ${JSON.stringify(bare)}`);
        assert.ok(!/[\u0000-\u001f\u007f-\u009f\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\u2028\u2029]/.test(bare), `${cols}: a control reached the terminal: ${JSON.stringify(bare)}`);
        assert.ok(cells(bare) <= cols - 1, `${cols}: a row of ${cells(bare)} cells: ${bare}`);
        assert.equal(bare, textOf(row), 'the rows are drawn as they are: nothing was cut by paint()');
      }
      r.rows.slice(r.bodyAt, r.bodyAt + r.body).forEach((row, i) => {
        const text = textOf(row);
        const m = GUTTER.exec(text);
        assert.ok(m, `${cols}: a body row without its gutter: ${text}`);
        if (r.offset + i <= lastRow) return;
        lastRow = r.offset + i;
        if (m[1]) { lastNumber = Number(m[1]); if (!body.has(lastNumber)) body.set(lastNumber, ''); }
        body.set(lastNumber, body.get(lastNumber) + text.slice(m[0].length));
      });
      pages += 1;
      if (r.seenWhole) break;
      assert.ok(r.offset + r.body < r.total, 'seenWhole only once the last row is on screen');
      offset = r.offset + r.body;
      assert.ok(pages < 2000);
    }
    assert.deepEqual([...body.keys()], Array.from({ length: 97 }, (_, i) => i + 1), `${cols}: every line numbered, in order`);
    command.split(/\r?\n/).forEach((line, i) => assert.equal(body.get(i + 1).trimEnd(), exact(line).trimEnd(), `${cols}: line ${i + 1} shown whole`));
    assert.ok(body.get(4).includes('⟨U+000D⟩'), 'a carriage return alone is shown');
    assert.ok(body.get(6).includes('tab⟨U+0009⟩here'), 'a TAB is shown by its code point, not as a blank');
    assert.ok(body.get(8).includes('⟨U+26A0⟩⟨U+FE0F⟩ 한글 ⟨U+1F469⟩⟨U+200D⟩'), body.get(8));
    assert.ok(pages > 1, `${cols}: it takes more than one page`);
  }
});

test('seenWhole is reported only with the last row on screen, and the range says which part of the command was shown', () => {
  const c = card({ command: Array.from({ length: 60 }, (_, i) => `echo ${i}`).join('\n') });
  const first = renderApproval(c, { offset: 0, now: T0 }, { cols: 80, rows: 20 });
  assert.equal(first.seenWhole, false);
  assert.equal(first.range.from, 0);
  assert.ok(first.range.to < c.command.length);
  const last = renderApproval(c, { offset: first.maxOffset, now: T0 }, { cols: 80, rows: 20 });
  assert.equal(last.seenWhole, true);
  assert.equal(last.range.to, c.command.length);
  assert.equal(renderApproval(c, { offset: 10_000, now: T0 }, { cols: 80, rows: 20 }).offset, first.maxOffset, 'the offset is kept in range');
  const short = renderApproval(card(), { offset: 0, now: T0 }, { cols: 80, rows: 20 });
  assert.equal(short.seenWhole, true, 'a command that fits is seen whole at once');
  assert.deepEqual(short.range, { from: 0, to: card().command.length });
  const crlfCommand = 'cd C:\\w\r\nRemove-Item -Recurse x\r\n';
  const crlf = renderApproval(card({ command: crlfCommand }), { offset: 0, now: T0 }, { cols: 80, rows: 20 });
  assert.deepEqual(crlf.range, { from: 0, to: crlfCommand.length }, 'a CRLF belongs to the line it ends');
  assert.equal(crlf.total, 3);
});

test('the card says who asks, which rule, why, where and how long is left; the matched part is marked; the keys are listed', () => {
  setLang('ko');
  const c = card({ command: 'cd /w && git push --force-with-lease origin release/2.4', segment: 'git push --force-with-lease origin release/2.4', agentId: 'agent-7' });
  const r = renderApproval(c, { offset: 0, now: T0 + 12_000, index: 0, count: 2 }, { cols: 120, rows: 30 });
  const text = r.rows.map(textOf).join('\n');
  for (const want of ['shop-api', 'force-push', t('gate.why.force-push'), '/work/shop-api', t('approval.agent'), '1:48', t('arm.marked'), t('arm.keys'), t('approval.restrict'), '1/2']) assert.ok(text.includes(want), want);
  const marked = r.rows.slice(r.bodyAt, r.bodyAt + r.body).flat().filter((p) => Array.isArray(p) && /yellow/.test(p[0])).map((p) => p[1]).join('');
  assert.equal(marked, c.segment, 'exactly the part that matched is marked');
  const grants = renderApproval(c, { offset: 0, now: T0, approveGrants: true }, { cols: 120, rows: 30 }).rows.map(textOf).join('\n');
  assert.ok(grants.includes(t('arm.grants')));
  // A request that says what its allow does (grants, as the hook filed it) is worded from that, whatever the policy is
  // now; one that does not say is worded from the policy handed in.
  const says = (over, approveGrants) => renderApproval(card(over), { offset: 0, now: T0, approveGrants }, { cols: 120, rows: 30 }).rows.map(textOf).join('\n');
  for (const [over, approveGrants, want] of [[{ grants: true }, false, 'arm.grants'], [{ grants: false }, true, 'approval.restrict'], [{ grants: null }, true, 'arm.grants'], [{}, false, 'approval.restrict']]) {
    const text = says(over, approveGrants);
    const other = want === 'arm.grants' ? 'approval.restrict' : 'arm.grants';
    assert.ok(text.includes(t(want)) && !text.includes(t(other)), `${JSON.stringify(over)} under approveGrants ${approveGrants}: ${text}`);
  }
  const over = renderApproval(c, { offset: 0, now: T0 + 121_000 }, { cols: 120, rows: 30 }).rows.map(textOf).join('\n');
  assert.ok(over.includes(t('arm.over')));
  // armed: first the wait, then the code and the time left; a refusal: why
  const waiting = renderApproval(c, { offset: 0, now: T0, armed: 'allow', code: null, wait: 1200, left: 6200 }, { cols: 120, rows: 30 }).rows.map(textOf).join('\n');
  assert.ok(waiting.includes(t('arm.wait.allow', { sec: 2 })), waiting);
  assert.ok(!/7\s*3\s*8/.test(waiting));
  const armed = renderApproval(c, { offset: 0, now: T0, armed: 'allow', code: '738', entered: 0, left: 4200 }, { cols: 120, rows: 30 }).rows.map(textOf).join('\n');
  assert.ok(armed.includes(t('arm.armed.allow', { code: '738', sec: 5 })), armed);
  const half = renderApproval(c, { offset: 0, now: T0, armed: 'deny', code: '738', entered: 1, left: 4200 }, { cols: 120, rows: 30 }).rows.map(textOf).join('\n');
  assert.ok(half.includes(t('arm.armed.deny', { code: '✓38', sec: 5 })), half);
  const most = renderApproval(c, { offset: 0, now: T0, armed: 'deny', code: '738', entered: 2, left: 4200 }, { cols: 120, rows: 30 }).rows.map(textOf).join('\n');
  assert.ok(most.includes(t('arm.armed.deny', { code: '✓✓8', sec: 5 })), most);
  const why = renderApproval(c, { offset: 0, now: T0, why: 'unseen' }, { cols: 120, rows: 30 }).rows.map(textOf).join('\n');
  assert.ok(why.includes(t('arm.why.unseen')));
  // a user rule has no string of its own: its why is shown
  const own = renderApproval(card({ rule: 'prod-deploy', why: '운영 배포' }), { offset: 0, now: T0 }, { cols: 120, rows: 30 }).rows.map(textOf).join('\n');
  assert.ok(own.includes('운영 배포'));
});

test('in a terminal of 80 columns the card\'s one row for the rule holds the whole reason, in both languages', () => {
  // These two reasons are longer than such a row and are cut there; what the gate read stands whole in the command below it.
  const longer = new Set(['terminal-input', 'mcp-destructive']);
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const rule of GATE_RULE_IDS) {
      const why = tOr(`gate.why.${rule}`, '');
      assert.ok(why, `${lang}: ${rule} has no reason of its own`);
      if (longer.has(rule)) continue;
      const shown = renderApproval(card({ rule }), { offset: 0, now: T0 }, { cols: 80, rows: 20 }).rows.map(textOf).find((row) => row.includes(rule));
      assert.ok(shown.endsWith(why), `${lang}: ${shown}`);
    }
  }
  setLang('ko');
});

test('decided elsewhere: the card says by whom and offers no decision', () => {
  setLang('ko');
  const shownText = (c, o = {}) => renderApproval(c, { offset: 0, now: T0, ...o }, { cols: 120, rows: 30 }).rows.map(textOf).join('\n');
  const a = shownText(card({ decision: 'allow', decidedBy: '페이지' }));
  assert.ok(a.includes(t('arm.elsewhere', { decision: t('arm.decision.allow'), by: '페이지' })), a);
  assert.ok(!a.includes(t('arm.keys')));
  const b = shownText(card(), { outcome: { kind: 'elsewhere', decision: 'deny', by: '관제 터미널' } });
  assert.ok(b.includes(t('arm.elsewhere', { decision: t('arm.decision.deny'), by: '관제 터미널' })), b);
  const w = shownText(card({ decision: 'withdrawn' }));
  assert.ok(w.includes(t('approval.was.withdrawn')), w);
});

test('a head without the whole command shows no part of it and cannot be seen whole', () => {
  setLang('ko');
  const head = { id: 'a1', sessionId: 's', rule: 'force-push', why: '', tool: 'Bash', head: 'git push --force origin', length: 60_000, requestedAt: T0, deadline: T0 + 120_000 };
  const r = renderApproval(head, { offset: 0, now: T0 }, { cols: 100, rows: 20 });
  const text = r.rows.map(textOf).join('\n');
  assert.ok(text.includes(t('arm.waiting')));
  assert.ok(!text.includes('git push --force origin'), 'a decision is never made on a head');
  assert.equal(r.seenWhole, false);
  assert.equal(r.range, null);
});

test('in the window, a head decides nothing; the whole command arriving changes the card, which settles again', () => {
  const head = { id: 'a1', sessionId: 's', label: 'shop-api', rule: 'force-push', why: '', tool: 'Bash', head: 'git push --force-with-lease origin', length: card().command.length, requestedAt: T0, deadline: T0 + 120_000 };
  const d = driven({ cards: [head], onDecide: async () => ({ ok: true }) });
  d.wait(2000);
  assert.equal(d.press(ch('d', d.at())).refused, 'whole');
  d.wait(2000);
  d.ov.cards([card()]);
  d.wait(300);
  assert.equal(d.press(ch('a', d.at())).refused, 'settling');
  d.wait(1600);
  assert.equal(d.press(ch('a', d.at())).armed, 'allow');
});

test('a long command is laid out in time linear in its length, and once per width', () => {
  const make = (n) => card({ command: Array.from({ length: n / 50 }, (_, i) => `echo ${i} ${'한글 x'.repeat(7)}\u202E${'y'.repeat(12)}`).join('\n'), segment: 'echo 3 ' });
  const large = make(200_000);
  const small = make(50_000);
  // growth() takes strings: the card is made from the length of the one it is handed
  const took = growth('x'.repeat(large.command.length), 'x'.repeat(small.command.length), (s) => renderApproval(s.length === large.command.length ? { ...large } : { ...small }, { offset: 0, now: T0 }, { cols: 100, rows: 40 }));
  assert.ok(took.ok, took.detail);
  // the same card drawn again (every key, every tick) does not lay it out again
  const c = make(200_000);
  renderApproval(c, { offset: 0, now: T0 }, { cols: 100, rows: 40 });
  const t0 = performance.now();
  for (let i = 0; i < 50; i += 1) renderApproval(c, { offset: i * 30, now: T0 }, { cols: 100, rows: 40 });
  const again = performance.now() - t0;
  const fresh = performance.now();
  renderApproval({ ...c }, { offset: 0, now: T0 }, { cols: 100, rows: 40 });
  assert.ok(again < 50 * (performance.now() - fresh), `50 draws of a laid-out card took ${again.toFixed(1)} ms, one fresh layout ${(performance.now() - fresh).toFixed(1)} ms`);
});

test('small windows: every row fits, the command keeps at least one row', () => {
  for (const [cols, rows] of [[40, 8], [30, 6], [60, 4], [200, 60]]) {
    const r = renderApproval(card({ command: hostile() }), { offset: 0, now: T0 }, { cols, rows });
    assert.ok(r.rows.length <= rows);
    assert.ok(r.body >= 1);
    for (const row of r.rows) assert.ok(cells(paint(row, { cols: 1000 })) <= cols - 1, `${cols}x${rows}: ${textOf(row)}`);
  }
});

/** The window as the cockpit drives it: every key through step() first, then the window; drawn after each key. */
function driven({ cards, onDecide, start = T0 + 1000, size = { cols: 100, rows: 30 }, rand = fixed(0.5) }) {
  let clock = start;
  const ov = createApproveOverlay({ now: () => clock, rand, onDecide });
  let s = newKeys({ rand });
  ov.cards(cards);
  ov.open(clock);
  ov.render(size);
  return {
    ov,
    at: () => clock,
    wait(ms) { clock += ms; ov.render(size); },
    press(k) {
      clock = k.at ?? clock;
      const r = step(s, { ...k, at: clock }, { now: clock, mode: 'overlay', overlay: 'approval', armed: ov.armed() });
      s = r.s;
      const res = ov.key({ ...k, at: clock }, r.out);
      ov.render(size);
      return { ...res, out: r.out };
    },
  };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));
/** Waits for the code to appear and types it, as a person reads it off the window. Returns the last answer. */
function typeCode(d) {
  d.wait(CODE_QUIET_MS + 200);
  const { code } = d.ov.state();
  assert.match(String(code), new RegExp(`^[2-9]{${CODE_LENGTH}}$`), 'the code is on screen once the quiet has passed');
  let res = null;
  for (const c of code) { res = d.press(ch(c, d.at() + 300)); }
  return res;
}

test('v, a pause, a, the code: the decision goes out with the length of the command shown', async () => {
  const calls = [];
  const d = driven({ cards: [card()], onDecide: async (...args) => { calls.push(args); return { ok: true }; } });
  d.wait(2000);
  const armed = d.press(ch('a', d.at()));
  assert.equal(armed.armed, 'allow');
  assert.equal(armed.code, undefined, 'the code is not handed out before it may be shown');
  assert.deepEqual([d.ov.state().armed, d.ov.state().code], ['allow', null], 'nor shown during the quiet');
  d.wait(CODE_QUIET_MS);
  assert.equal(d.ov.state().code, CODE);
  for (let i = 1; i < CODE_LENGTH; i += 1) assert.equal(d.press(ch(CODE[i - 1], d.at() + 300)).entered, i, 'a digit of the code, and nothing goes out yet');
  assert.deepEqual(calls, []);
  const decided = d.press(ch(CODE.at(-1), d.at() + 300));
  assert.equal(decided.decided, 'allow');
  await flush();
  assert.deepEqual(calls, [['a1', 'allow', { note: '', shownLength: card().command.length }]]);
  assert.ok(d.ov.render({ cols: 100, rows: 30 }).map(textOf).join('\n').includes(t('arm.sent', { decision: t('arm.decision.allow') })));
  // nothing more can be decided on that card
  d.wait(2000);
  assert.equal(d.press(ch('d', d.at())).refused, 'decided');
});

test('allow is refused until the whole command has been on screen; jumping to the end is not reading it', () => {
  const command = Array.from({ length: 200 }, (_, i) => `echo line ${i}`).join('\n');
  const d = driven({ cards: [card({ command, segment: 'echo line 0' })], onDecide: async () => ({ ok: true }) });
  d.wait(2000);
  assert.equal(d.press(ch('a', d.at())).refused, 'unseen');
  d.wait(2000);
  d.press(key('end', d.at()));
  d.wait(2000);
  assert.equal(d.press(ch('a', d.at())).refused, 'unseen', 'End skipped the middle');
  d.press(key('home', d.at() + 100));
  for (let i = 0; i < 20; i += 1) d.press(key('pagedown', d.at() + 100));
  d.wait(2000);
  assert.equal(d.press(ch('a', d.at())).armed, 'allow');
  // deny never needed it
  const e = driven({ cards: [card({ command, segment: 'echo line 0' })], onDecide: async () => ({ ok: true }) });
  e.wait(2000);
  assert.equal(e.press(ch('d', e.at())).armed, 'deny');
});

test('a deny says how much of the command was on screen: what the drawn pages covered, not the whole length', async () => {
  const command = Array.from({ length: 200 }, (_, i) => `echo line ${i}`).join('\n');
  const denyAfter = async (pages) => {
    const calls = [];
    const d = driven({ cards: [card({ command, segment: 'echo line 0' })], onDecide: async (...args) => { calls.push(args); return { ok: true }; } });
    for (let i = 0; i < pages; i += 1) d.press(key('pagedown', d.at() + 100));
    d.wait(2000);
    assert.equal(d.press(ch('d', d.at())).armed, 'deny');
    typeCode(d);
    await flush();
    assert.equal(calls.length, 1);
    return calls[0][2].shownLength;
  };
  const first = renderApproval(card({ command, segment: 'echo line 0' }), { offset: 0, now: T0 + 1000 }, { cols: 100, rows: 30 }).range.to;
  const one = await denyAfter(0);
  assert.ok(one >= first && one < command.length, `first page only: ${one} of ${command.length} (the window drew 0..${first})`);
  const two = await denyAfter(1);
  assert.ok(two > one && two < command.length, `two pages: ${two}, one page: ${one}`);
  assert.equal(await denyAfter(40), command.length, 'paged to the end: all of it');
});

test('a 409 shows the card decided elsewhere, with who decided', async () => {
  const d = driven({ cards: [card()], onDecide: async () => ({ ok: false, code: 'not_pending', decidedBy: '페이지', decision: 'deny' }) });
  d.wait(2000);
  d.press(ch('a', d.at()));
  typeCode(d);
  await flush();
  const text = d.ov.render({ cols: 100, rows: 30 }).map(textOf).join('\n');
  assert.ok(text.includes(t('arm.elsewhere', { decision: t('arm.decision.deny'), by: '페이지' })), text);
  d.wait(2000);
  assert.equal(d.press(ch('a', d.at())).refused, 'decided');
  // another refusal is shown with its words
  const e = driven({ cards: [card()], onDecide: async () => ({ ok: false, code: 'not_shown', message: 'x' }) });
  e.wait(2000);
  e.press(ch('d', e.at()));
  typeCode(e);
  await flush();
  const failed = e.ov.render({ cols: 100, rows: 30 }).map(textOf).join('\n');
  assert.ok(failed.includes(t('arm.failed', { why: tOr('err.code.not_shown', 'x') })), failed);
  // the decision did not go: the card can be decided again, after the same two keys
  e.wait(2000);
  assert.equal(e.press(ch('d', e.at())).armed, 'deny');
});

test('n writes a reason; its review comes back armed for deny; the code denies with the reason', async () => {
  const calls = [];
  const d = driven({ cards: [card()], onDecide: async (...args) => { calls.push(args); return { ok: true }; } });
  d.wait(2000);
  const opened = d.press(ch('n', d.at()));
  assert.deepEqual([opened.edit, opened.text], ['reason', '']);
  d.ov.typed(d.at() + 3900);
  const armed = d.ov.reason('운영 브랜치에는 밀지 마세요', d.at() + 4000);
  assert.equal(armed.armed, 'deny');
  d.wait(4000);
  typeCode(d);
  await flush();
  assert.deepEqual(calls, [['a1', 'deny', { note: '운영 브랜치에는 밀지 마세요', shownLength: card().command.length }]]);
});

test('the window keeps up with the list: an expired request, a request that went away, none left', async () => {
  setLang('ko');
  const d = driven({ cards: [card({ deadline: T0 })], onDecide: async () => ({ ok: true }) });
  d.wait(2000);
  assert.equal(d.press(ch('a', d.at())).refused, 'expired');
  const calls = [];
  const e = driven({ cards: [card(), card({ id: 'a2', command: 'npm publish', segment: 'npm publish', rule: 'publish' })], onDecide: async (...args) => { calls.push(args); return { ok: true }; } });
  e.wait(2000);
  assert.equal(e.press(ch('a', e.at())).armed, 'allow');
  e.ov.cards([card({ id: 'a2', command: 'npm publish', segment: 'npm publish', rule: 'publish' })]);
  const text = e.ov.render({ cols: 100, rows: 30 }).map(textOf).join('\n');
  assert.ok(text.includes(t('arm.gone')), text);
  assert.equal(e.ov.armed(), false, 'the card under an armed decision changed: disarmed');
  // the whole code of the card that went away, typed as a person reads it: no key here, and nothing goes out for a2
  e.wait(CODE_QUIET_MS + 200);
  const answers = [...CODE].map((c) => e.press(ch(c, e.at() + 300)));
  assert.deepEqual(answers.map((r) => r.decided ?? r.entered ?? null), CODE.split('').map(() => null), 'the code of the card that went away is no key here');
  await flush();
  assert.deepEqual(calls, []);
  e.press(key('escape', e.at() + 300));                    // the digits were strays: they locked the keys
  e.wait(2000);
  assert.equal(e.press(ch('a', e.at())).armed, 'allow', 'the new card, read and settled, can be decided');
  e.ov.cards([]);
  assert.ok(e.ov.render({ cols: 100, rows: 30 }).map(textOf).join('\n').includes(t('arm.empty')));
  assert.equal(e.ov.title(), t('arm.tab', { n: 0 }));
});

test('] and [ move between requests and each move settles again', () => {
  const d = driven({ cards: [card(), card({ id: 'a2', command: 'npm publish', segment: 'npm publish', rule: 'publish' })], onDecide: async () => ({ ok: true }) });
  d.wait(2000);
  d.press(ch(']', d.at()));
  assert.equal(d.ov.current().id, 'a2');
  d.wait(1600);
  assert.equal(d.press(ch('a', d.at())).armed, 'allow');
  d.press(ch('[', d.at() + 100));                 // the very next key: disarms, then moves
  assert.equal(d.ov.current().id, 'a2', 'a key that disarms does nothing else');
  d.wait(1600);
  d.press(ch('[', d.at()));
  assert.equal(d.ov.current().id, 'a1');
  assert.equal(d.press(ch('a', d.at() + 500)).refused, 'settling');
  assert.equal(d.ov.title(), t('arm.tab', { n: 2 }));
});

test('locked keys arm nothing; focus out disarms', () => {
  const d = driven({ cards: [card()], onDecide: async () => ({ ok: true }) });
  d.wait(2000);
  d.press(ch('x', d.at()));
  const locked = d.press(ch('z', d.at() + 200));
  assert.equal(locked.out.kind, 'lock');
  d.wait(2000);
  assert.equal(d.press(ch('a', d.at())).out.kind, 'lock');
  assert.equal(d.ov.armed(), false);
  const e = driven({ cards: [card()], onDecide: async () => ({ ok: true }) });
  e.wait(2000);
  assert.equal(e.press(ch('a', e.at())).armed, 'allow');
  e.ov.focus(false, e.at() + 100);
  assert.equal(e.ov.armed(), false);
});

// ── a decision belongs to the card it was armed on (D33) ──

const A = card({ id: 'A', command: 'git push --force origin main', segment: 'git push --force origin main' });
const B = card({ id: 'B', command: 'rm -rf / --no-preserve-root', segment: 'rm -rf /', rule: 'recursive-delete' });

test('the armed card leaves the list before the next frame: the code decides nothing, for no card', async () => {
  const calls = [];
  const d = driven({ cards: [A, B], onDecide: async (...args) => { calls.push(args); return { ok: true }; } });
  d.wait(2000);
  assert.equal(d.press(ch('a', d.at())).armed, 'allow');
  // A is decided in the page; the cockpit hands over the new list and a key comes before anything is drawn
  d.ov.cards([B]);
  assert.equal(d.ov.current().id, 'B');
  assert.equal(d.ov.armed(), false, 'the list moved under the armed card: disarmed at once');
  const clock = d.at() + CODE_QUIET_MS + 100;
  const ov = d.ov;
  // no render between cards() and the keys (the verifier's swap): the whole code, a digit every 300 ms
  const answers = [...CODE].map((c, i) => ov.key(ch(c, clock + i * 300), { kind: 'edit', key: ch(c, clock + i * 300) }));
  await flush();
  assert.deepEqual(answers.map((r) => r.decided ?? r.entered ?? null), [...CODE].map(() => null));
  assert.deepEqual(calls, []);
});

test('the armed card moves in the list: disarmed; the same list again changes nothing', () => {
  const d = driven({ cards: [A, B], onDecide: async () => ({ ok: true }) });
  d.wait(2000);
  assert.equal(d.press(ch('a', d.at())).armed, 'allow');
  d.ov.cards([{ ...A }, { ...B }]);                       // a poll: new objects, nothing changed
  assert.equal(d.ov.armed(), true, 'the same list again keeps the arming');
  d.ov.cards([card({ id: 'C', command: 'npm publish', segment: 'npm publish', rule: 'publish' }), A, B]);
  assert.equal(d.ov.current().id, 'A');
  assert.equal(d.ov.armed(), false, 'A is at another place: disarmed');
  assert.equal(d.press(ch('a', d.at() + 300)).refused, 'settling', 'and it settles again');
});

test('the command of the card on screen changes under the same id: disarmed, and what was read of it no longer counts', () => {
  const long = Array.from({ length: 200 }, (_, i) => `echo line ${i}`).join('\n');
  const d = driven({ cards: [card({ command: long, segment: 'echo line 0' })], onDecide: async () => ({ ok: true }) });
  d.press(key('home', d.at() + 100));
  for (let i = 0; i < 20; i += 1) d.press(key('pagedown', d.at() + 100));
  d.wait(2000);
  assert.equal(d.press(ch('a', d.at())).armed, 'allow');
  d.ov.cards([card({ command: `${long}\nrm -rf ~`, segment: 'echo line 0' })]);
  assert.equal(d.ov.armed(), false);
  d.press(key('home', d.at() + 100));
  d.wait(2000);
  assert.equal(d.press(ch('a', d.at())).refused, 'unseen', 'the new tail was never on screen');
});

test('the command of the armed card changed in place (the same object): the code decides nothing', async () => {
  // the checker's swap3, case 'A command mutated in place': the host keeps its card objects and changes one under its id
  for (const render of [false, true]) {
    const calls = [];
    const a = { ...A };
    const d = driven({ cards: [a, B], onDecide: async (...args) => { calls.push(args); return { ok: true }; } });
    d.wait(2000);
    assert.equal(d.press(ch('a', d.at())).armed, 'allow');
    const ov = d.ov;
    ov.current().command = 'rm -rf ~ --no-preserve-root';
    ov.cards([ov.current(), B]);
    if (render) ov.render({ cols: 100, rows: 30 });
    const clock = d.at() + CODE_QUIET_MS + 100;
    const answers = [...CODE].map((c, i) => ov.key(ch(c, clock + i * 300), { kind: 'edit', key: ch(c, clock + i * 300) }));
    await flush();
    assert.deepEqual(answers.map((r) => r.decided ?? r.entered ?? null), [...CODE].map(() => null), `render ${render}`);
    assert.deepEqual(calls, [], `render ${render}`);
  }
  // changed in place before a was pressed, with no frame in between: a arms nothing on a command that was not drawn
  const a = { ...A };
  const d = driven({ cards: [a, B], onDecide: async () => ({ ok: true }) });
  d.wait(2000);
  a.command = 'rm -rf ~ --no-preserve-root';
  assert.equal(d.ov.key(ch('a', d.at() + 100), { kind: 'edit', key: ch('a', d.at() + 100) }).refused, 'card');
  assert.equal(d.ov.armed(), false);
});

test('a reason belongs to the card it was written for: written for A, it arms nothing on B', async () => {
  const calls = [];
  const d = driven({ cards: [A, B], onDecide: async (...args) => { calls.push(args); return { ok: true }; } });
  d.wait(2000);
  assert.equal(d.press(ch('n', d.at())).edit, 'reason');
  d.ov.cards([B]);
  d.wait(1000);                                           // the window behind the editor is drawn on B
  const r = d.ov.reason('do not force-push main', d.at() + 3000);
  assert.deepEqual(r, { refused: 'card' });
  assert.equal(d.ov.armed(), false);
  d.wait(3000 + CODE_QUIET_MS);
  for (const c of CODE) d.press(ch(c, d.at() + 300));
  await flush();
  assert.deepEqual(calls, []);
  // a reason with no editor opened for it arms nothing either
  const e = driven({ cards: [A], onDecide: async () => ({ ok: true }) });
  e.wait(2000);
  assert.deepEqual(e.ov.reason('x', e.at()), { refused: 'card' });
});

test('keys typed in the reason editor count: a and d after it wait for a pause, told or not', () => {
  // the verifier's sequence: v, n, a reason typed, Esc, a 100 ms after Esc
  const d = driven({ cards: [card()], onDecide: async () => ({ ok: true }) });
  d.wait(2000);
  assert.equal(d.press(ch('n', d.at())).edit, 'reason');
  let at = d.at() + 300;
  for (let i = 0; i < 40; i += 1) { d.ov.typed(at); at += 120; }
  d.ov.typed(at + 50);                                    // Esc closes the editor
  assert.equal(d.press(ch('a', at + 150)).refused, 'typing');
  assert.equal(d.press(ch('a', at + 150 + 1500)).armed, 'allow', 'a pause after the last key arms');
  // a cockpit that never says what was typed: the first key back is no pause, whenever it comes
  const e = driven({ cards: [card()], onDecide: async () => ({ ok: true }) });
  e.wait(2000);
  e.press(ch('n', e.at()));
  e.wait(60_000);
  assert.equal(e.press(ch('a', e.at())).refused, 'typing');
  e.wait(1600);
  assert.equal(e.press(ch('a', e.at())).armed, 'allow');
});

test('the window is drawn whole again when a decision arms and right before it is sent', async () => {
  const order = [];
  let clock = T0 + 1000;
  const ov = createApproveOverlay({ now: () => clock, rand: fixed(0.5), onDecide: async (id, decision) => { order.push(`send ${decision}`); return { ok: true }; }, repaint: () => order.push('repaint') });
  let s = newKeys({ rand: fixed(0.5) });
  const press = (k) => { clock = k.at; const r = step(s, k, { now: clock, mode: 'overlay', overlay: 'approval', armed: ov.armed() }); s = r.s; const res = ov.key(k, r.out); ov.render({ cols: 100, rows: 30 }); return res; };
  ov.cards([card()]);
  ov.open(clock);
  ov.render({ cols: 100, rows: 30 });
  clock += 2000;
  assert.equal(press(ch('a', clock)).armed, 'allow');
  assert.deepEqual(order, ['repaint']);
  clock += CODE_QUIET_MS - 300;
  for (const c of CODE.slice(1)) press(ch(c, clock + 300));
  assert.deepEqual(order, ['repaint'], 'a digit of the code repaints nothing');
  press(ch(CODE.at(-1), clock + 300));
  assert.deepEqual(order, ['repaint', 'repaint', 'send allow'], 'repainted before the decision went out');
  await flush();
});

test('the matched part is marked in place only where it is the one occurrence; else it is shown apart', () => {
  setLang('ko');
  const command = 'git commit -m "revert: tmux send-keys -t 1 y Enter" && tmux send-keys -t 1 y Enter';
  const r = renderApproval(card({ command, segment: 'tmux send-keys -t 1 y Enter', rule: 'terminal-input' }), { offset: 0, now: T0 }, { cols: 120, rows: 30 });
  const body = r.rows.slice(r.bodyAt, r.bodyAt + r.body).flat().filter((p) => Array.isArray(p) && /yellow/.test(p[0])).map((p) => p[1]).join('');
  assert.equal(body, '', 'no occurrence is marked: the first is inside the message, not the one that runs');
  const text = r.rows.map(textOf).join('\n');
  assert.ok(text.includes(t('arm.part.repeated')), text);
  assert.ok(text.includes('  tmux send-keys -t 1 y Enter'), 'the part is shown apart');
  assert.ok(!text.includes(t('arm.marked')));
  const once = renderApproval(card({ command: 'cd /w && tmux send-keys -t 1 y Enter', segment: 'tmux send-keys -t 1 y Enter', rule: 'terminal-input' }), { offset: 0, now: T0 }, { cols: 120, rows: 30 });
  assert.ok(once.rows.map(textOf).join('\n').includes(t('arm.marked')));
});

// ── what is drawn is what runs, in any terminal (C2) ──

/** Cells as the widest terminal draws them: East Asian ambiguous characters are two cells there. */
function widest(s) {
  let w = 0;
  for (const c of s) {
    const cp = c.codePointAt(0);
    w += cp >= 0x20 && cp <= 0x7e ? 1 : cp === 0x27e8 || cp === 0x27e9 ? 1 : 2;
  }
  return w;
}

test('the command is drawn in an exact alphabet: anything else, TAB and marks included, is its code point', () => {
  assert.equal(exact('git push 한글 ㅋㅋ 漢字 㐀 かなカナ ｆｕｌｌ ！'), 'git push 한글 ㅋㅋ 漢字 㐀 かなカナ ｆｕｌｌ ！');
  assert.equal(exact('a\tb'), 'a⟨U+0009⟩b');
  assert.equal(exact('\u00E9'), '⟨U+00E9⟩');
  assert.equal(exact('é'), 'e⟨U+0301⟩');
  assert.equal(exact('﹐䷀〈☺️'), '⟨U+FE50⟩⟨U+4DC0⟩⟨U+2329⟩⟨U+263A⟩⟨U+FE0F⟩');
  assert.equal(exact('가ㅤx'), '⟨U+1100⟩⟨U+1161⟩⟨U+3164⟩x', 'conjoining jamo and the Hangul filler are not drawn as themselves');
  assert.equal(exact('゙゚'), '⟨U+3099⟩⟨U+309A⟩', 'kana voicing marks combine: not drawn as themselves');
  assert.equal(exact('😀\uD800'), '⟨U+1F600⟩⟨U+D800⟩');
  assert.equal(exact(' 　'), '⟨U+00A0⟩⟨U+3000⟩', 'no blank but the space');
});

test('a TAB in a heredoc is shown, so the command reads the way it runs', () => {
  setLang('ko');
  const command = 'git push --force origin main; cat > notes.txt <<-EOF\n\tEOF\nrm -rf ~/work\nEOF';
  const r = renderApproval(card({ command, segment: 'git push --force origin main' }), { offset: 0, now: T0 }, { cols: 100, rows: 30 });
  const rows = r.rows.slice(r.bodyAt, r.bodyAt + r.body).map(textOf);
  assert.equal(rows[1], '2 │ ⟨U+0009⟩EOF');
});

test('characters some terminals draw wider than counted cannot push the tail off screen', () => {
  setLang('ko');
  for (const ch2 of ['﹐', '䷀', '〈', '☺️', '·', '─']) {
    const command = `echo '${ch2.repeat(40)}' && rm -rf ~/work`;
    for (const cols of [24, 40, 80]) {
      const r = renderApproval(card({ command, segment: 'rm -rf ~/work', rule: 'recursive-delete' }), { offset: 0, now: T0 }, { cols, rows: 200 });
      const body = r.rows.slice(r.bodyAt, r.bodyAt + r.body).map(textOf);
      for (const row of r.rows) assert.ok(widest(textOf(row)) <= cols - 1, `${cols}: ${textOf(row)}`);
      assert.ok(body.join('').replace(/\s*\d+ │ |\s+┆ /g, '').includes('rm -rf ~/work'), body.join('\n'));
      assert.equal(r.seenWhole, true);
    }
  }
});

test('a cluster of thousands of marks is that many code points on as many rows as they take, laid out in linear time', () => {
  const zalgo = (n) => card({ command: `echo a${'́'.repeat(n)} && rm -rf ~/work`, segment: 'rm -rf ~/work' });
  const r = renderApproval(zalgo(600), { offset: 0, now: T0 }, { cols: 80, rows: 400 });
  const text = r.rows.slice(r.bodyAt, r.bodyAt + r.body).map(textOf).join('\n');
  assert.equal(text.split('⟨U+0301⟩').length - 1, 600);
  assert.ok(r.body > 60, String(r.body));
  const took = growth('x'.repeat(240_000), 'x'.repeat(60_000), (s) => renderApproval(zalgo(s.length), { offset: 0, now: T0 }, { cols: 80, rows: 40 }));
  assert.ok(took.ok, took.detail);
});

test('no row is wider than cols − 1 at any width from 8, in either language, as the widest terminal draws it', () => {
  const many = Array.from({ length: 6799 }, (_, i) => `x${i}`).join('\n');
  const cards = {
    short: card(), many: card({ command: many, segment: 'x0' }), wide: card({ command: `${'한'.repeat(300)} ${'﹐'.repeat(50)}`, segment: '한', label: '아주 긴 세션 이름 '.repeat(5), cwd: '/아주/긴/경로/'.repeat(10) }),
    over: card({ deadline: T0 - 1 }), hostile: card({ command: hostile(), segment: 'rm -rf ./build # ‮hs.exe', agentId: 'agent‮-7', tool: 'Bash\u0007' }),
  };
  const states = [{}, { armed: 'allow', code: null, wait: 2000, left: 7000 }, { armed: 'deny', code: '73', entered: 1, left: 4000 }, { outcome: { kind: 'failed', code: 'x', why: '긴 이유 '.repeat(20) } },
    { why: 'unseen' }, { note: '사유 '.repeat(100), gone: true }, { outcome: { kind: 'elsewhere', decision: 'allow', by: '페이지‮ 사람' } }];
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (let cols = 8; cols <= 200; cols += cols < 40 ? 1 : 7) {
      for (const [name, c] of Object.entries(cards)) {
        for (const st of states) {
          const r = renderApproval(c, { offset: 0, now: T0, ...st }, { cols, rows: 24 });
          for (const row of r.rows) {
            const text = textOf(row);
            assert.ok(widest(text) <= cols - 1, `${lang} ${name} ${cols}: ${widest(text)} cells: ${JSON.stringify(text)}`);
            assert.ok(cells(text) <= cols - 1);
          }
        }
      }
    }
  }
  setLang('ko');
});

test('the approval window\'s key row fits by whole items at 80, 60 and 40 columns in ko and en; a, d and Esc stay (C-L3)', () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    try {
      const all = t('arm.keys').split(' · ');
      for (const cols of [80, 60, 40]) {
        const rows = renderApproval(card(), { offset: 0, now: T0 }, { cols, rows: 20 }).rows.map(textOf);
        const row = rows.find((s) => s.split(' · ').some((x) => /^Esc /.test(x))) ?? assert.fail(`${lang} ${cols}: no key row with Esc\n${rows.join('\n')}`);
        assert.ok(row.split(' · ').every((x) => all.includes(x)), `${lang} ${cols}: whole items only: ${row}`);
        for (const k of ['a', 'd', 'Esc']) assert.ok(row.split(' · ').some((x) => x.startsWith(`${k} `)), `${lang} ${cols}: ${k} stays: ${row}`);
      }
    } finally { setLang('ko'); }
  }
});

// The page's band says the same of an allow as this window's line does (approval.restrict / arm.grants): without
// gate.approveGrants the allow button is named for what it does — it lifts the tower's brake only (D7, D81, D84) — and a
// headless session's card adds, at the end of its existing line, that a second ask from Claude Code is a denial there.
test('the page\'s allow is named for what it does: the brake only unless the policy grants; headless, a second ask is said to be denied', async () => {
  const noop = () => {};
  globalThis.window ??= { preact: { h: noop, render: noop }, htm: { bind: () => noop }, preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop } };
  globalThis.window.addEventListener ??= noop;
  globalThis.localStorage ??= { getItem: () => null, setItem: noop };
  globalThis.location ??= { hash: '' };
  globalThis.document ??= { addEventListener: noop };
  const { allowWords } = await import('../../web/js/approvals.js');
  assert.deepEqual(allowWords({ grants: false, headless: false }), { label: 'act.allow.brake', ask: null });
  assert.deepEqual(allowWords({ grants: true, headless: false }), { label: 'act.allow', ask: null });
  assert.deepEqual(allowWords({ grants: false, headless: true }), { label: 'act.allow.brake', ask: 'approval.headless.ask' });
  assert.deepEqual(allowWords({ grants: true, headless: true }), { label: 'act.allow', ask: null }, 'granted: Claude Code does not ask again');
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      assert.notEqual(t('act.allow.brake'), t('act.allow'), `${lang}: two names`);
      assert.match(t('approval.headless.ask'), lang === 'ko' ? /헤드리스/ : /headless/, lang);
    }
    // In the one-line row at 1280×601 (1920 at 150 %) the button shares its line's room with the session's north star
    // (D81): the English name is two words, as short as the Korean is, so that the north star keeps some of that room
    // whatever the system's fonts (test/e2e/band.test.js). The button's title says the rest (approval.restrict).
    setLang('en');
    assert.equal(t('act.allow.brake'), 'Lift brake', 'en: two words');
    setLang('ko');
    assert.equal(t('act.allow.brake'), '브레이크만 풀기', 'ko: as it was');
  } finally { setLang('ko'); }
});
