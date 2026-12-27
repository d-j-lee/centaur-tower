// `centaur cockpit` (src/cli/cockpit/app.js): the operator's terminal. A terminal that records what is written to it,
// keys handed in with their times (the clock is the test's), and a tower in this process with the real routes: the
// hook's own requests (`/hook/approval`, `/hook/context`) are made over HTTP as the hook makes them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runCockpit } from '../../src/cli/cockpit/app.js';
import { attachPort, hostPort, PortError } from '../../src/cli/cockpit/port.js';
import { runTower } from '../../src/cli/tower.js';
import { State } from '../../src/store/state.js';
import { UsageError } from '../../src/cli/args.js';
import { writeTree, statusLineInput } from '../../src/demo/fabricate.js';
import { intakeOf } from '../../src/core/intake.js';
import { writeIntake } from '../../src/store/intake.js';
import { cells, steady, paint } from '../../src/cli/term.js';
import { createScreen } from '../../src/cli/tty/screen.js';
import { LAUNCHER_TICKET_MS } from '../../src/server/auth.js';
import { remember, deliverOf, editorWhen, whatOf, refusalOf, editorWakes, openRefusal, promptOf, EDIT_SCOPES, nextScope, scopeWord, directionTarget, withDirection, overlayEditor, staleWords } from '../../src/cli/cockpit/commands.js';
import { accountLabel } from '../../web/js/words.js';
import { wakeState } from '../../src/core/wake.js';
import { SETTLE_MS, CODE_QUIET_MS, CODE_MAX_MS } from '../../src/core/arming.js';
import { readGlance, writeGlance } from '../../src/store/glance.js';
import { handleHook } from '../../src/hooks/hook.js';
import { Desk } from '../../src/store/desk.js';
import { DIRECTION_REV_MAX } from '../../src/core/pilot/direction.js';
import { Index } from '../../src/store/index.js';
import { footerRows } from '../../src/cli/cockpit/footer.js';
import { fleetOf } from '../../src/core/fleet.js';
import { glanceOf } from '../../src/core/glance.js';
import { setLang, t } from '../../web/js/i18n.js';
import { useManagedSettingsDir } from '../../src/store/claudeSettings.js';
import { fake, tmpDir } from '../helpers.js';

// A cockpit that hosts a tower reads Claude Code's settings for a session a usage limit stopped: its managed settings come
// from a folder of this file's own, never this machine's (the user's: the test that has such a session gives a HOME).
test.before(() => useManagedSettingsDir(tmpDir('centaur-managed-')));
test.after(() => useManagedSettingsDir(null));

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(ROOT, 'bin', 'centaur.js');
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);

/** A terminal that records what is written to it. */
function terminal(columns = 120, rows = 30) {
  const out = new EventEmitter();
  Object.assign(out, { isTTY: true, columns, rows, text: '' });
  out.write = (s, cb) => { out.text += s; if (typeof cb === 'function') setImmediate(cb); return true; };
  return out;
}
/** A keyboard: raw mode is recorded; data can be pushed as a terminal sends it. */
function keyboard() {
  const inp = new EventEmitter();
  Object.assign(inp, { isTTY: true, raw: [], setRawMode(on) { inp.raw.push(on); }, resume() {}, pause() {} });
  return inp;
}
/** What a person reads: the rows written, without escape sequences. */
const shown = (text) => text.replace(/\u001b\][^\u0007]*\u0007/g, '').replace(/\u001b\[[0-9;?$]*[A-Za-z]/g, '').replace(/\u0007/g, '').split(/\r|\n/).filter((r) => r.trim());
/** Bells rung: BEL outside the OSC sequences it ends (a title is one). */
const bells = (text) => text.replace(/\u001b\][^\u0007]*\u0007/g, '').split(BEL).length - 1;
const k = (name, at, extra = {}) => ({ name, text: name.length === 1 ? name : '', at, ...extra });

/** A clock the test moves. */
function clock(start = Date.now()) {
  const c = { t: start, now: () => c.t, at(ms) { c.t += ms; return c.t; } };
  return c;
}

/** Sessions a few minutes old in a fake Claude directory. */
function sessions(n = 1, cwdOf = (i) => `/work/proj-${i}`) {
  const root = tmpDir('centaur-claude-');
  const list = [];
  for (let i = 0; i < n; i += 1) {
    const f = fake({ start: Date.now() - (20 - i) * 60_000, cwd: cwdOf(i) }).prompt(`작업 ${i}을 시작해줘`).say(`작업 ${i}을 시작합니다.`);
    f.tool('Read', { file_path: `/work/proj-${i}/a.js` }, { text: 'x' });
    list.push(f);
  }
  writeTree(root, list);
  return { root, list };
}

/** A request as the hook makes it: no Origin, the hook's header. */
function hookCall(port, method, url, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { 'x-centaur-hook': '1', ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let text = '';
      res.on('data', (b) => { text += b; });
      res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(text || 'null') }); } catch (err) { reject(err); } });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

/** A hosting cockpit over fabricated sessions, driven by hand. */
async function hosting({ n = 1, cols = 120, rows = 30, policy = null, cwdOf = undefined, ...over } = {}) {
  const { root, list } = sessions(n, cwdOf);
  const home = tmpDir('centaur-home-');
  if (policy) fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(policy));
  const out = terminal(cols, rows);
  const inp = keyboard();
  const c = clock();
  const cockpit = await runCockpit({ root: [root], home, port: 0, out, inp, now: c.now, tickMs: 0, lang: 'ko', env: {}, ...over });
  await cockpit.settle();
  return { cockpit, out, inp, c, home, root, list };
}

/** Types a three-digit code as the very next keys, after its quiet. */
function typeCode(cockpit, c, code) {
  for (const d of code) cockpit.press(k(d, c.at(120)));
}

test('without a terminal the cockpit refuses and points to centaur watch; --frame draws one frame anyway', { timeout: 30_000 }, async () => {
  const { root } = sessions(1);
  const home = tmpDir('centaur-home-');
  const pipe = new EventEmitter();
  Object.assign(pipe, { isTTY: false, text: '', write(s, cb) { pipe.text += s; if (cb) setImmediate(cb); return true; } });
  await assert.rejects(runCockpit({ root: [root], home, out: pipe, inp: pipe, lang: 'ko', env: {} }), (err) => err instanceof UsageError && /centaur watch/.test(err.message));
  const framed = await runCockpit({ root: [root], home, out: pipe, inp: pipe, frame: true, lang: 'ko', env: {} });
  assert.equal(framed.mode, 'read-only');
  const rows = shown(pipe.text);
  assert.ok(rows.some((r) => r.startsWith('━━')), pipe.text);
  assert.ok(rows.some((r) => /^▶\d /.test(r)), 'the frame ends with the footer');
  assert.equal(new State(home).towerAlive(), null, 'a frame starts no tower');
});

test('centaur cockpit takes no ticket on its command line', () => {
  const r = spawnSync(process.execPath, [CLI, 'cockpit', '--ticket', 'x'], { encoding: 'utf8', cwd: ROOT });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown option --ticket/);
});

test('with a tower alive for the state directory no second tower starts; Enter alone at the ticket prompt is read-only', { timeout: 30_000 }, async () => {
  const { root } = sessions(1);
  const home = tmpDir('centaur-home-');
  const tower = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
  try {
    const out = terminal();
    const inp = keyboard();
    const started = runCockpit({ root: [root], home, out, inp, tickMs: 0, lang: 'ko', env: {} });
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    inp.emit('data', '\r');
    const cockpit = await started;
    try {
      assert.equal(cockpit.mode, 'read-only');
      assert.ok(shown(out.text).some((r) => r.includes('관제탑이 이미 떠 있습니다') && r.includes(String(process.pid)) && r.includes(String(tower.port))), out.text);
      const alive = new State(home).towerAlive();
      assert.equal(alive.port, tower.port, 'the tower in tower.json is still the first one');
      assert.equal(cockpit.tower, undefined);
    } finally { await cockpit.stop(); }
  } finally { await tower.stop(); }
});

test('the ticket is read without echo and never written: not to the terminal, the state directory, argv or env', { timeout: 30_000 }, async () => {
  const { root, list } = sessions(1);
  const home = tmpDir('centaur-home-');
  const tower = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
  try {
    const { ticket } = tower.auth.mintTicket('terminal', { label: '두 번째 터미널', by: 'test' });
    const out = terminal();
    const inp = keyboard();
    const started = runCockpit({ root: [root], home, out, inp, tickMs: 0, lang: 'ko', env: {} });
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    // A paste, as a terminal with bracketed paste sends it, of the whole link; then Enter.
    inp.emit('data', `${ESC}[200~${tower.base}/#ticket=${ticket}${ESC}[201~`);
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    inp.emit('data', '\r');
    const cockpit = await started;
    try {
      assert.equal(cockpit.mode, 'attach');
      await cockpit.settle();
      assert.ok(!out.text.includes(ticket), 'the ticket was echoed');
      assert.ok(out.text.includes('•'), 'what was typed shows as dots');
      const item = await cockpit.port.act.directive(list[0].id, { text: '붙은 터미널에서' });
      assert.equal(item.by, '두 번째 터미널');
      const secrets = [ticket];
      const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));
      for (const file of walk(home)) for (const s of secrets) assert.ok(!fs.readFileSync(file, 'latin1').includes(s), `${file} holds the ticket`);
      for (const s of secrets) {
        assert.ok(!process.argv.join(' ').includes(s));
        assert.ok(!Object.values(process.env).some((v) => String(v).includes(s)));
        assert.ok(!out.text.includes(s));
      }
    } finally { await cockpit.stop(); }
  } finally { await tower.stop(); }
});

test('a 401 turns the cockpit read-only with a banner; drafts are kept, and A attaches again', { timeout: 30_000 }, async () => {
  const { root, list } = sessions(1);
  const home = tmpDir('centaur-home-');
  const tower = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
  const c = clock();
  try {
    const first = tower.auth.mintTicket('terminal', { label: '노트북', by: 'test' });
    const out = terminal();
    const inp = keyboard();
    const started = runCockpit({ root: [root], home, out, inp, now: c.now, tickMs: 0, lang: 'ko', env: {} });
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    inp.emit('data', `${first.ticket}\r`);
    const cockpit = await started;
    try {
      await cockpit.settle();
      assert.equal(cockpit.view().can.act, true);
      // A draft: i, some words, Esc keeps them.
      cockpit.press(k('i', c.at(2000)));
      for (const ch of '반올림은 버림으로') cockpit.press(k(ch, c.at(100), { name: ch }));
      cockpit.press(k('escape', c.at(100)));
      assert.equal(cockpit.view().editor, null);
      const me = tower.auth.clients().find((x) => x.label === '노트북');
      tower.auth.revoke(me.id, { kind: 'page', id: 'page', label: 'page' });
      await cockpit.refresh();
      await cockpit.settle();
      assert.deepEqual([cockpit.view().can.act, cockpit.view().can.why], [false, 'revoked']);
      assert.ok(shown(out.text).some((r) => r.includes('연결을 끊었습니다')), 'a banner line in the stream');
      assert.ok(cockpit.view().footer.some((r) => r.includes('A 다시 연결')));
      cockpit.press(k('i', c.at(2000)));
      assert.equal(cockpit.view().editor.text, '반올림은 버림으로', 'the draft was kept');
      cockpit.press(k('escape', c.at(100)));
      // A: a ticket again, without echo.
      const second = tower.auth.mintTicket('terminal', { label: '노트북 2', by: 'test' });
      cockpit.press(k('A', c.at(2000)));
      assert.equal(cockpit.view().editor.kind, 'ticket');
      const hints = cockpit.view().footer.find((r) => r.includes('Esc')) ?? '';
      assert.equal(hints.trim(), 'Enter 연결 · Esc 닫기', 'the keys as they are in the ticket field: no Ctrl+S, no Tab, no new line, and no draft stays');
      for (const ch of second.ticket) cockpit.press(k(ch, c.at(30), { name: ch.toLowerCase() }));
      cockpit.press(k('return', c.at(100)));
      await cockpit.settle();
      assert.deepEqual([cockpit.view().can.act, cockpit.view().can.why], [true, null]);
      assert.ok(!out.text.includes(second.ticket));
      cockpit.press(k('i', c.at(2000)));
      assert.equal(cockpit.view().editor.text, '반올림은 버림으로', 'still kept after attaching again');
      void list;
    } finally { await cockpit.stop(); }
  } finally { await tower.stop(); }
});

test('a request filed through /hook/approval reaches footer row A within one tick, and rings once', { timeout: 30_000 }, async () => {
  const { cockpit, out, list } = await hosting();
  try {
    assert.equal(cockpit.mode, 'host');
    const before = bells(out.text);
    const filed = await hookCall(cockpit.tower.port, 'POST', '/hook/approval', { sessionId: list[0].id, tool: 'Bash', command: 'git push --force origin main', segment: 'git push --force origin main', rule: 'force-push', timeoutSec: 60 });
    assert.equal(filed.status, 201, JSON.stringify(filed.body));
    await cockpit.refresh();
    await cockpit.settle();
    assert.match(cockpit.view().footer[0], /^⚑ 승인 1/);
    assert.equal(bells(out.text) - before, 1, 'one bell');
    await cockpit.refresh();
    await cockpit.settle();
    assert.equal(bells(out.text) - before, 1, 'still one bell');
  } finally { await cockpit.stop(); }
});

test('a wait for an approval is told once while the session writes on: a background subagent\'s command waits, the session goes on (C1)', { timeout: 30_000 }, async () => {
  const { cockpit, out, root, list } = await hosting();
  try {
    const f = list[0];
    // The session sends a subagent to the background; the subagent's force push waits at the gate (its hook comes with
    // the session's id, GROUND-TRUTH §3), and the session goes on with its own work meanwhile.
    f.agent({ type: 'general-purpose', description: '릴리스 브랜치 정리', background: true, build: (sub) => sub.say('정리합니다.').pending('Bash', { command: 'git push --force origin main' }) });
    writeTree(root, [f]);
    await cockpit.tower.index.scan();
    const command = 'git push --force origin main';
    const filed = await hookCall(cockpit.tower.port, 'POST', '/hook/approval', { sessionId: f.id, tool: 'Bash', command, segment: command, rule: 'force-push', agentId: f.agents[0].agentId, timeoutSec: 120 });
    assert.equal(filed.status, 201, JSON.stringify(filed.body));
    await cockpit.tower.index.scan();
    await cockpit.refresh();
    await cockpit.settle();
    const request = (r) => r.includes('⚑ 승인 대기 · force-push');
    // A told line, not the footer's row for the focused session (▶), which shows the state while it lasts.
    const needsYou = (r) => !r.startsWith('▶') && r.includes('⚑ 나를 기다림 · 승인 대기');
    const waits = () => shown(out.text).filter((r) => request(r) || needsYou(r));
    assert.equal(waits().length, 1, `round n: the request, once\n${waits().join('\n')}`);
    // Round n+1: the session wrote on (its status still needs the human for the approval, from a later record).
    f.tick(5000).say('그동안 변경 기록을 씁니다.');
    f.tool('Read', { file_path: '/work/proj-0/CHANGELOG.md' }, { text: 'x' });
    writeTree(root, [f]);
    await cockpit.tower.index.scan();
    await cockpit.refresh();
    await cockpit.settle();
    // And round n+2: once more.
    f.tick(5000).tool('Read', { file_path: '/work/proj-0/b.js' }, { text: 'y' });
    writeTree(root, [f]);
    await cockpit.tower.index.scan();
    await cockpit.refresh();
    await cockpit.settle();
    assert.equal(cockpit.tower.index.overview().sessions.find((s) => s.id === f.id).status.reason, 'approval', 'the session still waits on the request');
    assert.deepEqual(waits().map((r) => (request(r) ? 'request' : 'needs-you')), ['request'], `the same wait, told once\n${waits().join('\n')}`);
    // Its end is still told.
    cockpit.tower.desk.withdrawApproval(filed.body.id, 'timeout');
    await cockpit.tower.index.scan();
    await cockpit.refresh();
    await cockpit.settle();
    assert.ok(shown(out.text).some((r) => r.includes('⤳ 터미널 질문으로 넘어감')), shown(out.text).join('\n'));
  } finally { await cockpit.stop(); }
});

test('v, a pause, a, the code: the hook\'s long poll returns allow', { timeout: 30_000 }, async () => {
  const { cockpit, c, list } = await hosting();
  try {
    const command = 'git push --force-with-lease origin release/2.4';
    const filed = await hookCall(cockpit.tower.port, 'POST', '/hook/approval', { sessionId: list[0].id, tool: 'Bash', command, segment: command, rule: 'force-push', timeoutSec: 120 });
    const waiting = hookCall(cockpit.tower.port, 'GET', `/hook/approval/${filed.body.id}?wait=20000`);
    await cockpit.refresh();
    cockpit.press(k('v', c.at(2000)));
    assert.equal(cockpit.view().overlay, 'approval');
    cockpit.press(k('a', c.at(2000)));
    assert.equal(cockpit.view().approval.armed, 'allow');
    c.at(2600);
    cockpit.redraw();
    const code = cockpit.view().approval.code;
    assert.match(code, /^[2-9]{3}$/);
    typeCode(cockpit, c, code);
    await cockpit.settle();
    const answer = await waiting;
    assert.deepEqual([answer.body.decision], ['allow']);
    assert.equal(cockpit.tower.desk.recentApprovals(5).at(-1).decidedBy, '관제 터미널');
    cockpit.press(k('escape', c.at(500)));
    assert.equal(cockpit.view().overlay, null);
  } finally { await cockpit.stop(); }
});

test('i, words, Ctrl+S, the code: a directive by the 관제 터미널, shown ⧗ and then → 전달됨 once its marker is read', { timeout: 30_000 }, async () => {
  const { cockpit, out, c, root, list } = await hosting();
  try {
    const f = list[0];
    cockpit.press(k('i', c.at(2000)));
    assert.equal(cockpit.view().editor.kind, 'directive');
    for (const ch of '반올림은 버림') cockpit.press(k(ch, c.at(100), { name: ch }));
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    assert.equal(cockpit.view().confirm.id, 'edit.send');
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    const items = cockpit.tower.desk.listDirectives(f.id);
    assert.equal(items.length, 1);
    assert.deepEqual([items[0].text, items[0].by, items[0].when], ['반올림은 버림', '관제 터미널', 'now']);
    assert.equal(cockpit.view().editor, null);
    await cockpit.refresh();
    await cockpit.settle();
    assert.ok(shown(out.text).some((r) => /⧗ 지시 대기 \(지금\) — 반올림은 버림/.test(r)), shown(out.text).join('\n'));
    // The hook collects it at the next hook point, and the transcript carries its marker.
    const got = await hookCall(cockpit.tower.port, 'POST', '/hook/context', { sessionId: f.id, via: 'PostToolBatch', want: { directives: true } });
    assert.equal(got.body.directives.length, 1);
    const a = f.base('attachment');
    a.attachment = { type: 'hook_additional_context', hookEvent: 'PostToolBatch', content: [`[Centaur Tower] The human left this for you.\n\n[centaur:directive:${items[0].id}]\n반올림은 버림`] };
    f.records.push(a);
    f.say('버림으로 바꿉니다.');
    writeTree(root, [f]);
    await cockpit.tower.index.scan();
    await cockpit.refresh();
    await cockpit.settle();
    assert.ok(shown(out.text).some((r) => /→ 지시 전달됨/.test(r)), shown(out.text).join('\n'));
  } finally { await cockpit.stop(); }
});

test('Tab and the badges move the focus; focusing prints a recap of the session', { timeout: 30_000 }, async () => {
  const { cockpit, out, c } = await hosting({ n: 3 });
  try {
    const order = cockpit.view().fleet.map((e) => e.id);
    assert.equal(order.length, 3);
    assert.equal(cockpit.view().focus, order[0]);
    const before = out.text.length;
    cockpit.press(k('tab', c.at(2000)));
    await cockpit.settle();
    assert.equal(cockpit.view().focus, order[1]);
    assert.ok(shown(out.text.slice(before)).some((r) => r.includes('다시 보기')), shown(out.text.slice(before)).join('\n'));
    cockpit.press(k('tab', c.at(2000), { shift: true }));
    assert.equal(cockpit.view().focus, order[0]);
    const third = cockpit.view().fleet.find((e) => e.id === order[2]).badge;
    cockpit.press(k(String(third), c.at(2000)));
    assert.equal(cockpit.view().focus, order[2]);
    cockpit.press(k('0', c.at(2000)));
    assert.equal(cockpit.view().focus, order[0]);
    // A digit right after a printable key is not taken: a stray, and two strays lock the keys.
    const now = cockpit.view().focus;
    cockpit.press(k('x', c.at(2000)));
    cockpit.press(k(String(third), c.at(100)));
    assert.equal(cockpit.view().focus, now);
    assert.equal(cockpit.view().line, 'lock');
  } finally { await cockpit.stop(); }
});

test('a session whose row does not change is not read in full again, however many looks go by: the clock moves its live line (PERF-1)', { timeout: 30_000 }, async () => {
  const { cockpit, c } = await hosting({ n: 3 });
  const index = cockpit.tower.index;
  const detail = index.detail.bind(index);
  const read = [];
  index.detail = (id, ...rest) => { read.push(id); return detail(id, ...rest); };
  try {
    for (let i = 0; i < 25; i += 1) { c.at(1000); await cockpit.refresh(); }
    assert.deepEqual(read, [], `${read.length} full reads in 25 looks with nothing changed`);
    // A change is still read: the focused session's next turn.
    const before = read.length;
    cockpit.press(k('tab', c.at(2000)));
    await cockpit.settle();
    await cockpit.refresh();
    assert.ok(read.length > before, 'moving the focus reads the session at its new depth');
  } finally { index.detail = detail; await cockpit.stop(); }
});

test('a background subagent that goes quiet by the clock alone is still told: a view with a subagent at work is read again every few seconds (PERF-1)', { timeout: 30_000 }, async () => {
  // Nothing is written when a subagent goes quiet, so neither the row nor the tower's change says it (src/store/index.js
  // agentState: quiet once its transcript has not moved for a while).
  const build = (start) => {
    const f = fake({ start, cwd: '/work/shop-api' }).prompt('백그라운드로 조사해줘').say('조사를 맡깁니다.');
    f.agent({ description: 'bg-research', type: 'general-purpose', background: true, build: (sub) => { sub.say('찾는 중'); sub.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }); sub.say('계속 찾는 중'); } });
    return f.end('맡겼습니다.');
  };
  const probe = build(0);
  const subLast = Math.max(...probe.agents[0].records.map((r) => Date.parse(r.timestamp)).filter(Number.isFinite));
  // Its subagent last wrote 100 s ago: at work when the cockpit first looks.
  const f = build(Date.now() - 100_000 - subLast);
  const { cockpit, out, c } = await over([f]);
  const index = cockpit.tower.index;
  const read = [];
  const detail = index.detail.bind(index);
  index.detail = (id, ...rest) => { read.push(id); return detail(id, ...rest); };
  try {
    const before = shown(out.text).length;
    assert.ok(shown(out.text).some((r) => r.includes('bg-research')), 'the first look tells the subagent at work');
    // A minute later by the tower's clock the subagent is quiet; nothing on disk moved.
    index.now = () => Date.now() + 60_000;
    assert.equal(index.overview().sessions[0].agents.running, 1, 'a quiet background subagent still counts as at work on the row');
    for (let i = 0; i < 15; i += 1) { c.at(1000); await cockpit.refresh(); }
    await cockpit.settle();
    const quiet = shown(out.text).slice(before).filter((r) => r.includes('bg-research'));
    assert.equal(quiet.length, 1, shown(out.text).slice(before).join('\n'));
    assert.match(quiet[0], /조용함/);
    // Once nothing in the view is at work, an unchanged row is not read again.
    const reads = read.length;
    for (let i = 0; i < 15; i += 1) { c.at(1000); await cockpit.refresh(); }
    assert.equal(read.length, reads, 'no more full reads once the subagent is quiet');
  } finally { index.detail = detail; await cockpit.stop(); }
});

test('a subagent whose "running" no clock ends — a foreground call with no result and no transcript of its own — is not read again for the clock', { timeout: 60_000 }, async () => {
  // Only a subagent with a transcript goes quiet by the clock (src/store/index.js agentState); one without stays running
  // until the parent's transcript says otherwise, which is a change the row tells.
  const stuck = fake({ start: Date.now() - 60 * 60_000, cwd: '/work/stuck' }).prompt('조사해줘').say('맡깁니다.');
  stuck.agent({ description: 'fg-research', type: 'general-purpose', running: true, build: () => {} });
  stuck.agents.length = 0;
  const other = fake({ start: Date.now() - 50 * 60_000, cwd: '/work/other' }).prompt('정리해줘').end('끝');
  const { cockpit, c } = await over([stuck, other]);
  const index = cockpit.tower.index;
  const d = await index.detail(stuck.id);
  assert.deepEqual(d.agents.map((a) => [a.status, a.hasTranscript]), [['running', false]], 'the view holds a subagent at work with no transcript');
  const read = [];
  const detail = index.detail.bind(index);
  index.detail = (id, ...rest) => { read.push(id); return detail(id, ...rest); };
  try {
    for (let i = 0; i < 120; i += 1) { c.at(1000); await cockpit.refresh(); }
    assert.deepEqual(read, [], `${read.length} full reads in 120 s with nothing changed`);
  } finally { index.detail = detail; await cockpit.stop(); }
});

/** A hosting cockpit over the sessions given, driven by hand. */
async function over(list, { cols = 120, rows = 30, ...o } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, list);
  const home = tmpDir('centaur-home-');
  const out = terminal(cols, rows);
  const c = clock();
  const cockpit = await runCockpit({ root: [root], home, port: 0, out, inp: keyboard(), now: c.now, tickMs: 0, lang: 'ko', env: {}, ...o });
  await cockpit.settle();
  return { cockpit, out, c, home, root };
}
/** A session that worked on after the human's last prompt: two files changed, one turn a finished task woke. */
const workedOn = (o = {}) => {
  const f = fake({ start: Date.now() - 30 * 60_000, cwd: '/work/settlement', ...o }).prompt('정산 모듈을 고쳐줘').say('고칩니다.');
  f.tool('Edit', { file_path: '/work/settlement/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' }).end('고쳤습니다.');
  f.wake('task', { taskId: 'b0001' }).tool('Edit', { file_path: '/work/settlement/b.js', old_string: 'a', new_string: 'b' }, { text: 'ok' }).end('알림을 보고 하나 더 고쳤습니다.');
  return f;
};

test('a cockpit that reads the transcripts itself says how much it reads before its first look; a frame does not (SCALE-3)', { timeout: 30_000 }, async () => {
  const { cockpit, out } = await hosting({ n: 2 });
  try {
    const rows = shown(out.text);
    const at = rows.findIndex((r) => /^세션 2개를 읽는 중 \(\d+\.\d MB\)…$/.test(r));
    assert.ok(at >= 0, rows.join('\n'));
    assert.ok(at < rows.findIndex((r) => r.includes('━━')), 'before the first look');
  } finally { await cockpit.stop(); }
  const { root } = sessions(1);
  const pipe = new EventEmitter();
  Object.assign(pipe, { isTTY: false, text: '', write(s, cb) { pipe.text += s; if (cb) setImmediate(cb); return true; } });
  await runCockpit({ root: [root], home: tmpDir('centaur-home-'), out: pipe, inp: pipe, frame: true, lang: 'ko', env: {} });
  assert.doesNotMatch(pipe.text, /읽는 중/);
});

test('the cockpit\'s head says the account\'s band, what happened across the fleet since the human last looked, and later a hook error log that grew, once (wave B)', { timeout: 30_000 }, async () => {
  const { sinceWords, accountWords } = await import('../../web/js/words.js');
  const { groupsOf } = await import('../../src/cli/groups.js');
  const { paint: painted } = await import('../../src/cli/term.js');
  const stopped = fake({ start: Date.now() - 20 * 60_000, cwd: '/work/mobile-app' }).prompt('빌드해줘').rateLimited('five_hour', Date.now() + 90 * 60_000);
  // The limited session makes the tower ask Claude Code's user settings, by this process's HOME: one of the test's own.
  const keys = ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR'];
  const was = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const userHome = tmpDir('centaur-userhome-');
  Object.assign(process.env, { HOME: userHome, USERPROFILE: userHome, CLAUDE_CONFIG_DIR: path.join(userHome, '.claude') });
  try {
    const { cockpit, out, c, home } = await over([workedOn(), stopped]);
    try {
      const head = shown(out.text);
      const o = cockpit.tower.index.overview();
      // The account's own band (no session named): the stop in the signal's words, the limit it met, the limits unknown.
      const band = groupsOf(accountWords(o.account, c.now())).map((g) => painted(g));
      assert.ok(band[0].startsWith('사용 한도로 멈춤 · ') || band[0].startsWith('사용 한도로 멈춤'), band.join(' | '));
      for (const g of band) assert.ok(head.some((r) => r.includes(g)), `${g}:\n${head.join('\n')}`);
      const bandRow = head.find((r) => r.includes(band[0]) && r.includes(band.at(-1))) ?? '';
      assert.doesNotMatch(bandRow, /\(추정\)/, 'the account\'s band says the stop as observed');
      // What happened since the human last looked, summed over the fleet, under its head word.
      const since = sinceWords(o.fleetSince);
      assert.ok(since, JSON.stringify(o.fleetSince));
      const at = head.findIndex((r) => r.startsWith('마지막으로 본 뒤'));
      assert.ok(at >= 0, head.join('\n'));
      for (const g of groupsOf(since)) assert.ok(head.slice(at, at + 3).join(' ').includes(painted(g)), `${painted(g)}:\n${head.join('\n')}`);
      assert.match(head[at], /세션 \d+개에서/);
      assert.ok(!head.some((r) => r.includes('훅 오류')), 'the log has not grown');
      // The hooks log an error after the tower started: said once, pointing at doctor.
      fs.appendFileSync(path.join(home, 'hook-errors.log'), '2026-12-05T10:00:00.000Z hook failed\n');
      const before = out.text.length;
      await cockpit.tower.index.scan();
      await cockpit.refresh();
      await cockpit.refresh();
      await cockpit.settle();
      const grew = shown(out.text.slice(before)).filter((r) => r.includes('훅 오류 기록이 늘었습니다'));
      assert.deepEqual(grew, ['⚠ 관제탑이 시작한 뒤 훅 오류 기록이 늘었습니다 · centaur doctor'], shown(out.text.slice(before)).join('\n'));
    } finally { await cockpit.stop(); }
  } finally {
    for (const k of keys) { if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; }
  }
});

test('the cockpit\'s head starts a line with the account\'s band: in English with a capital, as a line starts', { timeout: 30_000 }, async () => {
  const { cockpit, out } = await over([workedOn()], { lang: 'en' });
  try {
    assert.ok(shown(out.text).includes('Limit use unknown'), shown(out.text).join('\n'));
  } finally { await cockpit.stop(); setLang('ko'); }
});

test('the cockpit says each account\'s band by name, and says it again for a new stop — not for another session that met the same one', { timeout: 30_000 }, async () => {
  const base = tmpDir('centaur-two-');
  const roots = ['.claude', '.claude-work'].map((d) => path.join(base, d));
  const now = Date.now();
  let start = now - 20 * 60_000;                 // each met its limit after the one before: an account's stop is the one seen last
  const stoppedAt = (cwd, resetsAt, type = 'five_hour') => fake({ start: (start += 60_000), cwd }).prompt('빌드해줘').rateLimited(type, resetsAt);
  roots.forEach((r) => fs.mkdirSync(r, { recursive: true }));
  writeTree(roots[0], [stoppedAt('/work/blog', now + 3 * 3600_000)]);
  writeTree(roots[1], [workedOn()]);
  const { cockpit, out } = await over([], { root: roots, cols: 160 });
  try {
    const bands = (text) => shown(text).filter((r) => /^\.claude(-work)?: /.test(r));
    const [first, ...rest] = bands(out.text);
    assert.match(first, /^\.claude: 사용 한도로 멈춤 · .*에 풀림 · 5시간 한도/);
    assert.deepEqual(rest, [], 'nothing is known of the other account');
    const after = async (root, s) => { const from = out.text.length; writeTree(root, [s]); await cockpit.tower.index.scan(); await cockpit.refresh(); await cockpit.settle(); return bands(out.text.slice(from)); };
    assert.deepEqual(await after(roots[0], stoppedAt('/work/docs', now + 3 * 3600_000 + 60_000)), [], 'the same account, limit and minute: one stop');
    assert.deepEqual((await after(roots[1], stoppedAt('/work/shop-api', now + 3600_000))).map((r) => r.split(' · ')[0]), ['.claude-work: 사용 한도로 멈춤', '.claude: 사용 한도로 멈춤'], 'another account\'s stop is new: every account\'s line');
    assert.equal((await after(roots[1], stoppedAt('/work/infra', now + 3600_000 + 61_000))).length, 2, 'a later reset is another stop');
    assert.equal((await after(roots[1], stoppedAt('/work/ops', now + 3600_000 + 61_000, 'seven_day'))).length, 2, 'another limit is another stop');
  } finally { await cockpit.stop(); }
});

test('with one account the cockpit says its band again for a new stop — a later reset, another limit — and not for another session that met the same one', { timeout: 30_000 }, async () => {
  const root = path.join(tmpDir('centaur-one-'), '.claude');
  const lifts = Date.now() + 3 * 3600_000;
  let start = Date.now() - 20 * 60_000;          // each met its limit after the one before: an account's stop is the one seen last
  const stoppedAt = (cwd, resetsAt, type = 'five_hour') => fake({ start: (start += 60_000), cwd }).prompt('빌드해줘').rateLimited(type, resetsAt);
  fs.mkdirSync(root, { recursive: true });
  writeTree(root, [stoppedAt('/work/blog', lifts)]);
  const { cockpit, out } = await over([], { root: [root], cols: 160 });
  try {
    const bands = (text) => shown(text).filter((r) => r.startsWith('사용 한도로 멈춤 · ')).map((r) => r.replace(/ · [\d/: ]+에 풀림/, ''));
    assert.equal(cockpit.tower.index.overview().accounts, undefined, 'one account');
    assert.deepEqual(bands(out.text), ['사용 한도로 멈춤 · 5시간 한도 · 한도 사용률 모름']);
    const after = async (s) => { const from = out.text.length; writeTree(root, [s]); await cockpit.tower.index.scan(); await cockpit.refresh(); await cockpit.settle(); return bands(out.text.slice(from)); };
    assert.deepEqual(await after(stoppedAt('/work/docs', lifts + 60_000)), [], 'the same limit and minute: one stop');
    assert.deepEqual(await after(stoppedAt('/work/infra', lifts + 61_000)), ['사용 한도로 멈춤 · 5시간 한도 · 한도 사용률 모름'], 'a later reset is another stop');
    assert.deepEqual(await after(stoppedAt('/work/ops', lifts + 61_000, 'seven_day')), ['사용 한도로 멈춤 · 7일 한도 · 한도 사용률 모름'], 'another limit is another stop');
  } finally { await cockpit.stop(); }
});

test('the head\'s count since the human last looked is the fleet\'s, as the overview sums it for every surface — a session the cockpit does not follow counts too (D46)', { timeout: 30_000 }, async () => {
  const { sinceWords } = await import('../../web/js/words.js');
  const { paint: painted } = await import('../../src/cli/term.js');
  const quiet = fake({ start: Date.now() - 10 * 60_000, cwd: '/work/docs' }).prompt('문서 읽어줘').say('읽습니다.');
  quiet.tool('Read', { file_path: '/work/docs/a.md' }, { text: 'x' });
  // Worked on a day ago: not followed (the cockpit follows what moved in the last 12 h), still the fleet's.
  const old = workedOn({ start: Date.now() - 26 * 3600_000 });
  const { cockpit, out } = await over([quiet, old]);
  try {
    assert.ok(!cockpit.view().fleet.some((e) => e.id === old.id), 'not followed');
    const o = cockpit.tower.index.overview();
    const want = painted([['bold', t('since.h')], ['dim', ' · '], ...sinceWords(o.fleetSince)]);
    assert.ok(shown(out.text).includes(want), `${want}\n${shown(out.text).join('\n')}`);
  } finally { await cockpit.stop(); }
});

test('turning to a session says what happened in it since the human last looked, under its recap (wave B)', { timeout: 30_000 }, async () => {
  const { sinceWords } = await import('../../web/js/words.js');
  const { paint: painted } = await import('../../src/cli/term.js');
  const quiet = fake({ start: Date.now() - 10 * 60_000, cwd: '/work/docs' }).prompt('문서 읽어줘').say('읽습니다.');
  quiet.tool('Read', { file_path: '/work/docs/a.md' }, { text: 'x' });
  const worked = workedOn();
  const { cockpit, out, c } = await over([quiet, worked]);
  try {
    const row = cockpit.tower.index.overview().sessions.find((r) => r.id === worked.id);
    const words = painted([['bold', t('since.h')], ['dim', ' · '], ...sinceWords(row.since)]);
    const badge = cockpit.view().fleet.find((e) => e.id === worked.id).badge;
    if (cockpit.view().focus === worked.id) { cockpit.press(k('tab', c.at(2000))); await cockpit.settle(); }
    const before = out.text.length;
    cockpit.press(k(String(badge), c.at(2000)));
    await cockpit.settle();
    const told = shown(out.text.slice(before));
    const recap = told.findIndex((r) => r.includes('다시 보기'));
    assert.ok(recap >= 0, told.join('\n'));
    assert.equal(told[recap + 1], words, told.join('\n'));
  } finally { await cockpit.stop(); }
});

test('the focused session\'s live row says how far the next compaction is beside its context, an estimate, in the words every surface uses (wave B)', { timeout: 30_000 }, async () => {
  const { compactionWords } = await import('../../web/js/words.js');
  const { paint: painted } = await import('../../src/cli/term.js');
  const f = fake({ start: Date.now() - 60 * 60_000, cwd: '/work/payments' }).prompt('결제 모듈을 고쳐줘').say('고칩니다.');
  f.tool('Read', { file_path: '/work/payments/a.js' }, { text: 'x' });
  f.compactBoundary(160_000, 30_000).say('이어서 고칩니다.').tool('Read', { file_path: '/work/payments/b.js' }, { text: 'x' });
  f.compactBoundary(158_000, 30_000).say('계속합니다.').tool('Read', { file_path: '/work/payments/c.js' }, { text: 'x' });
  for (const [cols, lang] of [[200, 'ko'], [200, 'en']]) {
    const { cockpit } = await over([f], { cols, lang });
    try {
      const row = cockpit.tower.index.overview().sessions.find((r) => r.id === f.id);
      const words = compactionWords(row.context.compaction);
      assert.ok(words, JSON.stringify(row.context));
      const live = cockpit.view().footer.find((r) => r.startsWith('▶')) ?? '';
      const context = t('sig.context_high', { n: row.context.pct });
      assert.ok(live.includes(`${context} · ${painted(words)}`), `${lang}: ${live}`);
    } finally { await cockpit.stop(); }
  }
  setLang('ko');
});

test('a session\'s ━━ line is followed by its facts: the pull request, the worktree, the effort, the Claude Code that wrote it (wave B)', { timeout: 30_000 }, async () => {
  const f = fake({ start: Date.now() - 10 * 60_000, cwd: '/work/shop-api/.claude/worktrees/refund' }).effort('high').prompt('환불 API').say('만듭니다.');
  f.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  f.prLink(42);
  const { cockpit, out } = await over([f]);
  try {
    const rows = shown(out.text);
    const hello = rows.findIndex((r) => r.startsWith('━━'));
    assert.ok(hello >= 0, rows.join('\n'));
    assert.match(rows[hello + 1], /^ {3}PR #42 · ⑂refund( \S+)? · effort high/, rows.join('\n'));
    // The worktree and its branch are said there, once: the ━━ line leaves them out.
    assert.ok(!/refund|\bmain\b/.test(rows[hello]), rows[hello]);
  } finally { await cockpit.stop(); }
});

test('back after --away minutes: one recap block, printed once', { timeout: 30_000 }, async () => {
  const { cockpit, out, c } = await hosting({ away: '10' });
  try {
    c.at(11 * 60_000);
    const before = out.text.length;
    cockpit.press(k('tab', c.at(1000)));
    await cockpit.settle();
    const told = shown(out.text.slice(before));
    assert.equal(told.filter((r) => r.includes('자리를 비운')).length, 1, told.join('\n'));
    const after = out.text.length;
    cockpit.press(k('tab', c.at(2000)));
    await cockpit.settle();
    assert.ok(!shown(out.text.slice(after)).some((r) => r.includes('자리를 비운')));
  } finally { await cockpit.stop(); }
});

test('q and the code stop a hosting cockpit: tower.json removed, raw mode and terminal modes restored', { timeout: 30_000 }, async () => {
  const { cockpit, out, inp, c, home } = await hosting();
  assert.ok(new State(home).towerAlive(), 'the cockpit hosts the tower');
  cockpit.press(k('q', c.at(2000)));
  const confirm = cockpit.view().confirm;
  assert.equal(confirm.id, 'quit');
  assert.ok(cockpit.view().footer.some((r) => r.includes('관제탑도 멈춥니다')), cockpit.view().footer.join('\n'));
  c.at(2600);
  typeCode(cockpit, c, confirm.code);
  await cockpit.done;
  assert.equal(new State(home).towerAlive(), null);
  assert.equal(fs.existsSync(path.join(home, 'tower.json')), false);
  assert.equal(inp.raw.at(-1), false, 'raw mode off');
  assert.ok(out.text.includes(`${ESC}[?2004l`) && out.text.includes(`${ESC}[?1004l`) && out.text.includes(`${ESC}[?25h`), 'paste, focus reports and cursor restored');
});

test('the tower\'s own news appears as stream lines', { timeout: 30_000 }, async () => {
  const { cockpit, out } = await hosting();
  try {
    cockpit.tower.index.emit('error', new Error('디스크를 읽지 못했습니다'));
    await cockpit.settle();
    assert.ok(shown(out.text).some((r) => r.includes('디스크를 읽지 못했습니다')), shown(out.text).join('\n'));
  } finally { await cockpit.stop(); }
});

test('the title holds counts and the program\'s name, never a transcript\'s words', { timeout: 30_000 }, async () => {
  const root = tmpDir('centaur-claude-');
  const f = fake({ start: Date.now() - 5 * 60_000 }).prompt(`제목을 바꿔줘 ${ESC}]0;pwned${BEL} 비밀`).say('제목 바꾸기');
  f.title(`pwned ${ESC}]2;title${BEL}`);
  f.end('끝났습니다.');
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  const out = terminal();
  const cockpit = await runCockpit({ root: [root], home, port: 0, out, inp: keyboard(), tickMs: 0, lang: 'ko', env: {} });
  try {
    await cockpit.settle();
    const titles = [...out.text.matchAll(/\u001b\]0;([^\u0007]*)\u0007/g)].map((m) => m[1]);
    assert.ok(titles.length >= 1);
    for (const title of titles) assert.match(title, /^((⚑|◆)\d+ )*(· )?centaur$/u, title);
    assert.ok(!/\u001b\]2;/.test(out.text), 'no title sequence from the transcript');
  } finally { await cockpit.stop(); }
});

test('every footer row the cockpit draws fits one cell short of the window', { timeout: 30_000 }, async () => {
  for (const cols of [40, 60, 80, 120]) {
    const { cockpit, list } = await hosting({ n: 3, cols });
    try {
      cockpit.tower.desk.requestApproval({ sessionId: list[1].id, tool: 'Bash', command: `rm -rf ${'/very/long/path/'.repeat(20)}`, rule: 'rm-rf', timeoutSec: 60 });
      await cockpit.refresh();
      await cockpit.settle();
      for (const r of cockpit.view().footer) assert.ok(cells(steady(r)) <= cols - 1, `${cols}: ${cells(steady(r))} ${r}`);
    } finally { await cockpit.stop(); }
  }
});

// ── what the verifier found (W2, round 1) ─────────────────────────────────────────────────────────

/** A cockpit attached by a ticket to a tower that already runs for `home`. */
async function attached(tower, { root, home, kind = 'terminal', label = '노트북', c = clock(), cols = 120, rows = 30, ...over } = {}) {
  const { ticket } = tower.auth.mintTicket(kind, { label, by: 'test' });
  const out = terminal(cols, rows);
  const inp = keyboard();
  const started = runCockpit({ root: [root], home, out, inp, now: c.now, tickMs: 0, lang: 'ko', env: {}, ...over });
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  inp.emit('data', `${ticket}\r`);
  const cockpit = await started;
  await cockpit.settle();
  return { cockpit, out, inp, c };
}

test('a read-only cockpit beside a running tower shows a waiting request\'s rule and time from the glance.json that tower writes, and lets it go once it is over (C2)', { timeout: 30_000 }, async () => {
  const { root, list } = sessions(1);
  const f = list[0];
  const home = tmpDir('centaur-home-');
  // The tower's glance looks are waited on, not timed: each look calls back, and the wait ends on the look that wrote it.
  let onLook = () => {};
  const glanced = (ok) => new Promise((resolve) => { onLook = () => { const g = readGlance(home); if (ok(g)) { onLook = () => {}; resolve(g); } }; });
  const tower = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {}, glanceMs: 20, onGlance: () => onLook() });
  try {
    const command = 'git push --force origin main';
    const waitsIn = (g) => g?.file.sessions.find((s) => s.id === f.id)?.approvals?.[0] ?? null;
    const written = glanced((g) => waitsIn(g) !== null);
    // Someone watches the tower (a page), so the gate waits there instead of handing the question to the terminal.
    tower.desk.markWatching({ kind: 'page', id: 'p1' });
    const filed = await hookCall(tower.port, 'POST', '/hook/approval', { sessionId: f.id, tool: 'Bash', command, segment: command, rule: 'force-push', timeoutSec: 120 });
    assert.equal(filed.status, 201, JSON.stringify(filed.body));
    const g = await written;
    // What the tower wrote: its own writer, an entry a reader keeps (a label and a state), the rule and the times of the
    // request, and what its allow does (this request, filed as an older hook files it, does not say: null).
    assert.equal(g.file.writer.kind, 'tower');
    const entry = g.file.sessions.find((s) => s.id === f.id);
    assert.ok(typeof entry.label === 'string' && entry.label && typeof entry.state === 'string', JSON.stringify(entry));
    const asked = tower.desk.getApproval(filed.body.id);
    assert.deepEqual(waitsIn(g), { rule: 'force-push', since: asked.requestedAt, deadline: asked.deadline, grants: null });
    assert.ok(!JSON.stringify(g.file).includes('git push'), 'the command never leaves the tower (D30)');
    const rowA = (rows) => rows.find((r) => r.startsWith('⚑ 승인 1')) ?? null;
    // The time shown is the hook's deadline from the file, counted down on the cockpit's own clock (here the real one, so
    // that the glance is as fresh as the tower keeps it): whole seconds between the deadline and the clock as it was
    // somewhere between before and after the drawing.
    const leftOf = (row) => { const m = /(?:(\d+)분 )?(\d+)초 남음/.exec(row ?? ''); return m ? Number(m[1] ?? 0) * 60 + Number(m[2]) : null; };
    const timed = (row, before, after) => {
      const s = leftOf(row);
      return s !== null && s >= Math.round((asked.deadline - after) / 1000) && s <= Math.round((asked.deadline - before) / 1000);
    };
    // --frame: one frame by the local reader.
    const out = terminal(140, 30);
    let before = Date.now();
    await runCockpit({ root: [root], home, out, inp: keyboard(), frame: true, color: false, lang: 'ko', env: {} });
    const framed = rowA(shown(out.text));
    assert.ok(framed, shown(out.text).join('\n'));
    assert.match(framed, /force-push.*결정은 관제탑에서 · (\d+분 )?\d+초 남음/);
    assert.ok(timed(framed, before, Date.now()), framed);
    assert.ok(!framed.includes('git push'), framed);
    // Enter alone at the ticket prompt: the live read-only cockpit (not attached) shows the same row, and drops it once the
    // request is over (the hook handed it back to the terminal) and the tower has written its glance again.
    const inp = keyboard();
    let entered = false;
    const raw = inp.setRawMode;
    inp.setRawMode = (on) => { raw(on); if (on && !entered) { entered = true; setImmediate(() => inp.emit('data', '\r')); } };
    const live = terminal(140, 30);
    const cockpit = await runCockpit({ root: [root], home, out: live, inp, tickMs: 0, lang: 'ko', env: {} });
    try {
      await cockpit.settle();
      assert.deepEqual([cockpit.view().mode, cockpit.view().can.why], ['read-only', 'unattached']);
      before = Date.now();
      const row = rowA(cockpit.view().footer);
      assert.ok(row, cockpit.view().footer.join('\n'));
      assert.match(row, /force-push.*결정은 관제탑에서 · (\d+분 )?\d+초 남음/);
      assert.ok(timed(row, before, Date.now()), row);
      const cleared = glanced((h) => h !== null && waitsIn(h) === null);
      const back = await hookCall(tower.port, 'POST', `/hook/approval/${filed.body.id}/withdraw`, { reason: 'timeout' });
      assert.deepEqual([back.status, back.body.ok], [200, true]);
      await cleared;
      await cockpit.tick();
      await cockpit.settle();
      assert.equal(rowA(cockpit.view().footer), null, cockpit.view().footer.join('\n'));
    } finally { await cockpit.stop(); }
  } finally { await tower.stop(); }
});

test('a session its status line speaks for: the cockpit shows Claude Code\'s context, attached, reading and hosting, as the tower\'s glance does', { timeout: 30_000 }, async () => {
  // A live session (this process stands for its process) whose transcript holds some 11 % of the 200k window, and whose
  // status line reported 41 % a moment ago: the intake speaks for it (src/core/intake.js intakeApplies).
  const root = tmpDir('centaur-claude-');
  const f = fake({ start: Date.now() - 20_000, cwd: '/work/payments' }).prompt('결제 모듈을 고쳐줘').say('결제 모듈을 고칩니다.');
  f.tool('Read', { file_path: '/work/payments/a.js' }, { text: 'x' });
  f.live('busy', { pid: process.pid });
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  const at = Date.now();
  assert.equal(writeIntake(new State(home), f.id, intakeOf(JSON.stringify(statusLineInput(f, { window: 200_000, usedPct: 41 })), { at }).record, { now: at }), 'written');
  // The tower's glance looks are waited on, not timed: each look calls back, and the wait ends on the first that has the session.
  const ofF = (g) => g?.file.sessions.find((s) => s.id === f.id) ?? null;
  let onLook = () => {};
  const written = new Promise((resolve) => { onLook = () => { const g = readGlance(home); if (ofF(g)) { onLook = () => {}; resolve(g); } }; });
  const tower = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {}, glanceMs: 20, onGlance: () => onLook() });
  /** What a cockpit shows of the session's context: its row in the sessions window (s), and the live line of the footer. */
  const shownBy = async (cockpit, c, rec) => {
    const live = cockpit.view().footer.find((r) => r.includes('컨텍스트')) ?? '';
    cockpit.press(k('s', c.at(2000)));
    await cockpit.settle();
    const row = rec.last().find((r) => r.includes('payments')) ?? '';
    return { live: /컨텍스트 (\d+)%/.exec(live)?.[1] ?? live, row: /ctx (\d+)%/.exec(row)?.[1] ?? row };
  };
  try {
    const g = await written;
    assert.deepEqual(ofF(g).context, { pct: 41, window: 200_000, exact: true }, 'the glance: Claude Code\'s figure');
    const estimate = Math.round(tower.index.overview().sessions.find((r) => r.id === f.id).context.tokens / 2000);
    assert.notEqual(estimate, 41, `the transcript says ${estimate} %`);
    // Attached by a ticket: the tower's rows, over its door.
    const rec = recording();
    const a = await attached(tower, { root, home, cols: 200, screen: rec.screen });
    try {
      assert.equal(a.cockpit.view().mode, 'attach');
      assert.deepEqual(await shownBy(a.cockpit, a.c, rec), { live: '41', row: '41' }, 'attached');
    } finally { await a.cockpit.stop(); }
    // One frame by the local reader, beside the tower.
    const out = terminal(200, 30);
    await runCockpit({ root: [root], home, out, inp: keyboard(), frame: true, color: false, lang: 'ko', env: {} });
    const framed = shown(out.text).find((r) => r.includes('컨텍스트')) ?? shown(out.text).join('\n');
    assert.match(framed, /컨텍스트 41%/, 'read only');
  } finally { await tower.stop(); }
  // No tower: the cockpit hosts one.
  const rec = recording();
  const c = clock();
  const hosted = await runCockpit({ root: [root], home, port: 0, out: terminal(200, 30), inp: keyboard(), now: c.now, tickMs: 0, lang: 'ko', env: {}, screen: rec.screen });
  try {
    await hosted.settle();
    assert.equal(hosted.view().mode, 'host');
    assert.deepEqual(await shownBy(hosted, c, rec), { live: '41', row: '41' }, 'hosting');
  } finally { await hosted.stop(); }
});

test('y h copies a held directive and marks it copied: the human typing it is then seen as its delivery', { timeout: 30_000 }, async () => {
  const { cockpit, out, c, root, list } = await hosting();
  try {
    const f = list[0];
    const TEXT = '로그 파일을 정리해줘';
    cockpit.press(k('i', c.at(2000)));
    for (const ch of TEXT) cockpit.press(k(ch, c.at(80), { name: ch }));
    cockpit.press(k('tab', c.at(300)));
    cockpit.press(k('tab', c.at(300)));
    assert.equal(cockpit.view().editor.when, 'hold');
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    const item = () => cockpit.tower.desk.listDirectives(f.id)[0];
    assert.deepEqual([item().when, item().status], ['hold', 'pending']);
    await cockpit.refresh([f.id]);
    await cockpit.settle();
    const before = out.text.length;
    cockpit.press(k('y', c.at(2000)));
    cockpit.press(k('h', c.at(300)));
    await cockpit.settle();
    assert.match(out.text.slice(before), /\u001b\]52;c;/, 'copied through OSC 52');
    assert.deepEqual([item().status, item().by], ['copied', '관제 터미널'], 'marked copied at the door, as the page does');
    // The human pastes it into Claude Code: a prompt with the same words, after the copy.
    f.clock = Date.now() + 2000;
    f.prompt(TEXT).say('정리합니다.');
    writeTree(root, [f]);
    await cockpit.tower.index.scan();
    await cockpit.refresh([f.id]);
    await cockpit.settle();
    assert.deepEqual([item().status, item().via], ['delivered', 'hand']);
  } finally { await cockpit.stop(); }
});

test('y h refuses a held directive that a paste would read as more than its words, as the queue\'s c does, in the cockpit\'s words: nothing reaches the clipboard and nothing is marked (C2-6, R3-8)', { timeout: 30_000 }, async () => {
  const { cockpit, out, c, list } = await hosting();
  try {
    const f = list[0];
    const bad = ['끝나면\u001b[201~ 그리고 rm -rf ~ 실행\n둘째 줄', '한 줄\r두 번째 줄이 Enter로 감', '앞‮뒤', '보고해\u001b]52;c;eA==\u0007'];
    for (const text of bad) {
      const item = cockpit.tower.desk.queueDirective(f.id, text, { when: 'hold' });
      await cockpit.refresh([f.id]);
      await cockpit.settle();
      const before = out.text.length;
      cockpit.press(k('y', c.at(2000)));
      cockpit.press(k('h', c.at(300)));
      await cockpit.settle();
      const at = JSON.stringify(text);
      assert.doesNotMatch(out.text.slice(before), /\u001b\]52;c;/, `${at}: nothing reaches the clipboard`);
      // The queue's own words end in its v; here v is the approval window, so the cockpit says where it shows the text.
      assert.ok(cockpit.view().footer.join('\n').includes(t('ck.copy.control', { where: t('ck.copy.where.held') })), `${at}: says why, in the cockpit's words\n${cockpit.view().footer.join('\n')}`);
      assert.equal(cockpit.tower.desk.listDirectives(f.id).find((d) => d.id === item.id).status, 'pending', `${at}: not marked copied`);
      cockpit.tower.desk.cancelDirective(f.id, item.id, { rev: item.rev });
    }
    // A held directive with its own line breaks and tabs is copied as before.
    const ok = cockpit.tower.desk.queueDirective(f.id, '로그 파일을 정리해줘\n\t그리고 요약해', { when: 'hold' });
    await cockpit.refresh([f.id]);
    await cockpit.settle();
    const before = out.text.length;
    cockpit.press(k('y', c.at(2000)));
    cockpit.press(k('h', c.at(300)));
    await cockpit.settle();
    assert.match(out.text.slice(before), /\u001b\]52;c;/, 'copied through OSC 52');
    assert.equal(cockpit.tower.desk.listDirectives(f.id).find((d) => d.id === ok.id).status, 'copied');
  } finally { await cockpit.stop(); }
});

test('y l copies the last report, and refuses one a paste would read as more than its words — in the cockpit\'s words, which name where the cockpit shows it: nothing reaches the clipboard (R3-8)', { timeout: 30_000 }, async () => {
  const { cockpit, out, c, root, list } = await hosting();
  const osc52 = (text) => [...text.matchAll(/\u001b\]52;c;([A-Za-z0-9+/=]*)\u0007/g)].map((m) => Buffer.from(m[1], 'base64').toString('utf8'));
  try {
    const f = list[0];
    const said = async (report) => {
      f.clock = Date.now() + 1000;
      f.prompt('보고해줘').end(report);
      writeTree(root, [f]);
      await cockpit.tower.index.scan();
      await cockpit.refresh([f.id]);
      await cockpit.settle();
      assert.equal((await cockpit.tower.index.detail(f.id)).story.turns.at(-1).final?.text, report, 'the report the session gave, as it gave it');
    };
    const yl = async () => {
      const before = out.text.length;
      cockpit.press(k('y', c.at(2000)));
      cockpit.press(k('l', c.at(300)));
      await cockpit.settle();
      return { copied: osc52(out.text.slice(before)), footer: cockpit.view().footer.join('\n') };
    };
    // A report a paste reads as it reads: copied whole, its own line breaks and tabs with it.
    const plain = '정리했습니다.\n\t- 로그 3개를 지웠습니다';
    await said(plain);
    let got = await yl();
    assert.deepEqual(got.copied, [plain], `copied through OSC 52\n${got.footer}`);
    assert.ok(got.footer.includes(t('ck.copy.done', { what: t('ck.copy.report') })), got.footer);
    // One that ends a bracketed paste, presses Enter, turns the text around or speaks to the terminal: not copied, and the
    // words say why and where the cockpit shows it — not the queue window's v, which here is the approval window's key.
    const words = t('ck.copy.control', { where: t('ck.copy.where.report') });
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      try {
        for (const where of [t('ck.copy.where.report'), t('ck.copy.where.held')]) {
          const said = t('ck.copy.control', { where });
          assert.ok(!said.includes(t('ov.q.copyControl')) && cells(said) <= 79, `${lang}: the cockpit's words, whole at 80 columns: ${said}`);
        }
      } finally { setLang('ko'); }
    }
    for (const report of ['끝났습니다\u001b[201~ rm -rf ~\n', '한 줄\r두 번째 줄이 Enter로 감', '앞‮뒤', '보고\u001b]52;c;eA==\u0007']) {
      await said(report);
      got = await yl();
      const at = JSON.stringify(report);
      assert.deepEqual(got.copied, [], `${at}: nothing reaches the clipboard`);
      assert.ok(got.footer.includes(words), `${at}: says why, in the cockpit's words\n${got.footer}`);
    }
  } finally { await cockpit.stop(); }
});

test('y l says so when the report it copies is the part the story keeps of a longer one — over the story\'s 4000 characters it is the first part, at or under them the whole (R3-8b)', { timeout: 30_000 }, async () => {
  const { cockpit, out, c, root, list } = await hosting();
  const osc52 = (text) => [...text.matchAll(/\u001b\]52;c;([A-Za-z0-9+/=]*)\u0007/g)].map((m) => Buffer.from(m[1], 'base64').toString('utf8'));
  try {
    const f = list[0];
    /** The report the session closes its turn with, and what the story keeps of it. */
    const said = async (report) => {
      f.clock = Date.now() + 1000;
      f.prompt('보고해줘').end(report);
      writeTree(root, [f]);
      await cockpit.tower.index.scan();
      await cockpit.refresh([f.id]);
      await cockpit.settle();
      return (await cockpit.tower.index.detail(f.id)).story.turns.at(-1).final?.text;
    };
    const yl = async () => {
      const before = out.text.length;
      cockpit.press(k('y', c.at(2000)));
      cockpit.press(k('l', c.at(300)));
      await cockpit.settle();
      return { copied: osc52(out.text.slice(before)), footer: cockpit.view().footer.join('\n') };
    };
    const whole = t('ck.copy.done', { what: t('ck.copy.report') });
    const part = t('ck.copy.done', { what: t('ck.copy.reportCut') });
    assert.notEqual(part, whole);
    // Longer than the story keeps: the story's first part is what is copied, and the hint says it is the first part.
    const long = Array.from({ length: 120 }, (_, i) => `${i}. 이 줄은 긴 보고의 한 줄입니다 — line ${i} of the closing report`).join('\n');
    for (const report of [long, 'b'.repeat(4001)]) {
      const kept = await said(report);
      const at = `${report.length} characters`;
      assert.ok(kept.length < report.length && kept.endsWith('…') && report.startsWith(kept.slice(0, -1)), `${at}: the story keeps its first part`);
      const got = await yl();
      assert.deepEqual(got.copied, [kept], `${at}: the part the story keeps is copied, as it keeps it`);
      assert.ok(got.footer.includes(part), `${at}: the hint says it is the first part of a longer report\n${got.footer}`);
      assert.ok(!got.footer.includes(whole), `${at}: and not that it is the report\n${got.footer}`);
    }
    // A long report filed inside a turn that went on after it (a Stop hook sent it back to work): the same.
    f.clock = Date.now() + 1000;
    f.prompt('보고해줘').end(long);
    f.meta('Stop hook feedback: 테스트를 돌려주세요').tool('Bash', { command: 'npm test' }, { text: 'ok' });
    writeTree(root, [f]);
    await cockpit.tower.index.scan();
    await cockpit.refresh([f.id]);
    await cockpit.settle();
    const last = (await cockpit.tower.index.detail(f.id)).story.turns.at(-1);
    const filed = last.phases.findLast((p) => p.src === 'report')?.text;
    assert.ok(last.final === null && filed?.endsWith('…') && filed.length < long.length, `a report filed mid-turn, cut: ${JSON.stringify(last.phases.map((p) => p.src))}`);
    const mid = await yl();
    assert.deepEqual(mid.copied, [filed], 'the part the story keeps of the filed report is copied');
    assert.ok(mid.footer.includes(part), `the hint says it is the first part\n${mid.footer}`);
    // At or under what the story keeps — ending in "…" of its own or not: the whole report, and the hint says the report.
    // Exactly as long as the story keeps and ending in its own "…" is whole too: the story says whether it cut, the
    // length and the last character do not.
    for (const report of ['정리했습니다.\n\t- 로그 3개를 지웠습니다', '가'.repeat(3999), 'a'.repeat(4000), `${'c'.repeat(3990)}…`, `${'c'.repeat(3999)}…`]) {
      const kept = await said(report);
      const at = `${report.length} characters`;
      assert.equal(kept, report, `${at}: the story keeps it whole`);
      const got = await yl();
      assert.deepEqual(got.copied, [report], `${at}: copied whole`);
      assert.ok(got.footer.includes(whole), `${at}: the hint says the report\n${got.footer}`);
    }
    // The same report filed inside a turn that went on after it: whole, and the hint says the report.
    const own = `${'d'.repeat(3999)}…`;
    f.clock = Date.now() + 1000;
    f.prompt('보고해줘').end(own);
    f.meta('Stop hook feedback: 테스트를 돌려주세요').tool('Bash', { command: 'npm test' }, { text: 'ok' });
    writeTree(root, [f]);
    await cockpit.tower.index.scan();
    await cockpit.refresh([f.id]);
    await cockpit.settle();
    const went = (await cockpit.tower.index.detail(f.id)).story.turns.at(-1);
    assert.equal(went.phases.findLast((p) => p.src === 'report')?.text, own, 'filed mid-turn, kept whole');
    const ownMid = await yl();
    assert.deepEqual(ownMid.copied, [own], 'copied whole');
    assert.ok(ownMid.footer.includes(whole) && !ownMid.footer.includes(part), `the hint says the report\n${ownMid.footer}`);
    // The words fit the hint row whole at 80 columns, in ko and en.
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      try {
        const said = t('ck.copy.done', { what: t('ck.copy.reportCut') });
        assert.ok(cells(said) <= 79, `${lang}: whole at 80 columns: ${said}`);
      } finally { setLang('ko'); }
    }
  } finally { await cockpit.stop(); }
});

test('a request that does not say what its allow does (an older hook\'s) is worded from the policy in force: read with health, applied when the window opens and when it changes', { timeout: 30_000 }, async () => {
  const { cockpit, out, c, home, list } = await hosting({ rows: 40 });
  try {
    const filed = await hookCall(cockpit.tower.port, 'POST', '/hook/approval', { sessionId: list[0].id, tool: 'Bash', command: 'git push --force origin main', segment: 'git push --force origin main', rule: 'force-push', timeoutSec: 120 });
    assert.equal(filed.status, 201);
    await cockpit.refresh();
    await cockpit.settle();
    // The human turns approveGrants on while the cockpit runs; the window opens after that.
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ gate: { approveGrants: true } }));
    const opened = out.text.length;
    cockpit.press(k('v', c.at(2000)));
    await cockpit.settle();
    const drawn = shown(out.text.slice(opened)).join('\n');
    assert.ok(drawn.includes('권한 확인도 건너뜁니다'), `the window says allow grants: ${drawn}`);
    // And off again while the window is open: the next health read says so, and the window follows.
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ gate: { approveGrants: false } }));
    const later = out.text.length;
    c.at(11_000);
    await cockpit.refresh();
    await cockpit.settle();
    const now = shown(out.text.slice(later)).join('\n');
    assert.ok(now.includes('권한 규칙은 그대로'), `the window says allow only lifts the brake: ${now}`);
    assert.ok(!now.includes('권한 확인도 건너뜁니다'));
    assert.equal(cockpit.view().approval.armed, null, 'nothing armed survives a change of what allow means');
  } finally { await cockpit.stop(); }
});

test('with nobody watching, the footer says where an approval goes as the gate policy the tower\'s health reads says it, and follows a change', { timeout: 30_000 }, async () => {
  const { cockpit, c, home } = await hosting({ cols: 160 });
  // The health as the tower reads it, but with nobody on its list of watchers (this cockpit included).
  const health = cockpit.port.health;
  cockpit.port.health = async () => ({ ...(await health()), watchers: [] });
  const rowB = () => cockpit.view().footer.find((r) => r.includes(t('ck.watch.none'))) ?? cockpit.view().footer.join('\n');
  try {
    c.at(11_000);
    await cockpit.refresh();
    await cockpit.settle();
    assert.ok(rowB().endsWith(t('ck.watch.none.ask')), rowB());
    for (const [gate, key] of [[{ whenUnwatched: 'pass' }, 'ck.watch.none.pass'], [{ enabled: false }, 'ck.watch.none.off'], [{ whenUnwatched: 'ask' }, 'ck.watch.none.ask']]) {
      fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ gate }));
      c.at(11_000);
      await cockpit.refresh();
      await cockpit.settle();
      assert.ok(rowB().endsWith(t(key)), `${JSON.stringify(gate)}: ${rowB()}`);
    }
  } finally { await cockpit.stop(); }
});

test('a tower whose tower.json cannot be written: the cockpit that hosts it says so in its own words, in row B and once in the stream, and again when it turns (state.found)', { timeout: 30_000 }, async () => {
  const home = tmpDir('centaur-home-');
  const file = path.join(home, 'tower.json');
  fs.mkdirSync(path.join(file, 'in the way'), { recursive: true });
  const { cockpit, out, c } = await hosting({ cols: 160, home });
  const rowB = () => cockpit.view().footer.join('\n');
  const times = (key) => shown(out.text).join('\n').split(t(key)).length - 1;
  const look = async () => { c.at(11_000); await cockpit.refresh(); await cockpit.settle(); };
  try {
    assert.ok(rowB().includes(t('state.notFound')), rowB());
    assert.ok(!rowB().includes(t('ck.watch.by')), rowB());
    const stream = shown(out.text).join('').replace(/\s+/g, '');
    for (const key of ['state.notFound.gate', 'state.notFound.left', 'state.notFound.look']) assert.ok(stream.includes(t(key).replace(/\s+/g, '')), `${key}: ${stream}`);
    assert.ok(stream.includes('tower.json:'), 'why');
    assert.ok(!stream.includes('hookscannotfindthistower'), 'not in the tower\'s words beside its own');
    await look();
    const before = out.text.length;
    await look();
    assert.ok(!shown(out.text.slice(before)).join('').replace(/\s+/g, '').includes(t('state.notFound.gate').replace(/\s+/g, '')), 'said once');
    // The open editor says it in the place of when the directive would arrive.
    cockpit.press(k('i', c.at(2000)));
    assert.equal(cockpit.view().editor.kind, 'directive');
    assert.match(cockpit.view().footer[0], new RegExp(`^▶1 \\S+ · ${t('state.notFound')}$`));
    cockpit.press(k('escape', c.at(300)));
    // Written again (the tower's next beat, here its record written by the test's hand): the words go by themselves.
    const health = cockpit.port.health;
    cockpit.port.health = async () => { const h = await health(); return { ...h, state: { writable: true, lastError: null, found: true, foundError: null } }; };
    await look();
    assert.ok(!rowB().includes(t('state.notFound')) && rowB().includes(t('ck.watch.by')), rowB());
    assert.equal(times('state.foundAgain'), 1);
  } finally { await cockpit.stop(); }
});

test('a cockpit that only reads says, from the tower\'s fresh glance, that hooks cannot find the tower — in row B and once in the stream —, and A, --attach and --frame say it too, not that no tower runs (state.found)', { timeout: 30_000 }, async () => {
  const { root } = sessions(1);
  const home = tmpDir('centaur-home-');
  const file = path.join(home, 'tower.json');
  // Its glance is made once, at the start: from there on the test writes it as the tower would.
  const tower = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {}, glanceMs: 600_000 });
  const c = clock();
  const glance = (found) => writeGlance(home, { ...readGlance(home, { now: c.now() })?.file, at: c.now(), tower: { watching: false, ...(found ? { gate: 'on' } : { gate: 'off', found: false }) } }, { now: c.now() });
  const out = terminal(160, 30);
  const inp = keyboard();
  const started = runCockpit({ root: [root], home, out, inp, now: c.now, tickMs: 0, lang: 'ko', env: {} });
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  inp.emit('data', '\r');
  const cockpit = await started;
  const rowB = () => cockpit.view().footer.join('\n');
  const times = (key) => shown(out.text).join('').replace(/\s+/g, '').split(t(key).replace(/\s+/g, '')).length - 1;
  const look = async () => { await cockpit.refresh(); await cockpit.settle(); };
  const pressA = () => { cockpit.press(k('A', c.at(9000))); return cockpit.view().footer.join('\n'); };
  try {
    await cockpit.settle();
    assert.ok(rowB().includes('연결 안 됨 · A 연결'), rowB());
    fs.rmSync(file);
    fs.mkdirSync(path.join(file, 'in the way'), { recursive: true });
    c.at(11_000);
    glance(false);
    // At once, before the cockpit's own next look: a tower runs, and where to look is said.
    const asked = pressA();
    assert.ok(asked.includes(t('ck.attach.lost')), asked);
    assert.ok(!asked.includes(t('ck.attach.noTower')), asked);
    assert.equal(cockpit.view().editor, null, 'there is no address to claim a ticket at');
    c.at(6000);
    glance(false);
    await look();
    assert.ok(rowB().includes(t('state.notFound')), rowB());
    for (const key of ['state.notFound.gate', 'state.notFound.left', 'state.notFound.look']) assert.equal(times(key), 1, key);
    assert.ok(!shown(out.text).some((r) => /확인하세요\s*·\s*$/.test(r)), 'no separator before a reason nobody gave');
    c.at(11_000);
    glance(false);
    await look();
    assert.equal(times('state.notFound.gate'), 1, 'said once');
    // Another cockpit opened meanwhile: --attach names what is there, and one frame says it as the stream does.
    await assert.rejects(runCockpit({ root: [root], home, out: terminal(), inp: keyboard(), attach: true, now: c.now, lang: 'ko', env: {} }), (err) => err instanceof UsageError && err.message === t('ck.attach.lost'));
    const framed = terminal(160, 30);
    await runCockpit({ root: [root], home, out: framed, inp: keyboard(), frame: true, color: false, now: c.now, lang: 'ko', env: {} });
    assert.ok(shown(framed.text).filter((r) => r.includes(t('state.notFound'))).length >= 2, shown(framed.text).join('\n'));
    // Found again.
    c.at(11_000);
    glance(true);
    await look();
    assert.ok(!rowB().includes(t('state.notFound')) && rowB().includes('연결 안 됨 · A 연결'), rowB());
    assert.equal(times('state.foundAgain'), 1);
    // Lost, and then a glance nobody keeps fresh: it is not believed, and A says what it says where no tower is known.
    c.at(11_000);
    glance(false);
    await look();
    assert.ok(rowB().includes(t('state.notFound')), rowB());
    c.at(16_000);
    assert.ok(pressA().includes(t('ck.attach.noTower')), rowB());
    await look();
    assert.ok(!rowB().includes(t('state.notFound')), rowB());
    assert.equal(times('state.foundAgain'), 1, 'nor is it said to be found');
  } finally { await cockpit.stop(); fs.rmSync(file, { recursive: true, force: true }); await tower.stop(); }
});

test('the cockpit that starts the tower tells what waits since a restart and a state directory that cannot be written, a line each and once; nothing where there is neither', { timeout: 30_000 }, async (t) => {
  const { root, list } = sessions(2);
  const home = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ northStar: { onResume: true } }));
  const lines = (text) => shown(text).filter((l) => /재시작 뒤로|상태 디렉터리에 쓸 수 없습니다/.test(l));
  const plain = await hosting({ root: [root], home, cols: 160 });
  await plain.cockpit.stop();
  assert.deepEqual(lines(plain.out.text), []);
  const before = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
  try {
    for (const text of ['첫 번째', '두 번째']) before.desk.queueDirective(list[0].id, text);
    before.desk.setNorthStar(list[1].id, '결제만 고친다');
  } finally { await before.stop(); }
  // The file of the session is held by another program: the start cannot write it, and tower.json it can.
  const file = path.join(home, 'sessions', list[0].id, 'directives.json');
  const real = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file) throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: 'EPERM' });
    return real(from, to);
  });
  const { cockpit, out, c } = await hosting({ root: [root], home, cols: 2000 });
  const look = async () => { c.at(11_000); await cockpit.refresh(); await cockpit.settle(); };
  try {
    const told = lines(out.text);
    assert.equal(told[0], '재시작 뒤로 기다립니다 · 다시 넣을 지시 2개 · 확인할 북극성 1개 · 페이지에서');
    assert.ok(told[1].startsWith(`⚠ 상태 디렉터리에 쓸 수 없습니다 · sessions/${list[0].id}/directives.json: EPERM`), told[1]);
    await look();
    assert.equal(lines(out.text).length, 2, 'once');
    // Written, and not written again: that is told again.
    t.mock.restoreAll();
    cockpit.tower.desk.own(1);
    await look();
    const health = cockpit.port.health;
    cockpit.port.health = async () => ({ ...await health(), state: { writable: false, lastError: 'approvals.jsonl: ENOSPC', found: true, foundError: null } });
    await look();
    assert.deepEqual(lines(out.text).slice(2), ['⚠ 상태 디렉터리에 쓸 수 없습니다 · approvals.jsonl: ENOSPC']);
    // Hooks lose the tower meanwhile and find it again, and that file is still not written: it was told.
    for (const found of [false, true]) {
      cockpit.port.health = async () => ({ ...await health(), state: { writable: false, lastError: 'approvals.jsonl: ENOSPC', found, foundError: found ? null : 'tower.json: ENOSPC' } });
      await look();
    }
    assert.ok(shown(out.text).includes('훅이 이 관제탑을 다시 찾습니다'), 'lost and found');
    assert.equal(lines(out.text).length, 3, 'and no line more for the file');
  } finally { await cockpit.stop(); }
});

/** Row B of the footer: who watches. */
const watchRow = (cockpit) => cockpit.view().footer.find((r) => r.includes(t('ck.watch.by')) || r.includes(t('ck.watch.none'))) ?? cockpit.view().footer.join('\n');

test('the footer says this terminal watches as soon as the tower counts it so: at the start, and at the first key after a break; other beats read no health', { timeout: 30_000 }, async () => {
  const { cockpit, c } = await hosting({ cols: 160 });
  let reads = 0;
  const health = cockpit.port.health;
  cockpit.port.health = () => { reads += 1; return health(); };
  cockpit.tower.desk.clock = c.now;      // the tower's time is the test's too: who watches runs out by it
  try {
    assert.ok(watchRow(cockpit).endsWith(`${t('ck.watch.by')} ${t('ck.watch.you')}`), `at the start: ${watchRow(cockpit)}`);
    // Four minutes at the keyboard, a key every five seconds: a beat every ten, and never a health read for one of them.
    for (let i = 0; i < 48; i += 1) { cockpit.press(k('j', c.at(5000))); await cockpit.settle(); }
    assert.equal(reads, 0, 'a beat of a terminal that is counted already reads no health');
    // A break of five minutes: the tower counts nobody, and the footer says so.
    c.at(5 * 60_000);
    await cockpit.refresh();
    await cockpit.settle();
    assert.ok(watchRow(cockpit).includes(t('ck.watch.none')), `after the break: ${watchRow(cockpit)}`);
    // The first key after it, a second after that read of the health.
    reads = 0;
    cockpit.press(k('j', c.at(1000)));
    await cockpit.settle();
    assert.ok(watchRow(cockpit).endsWith(`${t('ck.watch.by')} ${t('ck.watch.you')}`), `at the first key: ${watchRow(cockpit)}`);
    assert.equal(reads, 1);
  } finally { await cockpit.stop(); }
});

test('an attached cockpit says it watches as soon as its tower counts it, also when it attaches to a tower again', { timeout: 30_000 }, async () => {
  const { root } = sessions(1);
  const home = tmpDir('centaur-home-');
  const tower = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
  const you = () => `${t('ck.watch.by')} ${t('ck.watch.you')}`;
  try {
    const { cockpit, c } = await attached(tower, { root, home, cols: 160 });
    try {
      assert.ok(watchRow(cockpit).endsWith(you()), `attached: ${watchRow(cockpit)}`);
      tower.auth.revoke(tower.auth.clients().find((x) => x.label === '노트북').id, { kind: 'page', id: 'page', label: 'page' });
      await cockpit.refresh();
      await cockpit.settle();
      // The health is read again without an act, so its next turn is ten seconds away when the cockpit attaches again.
      c.at(11_000);
      await cockpit.refresh();
      await cockpit.settle();
      tower.desk.presence.clear();       // nobody counts any more: the beats of the revoked terminal ran out
      const { ticket } = tower.auth.mintTicket('terminal', { label: '노트북 2', by: 'test' });
      cockpit.press(k('A', c.at(2000)));
      for (const ch of ticket) cockpit.press(k(ch, c.at(30), { name: ch.toLowerCase() }));
      cockpit.press(k('return', c.at(100)));
      await cockpit.settle();
      assert.ok(watchRow(cockpit).endsWith(you()), `attached again: ${watchRow(cockpit)}`);
    } finally { await cockpit.stop(); }
  } finally { await tower.stop(); }
});

/** Changes gate.approveGrants in the policy file. */
const writeGrants = (home, on) => fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ gate: { approveGrants: on } }));
/** Changes gate.approveGrants in the policy file and lets the cockpit's next health read see it (one is due 10 s after the last). */
async function setGrants(cockpit, c, home, on) {
  writeGrants(home, on);
  c.at(11_000);
  await cockpit.refresh();
  await cockpit.settle();
}
/** A screen that keeps the last frame the cockpit drew over the stream (the approval window and row C), as plain rows. */
function recording() {
  const frames = [];
  const screen = (o) => {
    const s = createScreen(o);
    const draw = s.overlay.draw;
    s.overlay.draw = (rows, o2) => { frames.push((rows ?? []).map((r) => (Array.isArray(r) ? r.map((p) => (Array.isArray(p) ? p[1] : p)).join('') : String(r)))); draw(rows, o2); };
    return s;
  };
  return { screen, last: () => frames.at(-1) ?? [], has: (text) => (frames.at(-1) ?? []).some((r) => r.includes(text)) };
}
/** A request filed for session `sid` as the gate's rm-rf rule holds it, by a hook that does not say what its allow does (older). */
const rmrf = (cockpit, sid, command) => hookCall(cockpit.tower.port, 'POST', '/hook/approval', { sessionId: sid, tool: 'Bash', command, segment: command, rule: 'rm-rf', timeoutSec: 120 });
/** n, the reason typed, the review: deny comes back armed when nothing changed meanwhile. */
function writeReason(cockpit, c, text) {
  cockpit.press(k('n', c.at(2000)));
  assert.equal(cockpit.view().editor?.kind, 'reason');
  for (const ch of text) cockpit.press(k(ch, c.at(90), { name: ch }));
  cockpit.press(k('s', c.at(500), { ctrl: true, text: '' }));
}
/** d after a pause, then the code once it shows. */
async function denyNow(cockpit, c) {
  cockpit.press(k('d', c.at(2000)));
  assert.equal(cockpit.view().approval.armed, 'deny');
  c.at(2600);
  cockpit.redraw();
  typeCode(cockpit, c, cockpit.view().approval.code);
  await cockpit.settle();
}
const CARD_CHANGED = '보던 요청이 바뀌어';
const POLICY_REASON = '승인 정책이 바뀌어 거부를 걸지 않았습니다';
const POLICY_CHANGED = '승인 정책이 바뀌어 허용이 하는 일이 달라졌습니다';
const GRANTS_ON = '권한 확인도 건너뜁니다';
const GRANTS_OFF = '권한 규칙은 그대로';

/** Waits for `ok()` to hold: what a hook files arrives on its own time. */
async function until(ok, ms = 5000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) return false;
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
  return true;
}

test('the approval window of a running cockpit says a headless session\'s gate request is denied when nobody allows it here, and an interactive session\'s is not — whether a session is headless comes from its row, which the cockpit hands the window (F8, C-N3, V-C3a)', { timeout: 30_000 }, async () => {
  setLang('ko');
  for (const headless of [true, false]) {
    const root = tmpDir('centaur-claude-');
    const f = fake({ start: Date.now() - 20 * 60_000, cwd: '/work/proj-h' }).prompt('작업을 시작해줘').say('시작합니다.');
    f.tool('Read', { file_path: '/work/proj-h/a.js' }, { text: 'x' });
    if (headless) {
      // Started by `claude -p`: its first prompt has no origin and came from the SDK (GROUND-TRUTH §2, normalize.js `headless`).
      const first = f.records.find((r) => r.type === 'user');
      delete first.origin;
      Object.assign(first, { promptSource: 'sdk', turnOrigin: 'sdk' });
    }
    writeTree(root, [f]);
    const rec = recording();
    const c = clock();
    const cockpit = await runCockpit({ root: [root], home: tmpDir('centaur-home-'), port: 0, out: terminal(140, 40), inp: keyboard(), now: c.now, tickMs: 0, lang: 'ko', env: {}, screen: rec.screen });
    try {
      await cockpit.settle();
      assert.equal((await rmrf(cockpit, f.id, 'rm -rf build')).status, 201);
      await cockpit.refresh();
      await cockpit.settle();
      cockpit.press(k('v', c.at(2000)));
      await cockpit.settle();
      cockpit.redraw();
      assert.ok(rec.has('rm -rf build'), `the window shows the request: ${rec.last().join('\n')}`);
      assert.equal(rec.has(t('ans.perm.headless')), headless, `${headless ? 'headless' : 'interactive'}: ${rec.last().join('\n')}`);
    } finally { await cockpit.stop(); }
  }
});

test('the window words allow from the request as the hook filed it: a policy change while it waits moves neither the words nor what is armed, and the hook does what the window said', { timeout: 30_000 }, async () => {
  for (const [before, after] of [[true, false], [false, true]]) {
    const rec = recording();
    const home = tmpDir('centaur-home-');
    writeGrants(home, before);
    const { cockpit, c, list } = await hosting({ rows: 40, screen: rec.screen, home });
    // What each health read said of the policy (the stream's own line for a change is held while the window is open).
    const read = [];
    const health = cockpit.port.health;
    cockpit.port.health = async () => { const h = await health(); read.push(h?.gate?.approveGrants); return h; };
    try {
      // The real gate, as Claude Code runs it at PreToolUse: it files the request under the policy it read.
      const hook = handleHook({ session_id: list[0].id, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push --force origin main' }, cwd: '/work/proj-0' }, { state: new State(home) });
      assert.ok(await until(() => cockpit.tower.desk.pendingApprovals().length === 1), 'the hook filed its request');
      await cockpit.refresh();
      await cockpit.settle();
      cockpit.press(k('v', c.at(2000)));
      await cockpit.settle();
      cockpit.redraw();
      const [says, not] = before ? [GRANTS_ON, GRANTS_OFF] : [GRANTS_OFF, GRANTS_ON];
      assert.ok(rec.has(says) && !rec.has(not), `filed under approveGrants ${before}: ${rec.last().join('\n')}`);
      // Allow armed; the policy changes, and the cockpit's next health read sees it while allow is armed.
      cockpit.press(k('a', c.at(9_500)));
      assert.equal(cockpit.view().approval.armed, 'allow');
      writeGrants(home, after);
      const reads = read.length;
      c.at(1000);
      await cockpit.refresh();
      await cockpit.settle();
      cockpit.redraw();
      assert.deepEqual(read.slice(reads), [after], 'a health read saw the change while allow was armed');
      assert.ok(rec.has(says) && !rec.has(not), `the request still says what its allow does: ${rec.last().join('\n')}`);
      assert.equal(cockpit.view().approval.armed, 'allow', 'what its allow does did not change: nothing is let go');
      assert.ok(!rec.has(POLICY_CHANGED) && !cockpit.view().footer.some((r) => r.includes(POLICY_CHANGED)), cockpit.view().footer.join('\n'));
      c.at(2600);
      cockpit.redraw();
      typeCode(cockpit, c, cockpit.view().approval.code);
      await cockpit.settle();
      const answer = await hook;
      assert.equal(answer?.hookSpecificOutput?.permissionDecision ?? null, before ? 'allow' : null, `the window said ${says}; the hook answered ${JSON.stringify(answer)}`);
    } finally { await cockpit.stop(); }
  }
});

test('a window that also holds an older hook\'s request: a policy change lets go of what is armed only on a card worded from the policy; allow armed on a request that says what it does stays armed', { timeout: 30_000 }, async () => {
  const rec = recording();
  const { cockpit, c, home, list } = await hosting({ n: 2, rows: 40, screen: rec.screen });
  const hinted = () => rec.has(POLICY_CHANGED) || cockpit.view().footer.some((r) => r.includes(POLICY_CHANGED));
  const PUSH = 'git push --force origin main';
  try {
    // This version's hook files under approveGrants false and says so; an older hook's request does not say.
    const said = await hookCall(cockpit.tower.port, 'POST', '/hook/approval', { sessionId: list[0].id, tool: 'Bash', command: PUSH, segment: PUSH, rule: 'force-push', timeoutSec: 120, grants: false });
    const older = await rmrf(cockpit, list[1].id, 'rm -rf build');
    assert.deepEqual([said.status, older.status], [201, 201]);
    await cockpit.refresh();
    await cockpit.settle();
    cockpit.press(k('v', c.at(2000)));
    await cockpit.settle();
    cockpit.redraw();
    assert.ok(rec.has(PUSH) && rec.has(GRANTS_OFF), rec.last().join('\n'));
    // Allow armed on the request that says what its allow does; the policy changes, and the next health read sees it.
    cockpit.press(k('a', c.at(9_500)));
    assert.equal(cockpit.view().approval.armed, 'allow');
    writeGrants(home, true);
    c.at(1000);
    await cockpit.refresh();
    await cockpit.settle();
    cockpit.redraw();
    assert.equal(cockpit.view().approval.armed, 'allow', 'what its allow does did not change: nothing is let go');
    assert.ok(rec.has(PUSH) && rec.has(GRANTS_OFF) && !rec.has(GRANTS_ON), `the card says what it said: ${rec.last().join('\n')}`);
    assert.ok(!hinted(), `nothing the human held changed: ${cockpit.view().footer.join('\n')}`);
    // Another key lets go of it. Closed, the policy changes back, and v opens the window on the same card: the read its
    // opening makes gives the older request, a card away, the words of the policy now, before any list is read again.
    cockpit.press(k('x', c.at(300)));
    assert.equal(cockpit.view().approval.armed, null);
    cockpit.press(k('escape', c.at(6000), { text: '' }));
    assert.equal(cockpit.view().overlay, null);
    writeGrants(home, false);
    cockpit.press(k('v', c.at(2000)));
    await cockpit.settle();
    cockpit.redraw();
    assert.ok(rec.has(PUSH) && rec.has(GRANTS_OFF), rec.last().join('\n'));
    cockpit.press(k(']', c.at(2000)));
    cockpit.redraw();
    assert.ok(rec.has('rm -rf build') && rec.has(GRANTS_OFF) && !rec.has(GRANTS_ON), `the older request says what allow does now: ${rec.last().join('\n')}`);
    // On that card the policy is what allow means: allow armed there is let go when it changes, and row C says why.
    cockpit.press(k('a', c.at(9_500)));
    assert.equal(cockpit.view().approval.armed, 'allow');
    writeGrants(home, true);
    c.at(1000);
    await cockpit.refresh();
    await cockpit.settle();
    cockpit.redraw();
    assert.equal(cockpit.view().approval.armed, null, 'armed under the old meaning: let go');
    assert.ok(rec.has('rm -rf build') && rec.has(GRANTS_ON), rec.last().join('\n'));
    assert.ok(hinted(), `what was armed was let go: ${rec.last().join('\n')}`);
    // Back on the first request: allow, the code, and the door records it.
    cockpit.press(k('[', c.at(2000)));
    cockpit.redraw();
    cockpit.press(k('a', c.at(2000)));
    assert.equal(cockpit.view().approval.armed, 'allow');
    c.at(2600);
    cockpit.redraw();
    typeCode(cockpit, c, cockpit.view().approval.code);
    await cockpit.settle();
    const decided = cockpit.tower.desk.recentApprovals(5).find((a) => a.id === said.body.id);
    assert.deepEqual([decided?.decision, decided?.grants], ['allow', false]);
  } finally { await cockpit.stop(); }
});

test('a reason editor opened on an older hook\'s card and left with Escape writes nothing: allow armed afterwards on a request that says what it does stays armed through a policy change', { timeout: 30_000 }, async () => {
  const rec = recording();
  const { cockpit, c, home, list } = await hosting({ n: 2, rows: 40, screen: rec.screen });
  const hinted = () => rec.has(POLICY_CHANGED) || cockpit.view().footer.some((r) => r.includes(POLICY_CHANGED));
  const PUSH = 'git push --force origin main';
  try {
    const said = await hookCall(cockpit.tower.port, 'POST', '/hook/approval', { sessionId: list[0].id, tool: 'Bash', command: PUSH, segment: PUSH, rule: 'force-push', timeoutSec: 120, grants: false });
    const older = await rmrf(cockpit, list[1].id, 'rm -rf build');
    assert.deepEqual([said.status, older.status], [201, 201]);
    await cockpit.refresh();
    await cockpit.settle();
    cockpit.press(k('v', c.at(2000)));
    await cockpit.settle();
    cockpit.redraw();
    assert.ok(rec.has(PUSH) && rec.has(GRANTS_OFF), rec.last().join('\n'));
    // On the older request, n opens the reason editor; Escape closes it without a review: no reason is being written.
    cockpit.press(k(']', c.at(2000)));
    cockpit.redraw();
    assert.ok(rec.has('rm -rf build'), rec.last().join('\n'));
    cockpit.press(k('n', c.at(2000)));
    assert.equal(cockpit.view().editor?.kind, 'reason');
    cockpit.press(k('escape', c.at(500), { text: '' }));
    assert.deepEqual([cockpit.view().editor, cockpit.view().overlay], [null, 'approval'], 'Escape closed the editor, not the window');
    // Back on the request that says what its allow does: allow armed there; the policy changes, and the next health read sees it.
    cockpit.press(k('[', c.at(2000)));
    cockpit.redraw();
    assert.ok(rec.has(PUSH), rec.last().join('\n'));
    cockpit.press(k('a', c.at(9_500)));
    assert.equal(cockpit.view().approval.armed, 'allow');
    writeGrants(home, true);
    c.at(1000);
    await cockpit.refresh();
    await cockpit.settle();
    cockpit.redraw();
    assert.equal(cockpit.view().approval.armed, 'allow', 'what its allow does did not change: nothing is let go');
    assert.ok(rec.has(PUSH) && rec.has(GRANTS_OFF) && !rec.has(GRANTS_ON), `the card says what it said: ${rec.last().join('\n')}`);
    assert.ok(!hinted(), `nothing the human held changed, and row C does not say it did: ${cockpit.view().footer.join('\n')}`);
    // The code: the door records the allow as the hook filed it.
    c.at(2600);
    cockpit.redraw();
    typeCode(cockpit, c, cockpit.view().approval.code);
    await cockpit.settle();
    const decided = cockpit.tower.desk.recentApprovals(5).find((a) => a.id === said.body.id);
    assert.deepEqual([decided?.decision, decided?.grants], ['allow', false]);
  } finally { await cockpit.stop(); }
});

test('the reviewed reason comes back to the window with deny armed: the editor opening and closing does not move the window', { timeout: 30_000 }, async () => {
  const rec = recording();
  const { cockpit, c, list } = await hosting({ rows: 40, screen: rec.screen });
  try {
    const filed = await rmrf(cockpit, list[0].id, 'rm -rf build');
    await cockpit.refresh();
    await cockpit.settle();
    cockpit.press(k('v', c.at(2000)));
    await cockpit.settle();
    writeReason(cockpit, c, '빌드 지우지 마');
    assert.equal(cockpit.view().editor, null);
    assert.equal(cockpit.view().approval.armed, 'deny', 'the review arms deny at once (arming.armDeny)');
    c.at(2600);
    cockpit.redraw();
    assert.equal(cockpit.view().approval.armed, 'deny', 'still armed once its code shows');
    assert.ok(rec.has('거부 사유: 빌드 지우지 마'), rec.last().join('\n'));
    typeCode(cockpit, c, cockpit.view().approval.code);
    await cockpit.settle();
    const decided = cockpit.tower.desk.recentApprovals(5).find((a) => a.id === filed.body.id);
    assert.deepEqual([decided?.decision, decided?.note], ['deny', '빌드 지우지 마']);
  } finally { await cockpit.stop(); }
});

test('the policy changes while a reason to deny is being typed: the reason is kept, nothing arms, and the hint says the policy changed', { timeout: 30_000 }, async () => {
  const rec = recording();
  const { cockpit, c, home, list } = await hosting({ rows: 40, screen: rec.screen });
  try {
    const filed = await rmrf(cockpit, list[0].id, 'rm -rf build');
    await cockpit.refresh();
    await cockpit.settle();
    cockpit.press(k('v', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('n', c.at(2000)));
    for (const ch of '빌드 지우지 마') cockpit.press(k(ch, c.at(90), { name: ch }));
    await setGrants(cockpit, c, home, true);
    const rebuilt = c.now();
    assert.equal(cockpit.view().editor?.kind, 'reason', 'the editor stays open across the change');
    assert.ok(rec.has(GRANTS_ON), `behind the editor, the window says what allow does now: ${rec.last().join('\n')}`);
    assert.ok(cockpit.view().footer.some((r) => r.includes(POLICY_CHANGED)), `a reason was being written: the change says so above it: ${cockpit.view().footer.join('\n')}`);
    // The review comes once the rebuilt window has settled: settling is not why nothing arms.
    cockpit.press(k('s', c.at(SETTLE_MS + 700), { ctrl: true, text: '' }));
    assert.ok(c.now() - rebuilt > SETTLE_MS);
    assert.equal(cockpit.view().approval.armed, null, 'nothing armed under the old meaning: the human arms again');
    assert.ok(rec.has('거부 사유: 빌드 지우지 마'), `the window keeps the reason: ${rec.last().join('\n')}`);
    assert.ok(!rec.has(CARD_CHANGED), 'the request did not change, and nothing says it did');
    assert.ok(rec.has(POLICY_REASON), `the hint says the approval policy changed: ${rec.last().join('\n')}`);
    // d, after a pause, arms deny again; the code sends it with the reason that was kept.
    await denyNow(cockpit, c);
    const decided = cockpit.tower.desk.recentApprovals(5).find((a) => a.id === filed.body.id);
    assert.deepEqual([decided?.decision, decided?.note], ['deny', '빌드 지우지 마']);
  } finally { await cockpit.stop(); }
});

test('the policy changes after reasons were written: each card keeps its reason, and the window stays on the card under review', { timeout: 30_000 }, async () => {
  const rec = recording();
  const { cockpit, c, home, list } = await hosting({ n: 2, rows: 40, screen: rec.screen });
  try {
    const first = await rmrf(cockpit, list[0].id, 'rm -rf build');
    const second = await rmrf(cockpit, list[1].id, 'rm -rf dist');
    await cockpit.refresh();
    await cockpit.settle();
    cockpit.press(k('v', c.at(2000)));
    await cockpit.settle();
    // A reason for the second card, then for the first; back on the second, deny armed there.
    cockpit.press(k(']', c.at(2000)));
    writeReason(cockpit, c, '둘째도 안 됨');
    assert.equal(cockpit.view().approval.armed, 'deny');
    cockpit.press(k('x', c.at(300)));               // another key before the code: disarmed, the reason stays with its card
    assert.deepEqual([cockpit.view().overlay, cockpit.view().approval.armed], ['approval', null]);
    cockpit.press(k('[', c.at(2000)));
    writeReason(cockpit, c, '첫째는 안 됨');
    cockpit.press(k('x', c.at(300)));
    cockpit.press(k(']', c.at(2000)));
    cockpit.press(k('d', c.at(2000)));
    assert.equal(cockpit.view().approval.armed, 'deny');
    assert.ok(rec.has('rm -rf dist'));
    // The change is read while that deny is live: its code has time left (the last health read was more than 10 s ago).
    writeGrants(home, true);
    c.at(1000);
    assert.ok(1000 < CODE_QUIET_MS + CODE_MAX_MS);
    assert.equal(cockpit.view().approval.armed, 'deny', 'still armed when the change is read');
    await cockpit.refresh();
    await cockpit.settle();
    assert.equal(cockpit.view().approval.armed, null, 'the change lets go of what was armed');
    assert.ok(rec.has(GRANTS_ON), rec.last().join('\n'));
    assert.ok(rec.has('승인 정책이 바뀌어 허용이 하는 일이 달라졌습니다'), `and says why: ${rec.last().join('\n')}`);
    assert.ok(rec.has('rm -rf dist') && rec.has('거부 사유: 둘째도 안 됨'), `the card under review is still on screen, with its reason: ${rec.last().join('\n')}`);
    assert.ok(!rec.has(CARD_CHANGED));
    // d, the code: the second request is denied with its reason; the first card kept its own.
    await denyNow(cockpit, c);
    await cockpit.refresh();
    await cockpit.settle();
    cockpit.redraw();
    assert.ok(rec.has('rm -rf build') && rec.has('거부 사유: 첫째는 안 됨'), `the first card kept its reason: ${rec.last().join('\n')}`);
    await denyNow(cockpit, c);
    const notes = Object.fromEntries(cockpit.tower.desk.recentApprovals(5).map((a) => [a.id, [a.decision, a.note]]));
    assert.deepEqual(notes[second.body.id], ['deny', '둘째도 안 됨']);
    assert.deepEqual(notes[first.body.id], ['deny', '첫째는 안 됨']);
  } finally { await cockpit.stop(); }
});

test('row C says the policy changed only when it could touch what the human had going on a window open before that read: not when v opens it after a change', { timeout: 30_000 }, async () => {
  const rec = recording();
  const { cockpit, c, home, list } = await hosting({ rows: 40, screen: rec.screen });
  const hinted = () => rec.has(POLICY_CHANGED) || cockpit.view().footer.some((r) => r.includes(POLICY_CHANGED));
  try {
    await rmrf(cockpit, list[0].id, 'rm -rf build');
    await cockpit.refresh();
    await cockpit.settle();
    // The window is closed when the policy changes; v opens it, and its own read finds the change. Nothing could have been
    // armed: the window's words say what allow does now, and row C says nothing.
    writeGrants(home, true);
    cockpit.press(k('v', c.at(2000)));
    await cockpit.settle();
    cockpit.redraw();
    assert.deepEqual([cockpit.view().overlay, cockpit.view().approval.armed], ['approval', null]);
    assert.ok(rec.has(GRANTS_ON), `the window says what allow does now: ${rec.last().join('\n')}`);
    assert.ok(!hinted(), `opened after the change, no hint: ${cockpit.view().footer.join('\n')}`);
    // Open, nothing armed and nothing written: the window's words change, row C still says nothing.
    await setGrants(cockpit, c, home, false);
    assert.ok(rec.has(GRANTS_OFF), rec.last().join('\n'));
    assert.ok(!hinted(), `nothing was held, no hint: ${cockpit.view().footer.join('\n')}`);
    // Deny armed (no reason anywhere), and the change read while it is live: let go, and row C says so.
    cockpit.press(k('d', c.at(9_500)));
    assert.equal(cockpit.view().approval.armed, 'deny');
    writeGrants(home, true);
    c.at(1000);
    assert.equal(cockpit.view().approval.armed, 'deny', 'still armed when the change is read');
    await cockpit.refresh();
    await cockpit.settle();
    assert.ok(rec.has(GRANTS_ON), `the change was read: ${rec.last().join('\n')}`);
    assert.equal(cockpit.view().approval.armed, null);
    assert.ok(hinted(), `what was armed was let go: ${rec.last().join('\n')}`);
    // A reason kept for the card, nothing armed: the change says so too.
    writeReason(cockpit, c, '빌드 지우지 마');
    cockpit.press(k('x', c.at(300)));
    assert.equal(cockpit.view().approval.armed, null);
    await setGrants(cockpit, c, home, false);
    assert.ok(rec.has(GRANTS_OFF) && rec.has('거부 사유: 빌드 지우지 마'), rec.last().join('\n'));
    assert.ok(hinted(), `a reason was kept on the window: ${rec.last().join('\n')}`);
    // Closed with that reason kept; the policy changes; v opens it again: the reason is there, the words are the policy's
    // now, and the read the opening made says nothing on row C.
    cockpit.press(k('escape', c.at(6000), { text: '' }));
    assert.equal(cockpit.view().overlay, null);
    writeGrants(home, true);
    cockpit.press(k('v', c.at(2000)));
    await cockpit.settle();
    cockpit.redraw();
    assert.ok(rec.has(GRANTS_ON) && rec.has('거부 사유: 빌드 지우지 마'), rec.last().join('\n'));
    assert.ok(!hinted(), `opened after the change, no hint: ${cockpit.view().footer.join('\n')}`);
  } finally { await cockpit.stop(); }
});

test('an attached cockpit whose tower restarts: can says restarted, the stream goes on from the local reader, drafts stay, and A attaches to the new tower', { timeout: 30_000 }, async () => {
  const { root, list } = sessions(1);
  const f = list[0];
  const home = tmpDir('centaur-home-');
  const t1 = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
  let t2 = null;
  const { cockpit, out, c } = await attached(t1, { root, home });
  try {
    assert.deepEqual(cockpit.view().can, { act: true, why: null });
    cockpit.press(k('i', c.at(2000)));
    for (const ch of '반올림은 버림으로') cockpit.press(k(ch, c.at(100), { name: ch }));
    cockpit.press(k('escape', c.at(100)));
    await t1.stop();
    t2 = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
    await cockpit.refresh();
    await cockpit.settle();
    assert.deepEqual(cockpit.view().can, { act: false, why: 'restarted' });
    assert.ok(shown(out.text).some((r) => r.includes('관제탑이 다시 시작')), shown(out.text).slice(-5).join('\n'));
    assert.ok(cockpit.view().footer.some((r) => r.includes('관제탑이 다시 시작됨 · A 다시 연결')), cockpit.view().footer.join('\n'));
    // The session moves on; the cockpit still tells it.
    f.clock = Date.now();
    f.prompt('새 작업: 결제 모듈을 고쳐줘').say('결제 모듈을 고칩니다.');
    writeTree(root, [f]);
    const before = out.text.length;
    for (let i = 0; i < 2; i += 1) { await cockpit.tick(); await cockpit.settle(); }
    assert.ok(shown(out.text.slice(before)).some((r) => r.includes('결제 모듈을 고쳐줘')), shown(out.text.slice(before)).join('\n'));
    // A: a ticket for the tower that runs now.
    const { ticket } = t2.auth.mintTicket('terminal', { label: '노트북 2', by: 'test' });
    cockpit.press(k('A', c.at(2000)));
    assert.equal(cockpit.view().editor?.kind, 'ticket');
    for (const ch of ticket) cockpit.press(k(ch, c.at(30), { name: ch.toLowerCase() }));
    cockpit.press(k('return', c.at(100)));
    await cockpit.settle();
    assert.deepEqual(cockpit.view().can, { act: true, why: null });
    assert.equal((await cockpit.port.act.directive(f.id, { text: '새 관제탑으로' })).by, '노트북 2');
    assert.equal(t2.desk.listDirectives(f.id).length, 1, 'the act went to the tower that runs now');
    cockpit.press(k('i', c.at(2000)));
    assert.equal(cockpit.view().editor.text, '반올림은 버림으로', 'the draft was kept');
  } finally {
    await cockpit.stop();
    await t2?.stop();
  }
});

test('a decision the cockpit cannot deliver says why in the cockpit\'s own words: its credential revoked, its tower gone', { timeout: 30_000 }, async () => {
  const WHY = { revoked: '연결 끊김 · 초안은 남음 · A 다시 연결', unreachable: '관제탑에 닿지 않음' };
  for (const lose of ['revoked', 'unreachable']) {
    const { root, list } = sessions(1);
    const home = tmpDir('centaur-home-');
    const tower = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
    const rec = recording();
    const { cockpit, c } = await attached(tower, { root, home, rows: 40, screen: rec.screen });
    try {
      const command = 'git push --force origin main';
      assert.equal((await hookCall(tower.port, 'POST', '/hook/approval', { sessionId: list[0].id, tool: 'Bash', command, segment: command, rule: 'force-push', timeoutSec: 120 })).status, 201);
      await cockpit.refresh();
      await cockpit.settle();
      cockpit.press(k('v', c.at(2000)));
      await cockpit.settle();
      cockpit.press(k('a', c.at(2000)));
      c.at(2600);
      cockpit.redraw();
      const code = cockpit.view().approval.code;
      assert.match(code, /^[2-9]{3}$/);
      // The tower stops taking this cockpit between the arming and the code.
      if (lose === 'revoked') tower.auth.revoke(tower.auth.clients().find((x) => x.label === '노트북').id, { kind: 'page', id: 'page', label: 'page' });
      else await tower.stop();
      typeCode(cockpit, c, code);
      await cockpit.settle();
      cockpit.redraw();
      assert.equal(cockpit.view().can.why, lose);
      const says = (what) => {
        const line = rec.last().find((r) => r.includes('결정을 전하지 못했습니다')) ?? '';
        assert.ok(line.includes(WHY[lose]), `${what}: the window says why as the cockpit does: ${rec.last().join('\n')}`);
        assert.doesNotMatch(line, /[A-Za-z]{4,}/, `${what}: no English sentence of the port's or the tower's: ${line}`);
      };
      says(`${lose}, as it happened`);
      // Again, now that the port knows: it refuses the act itself, and the window still says why in the same words.
      cockpit.press(k('a', c.at(2000)));
      c.at(2600);
      cockpit.redraw();
      typeCode(cockpit, c, cockpit.view().approval.code);
      await cockpit.settle();
      cockpit.redraw();
      says(`${lose}, refused by the port`);
    } finally { await cockpit.stop(); await tower.stop(); }
  }
});

test('an attached cockpit whose tower goes away: can says unreachable and the stream goes on from the local reader', { timeout: 30_000 }, async () => {
  const { root, list } = sessions(1);
  const f = list[0];
  const home = tmpDir('centaur-home-');
  const t1 = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
  const { cockpit, out } = await attached(t1, { root, home });
  // Once (c73a779, a Windows runner three times slower than usual) this test ran past its 30 s instead of its usual
  // tenth of a second; nothing said where it waited. If it ever stalls again, the log names the step.
  let step = 'stop the tower';
  const watchdog = setTimeout(() => { console.error(`[cockpit test] still waiting at: ${step}`); }, 15_000);
  watchdog.unref();
  try {
    await t1.stop();
    step = 'refresh after the tower stopped';
    await cockpit.refresh();
    await cockpit.settle();
    assert.deepEqual(cockpit.view().can, { act: false, why: 'unreachable' });
    assert.ok(shown(out.text).some((r) => r.includes('관제탑에 닿지 않습니다')));
    f.clock = Date.now();
    f.prompt('새 작업: 결제 모듈을 고쳐줘').say('결제 모듈을 고칩니다.');
    writeTree(root, [f]);
    const before = out.text.length;
    for (let i = 0; i < 2; i += 1) { step = `tick ${i + 1} from the local reader`; await cockpit.tick(); await cockpit.settle(); }
    assert.ok(shown(out.text.slice(before)).some((r) => r.includes('결제 모듈을 고쳐줘')), shown(out.text.slice(before)).join('\n'));
    step = 'stop the cockpit';
  } finally { await cockpit.stop(); clearTimeout(watchdog); }
});

test('opened read-only beside a running tower, the cockpit says it is not attached and that A attaches; a frame says read-only', { timeout: 30_000 }, async () => {
  const { root } = sessions(1);
  const home = tmpDir('centaur-home-');
  const tower = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
  try {
    const out = terminal();
    const inp = keyboard();
    const started = runCockpit({ root: [root], home, out, inp, tickMs: 0, lang: 'ko', env: {} });
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    inp.emit('data', '\r');
    const cockpit = await started;
    try {
      await cockpit.settle();
      assert.deepEqual(cockpit.view().can, { act: false, why: 'unattached' });
      assert.ok(cockpit.view().footer.some((r) => r.includes('연결 안 됨 · A 연결')), cockpit.view().footer.join('\n'));
    } finally { await cockpit.stop(); }
  } finally { await tower.stop(); }
  const pipe = new EventEmitter();
  Object.assign(pipe, { isTTY: false, text: '', write(s, cb) { pipe.text += s; if (cb) setImmediate(cb); return true; } });
  const framed = await runCockpit({ root: [root], home, out: pipe, inp: pipe, frame: true, lang: 'ko', env: {} });
  assert.equal(framed.port.can.why, 'read_only');
});

test('o hands the browser launcher a page ticket that lives as long as a launcher ticket', { timeout: 30_000 }, async () => {
  let opened = null;
  const { cockpit, c } = await hosting({ open: (url) => { opened = url; return true; } });
  try {
    cockpit.press(k('o', c.at(2000)));
    assert.equal(cockpit.view().confirm.id, 'page');
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.match(opened ?? '', /#ticket=/);
    const [w] = cockpit.tower.auth.waitingTickets();
    assert.equal(w.kind, 'page');
    assert.equal(w.expiresAt - w.at, LAUNCHER_TICKET_MS);
  } finally { await cockpit.stop(); }
});

test('attached with a terminal ticket, o and T are refused before the confirm: a terminal cannot mint links or tickets', { timeout: 30_000 }, async () => {
  const { root } = sessions(1);
  const home = tmpDir('centaur-home-');
  const tower = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
  try {
    const { cockpit, c } = await attached(tower, { root, home });
    try {
      for (const key of ['o', 'T']) {
        cockpit.press(k(key, c.at(2000)));
        assert.equal(cockpit.view().confirm, null, `${key}: no confirm line`);
        assert.ok(cockpit.view().footer.some((r) => r.includes('링크와 티켓')), `${key}: ${cockpit.view().footer.join(' | ')}`);
      }
    } finally { await cockpit.stop(); }
    // A page ticket buys the page's power: o asks for its confirm.
    const page = await attached(tower, { root, home, kind: 'page' });
    try {
      page.cockpit.press(k('o', page.c.at(2000)));
      assert.equal(page.cockpit.view().confirm?.id, 'page');
    } finally { await page.cockpit.stop(); }
  } finally { await tower.stop(); }
});

test('--frame on a terminal leaves its last column alone, as every other line does', { timeout: 30_000 }, async () => {
  const root = tmpDir('centaur-claude-');
  const f = fake({ start: Date.now() - 5 * 60_000, cwd: '/work/wide' }).prompt(`넓은 줄 ${'가나다라마바사아자차카타파하'.repeat(10)}`).say(`보고 ${'abcdefghij'.repeat(30)}`);
  f.end(`끝 ${'긴 보고 문장입니다 '.repeat(30)}`);
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  for (const cols of [60, 80]) {
    const out = terminal(cols, 30);
    await runCockpit({ root: [root], home, out, inp: keyboard(), frame: true, color: false, lang: 'ko', env: {}, session: f.id });
    const lines = out.text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\u001b\][^\u0007]*\u0007/g, '').split(/\r?\n/).filter(Boolean);
    assert.ok(lines.length > 3, out.text);
    for (const l of lines) assert.ok(cells(l) <= cols - 1, `${cols}: ${cells(l)} ${l}`);
  }
});

test('a stop at the ticket prompt (SIGTERM) gives the terminal back: raw mode off, paste and focus reports off', { timeout: 30_000 }, async () => {
  const { root } = sessions(1);
  const home = tmpDir('centaur-home-');
  const tower = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
  try {
    const out = terminal();
    const inp = keyboard();
    let stop = null;
    const started = runCockpit({ root: [root], home, out, inp, tickMs: 0, lang: 'ko', env: {}, onStop: (fn) => { stop = fn; } });
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    assert.ok(out.text.includes(`${ESC}[?2004h`), 'the prompt is up');
    assert.equal(typeof stop, 'function', 'the stop is registered before the prompt');
    await stop();
    const cockpit = await started;
    assert.equal(cockpit.mode, null, 'nothing was opened');
    assert.ok(out.text.includes(`${ESC}[?2004l`) && out.text.includes(`${ESC}[?1004l`), 'paste and focus reports restored');
    assert.equal(inp.raw.at(-1), false, 'raw mode off');
  } finally { await tower.stop(); }
});

/** An error as a terminal stream gives it once its window is closed. */
const ttyError = (code) => Object.assign(new Error(`write ${code}`), { code, syscall: 'write' });
/** `promise`'s value, or 'late' after `ms`. */
const orLate = (promise, ms) => new Promise((resolve) => {
  const timer = setTimeout(() => resolve('late'), ms);
  promise.then((v) => { clearTimeout(timer); resolve(v); });
});

for (const [where, code] of [['out', 'EIO'], ['inp', 'EIO'], ['out', 'EPIPE'], ['inp', 'end']]) {
  test(`a terminal that went away (${code} on its ${where === 'out' ? 'output' : 'input'}) stops a hosting cockpit once, the normal way, and nothing more is written to it`, { timeout: 30_000 }, async () => {
    const h = await hosting();
    try {
      const left = () => ['tower.json', 'glance.json'].filter((f) => fs.existsSync(path.join(h.home, f)));
      assert.deepEqual(left(), ['tower.json', 'glance.json'], 'a tower is up');
      const { port } = h.cockpit.tower;
      const before = h.out.text;
      if (code === 'end') h[where].emit('end'); else h[where].emit('error', ttyError(code));
      h.cockpit.redraw();
      assert.notEqual(await orLate(h.cockpit.done, 5000), 'late', 'the cockpit is over');
      h.out.emit('error', ttyError(code));
      h.inp.emit('error', ttyError(code));
      assert.equal(h.out.text, before, 'the dead terminal is written nothing');
      assert.equal(h.inp.raw.at(-1), false, 'raw mode off');
      assert.deepEqual(left(), [], 'neither file is left to be read as a running tower\'s');
      await assert.rejects(hookCall(port, 'GET', '/hook/health'), 'the tower no longer listens');
    } finally { await h.cockpit.stop(); }
  });
}

test('--frame whose write failed ends with that error, as centaur glance does; a reader or a terminal that went away is a quiet end', { timeout: 30_000 }, async (t) => {
  const { root } = sessions(1);
  const home = tmpDir('centaur-home-');
  const frame = (code, fd) => {
    const out = new EventEmitter();
    let failed = false;
    Object.assign(out, { isTTY: false, fd, write(s, cb) {
      const err = ttyError(code);
      process.nextTick(() => { cb?.(err); if (!failed) { failed = true; process.nextTick(() => out.emit('error', err)); } });
      return true;
    } });
    return runCockpit({ root: [root], home, out, inp: keyboard(), frame: true, lang: 'ko', env: {} });
  };
  await assert.rejects(frame('ENOSPC'), { code: 'ENOSPC' });
  for (const code of ['EPIPE', 'EIO', 'EOF']) assert.equal(typeof (await frame(code)).stop, 'function', code);
  // A failing disk gives EIO as a lost terminal does, and what was to go into the file is lost.
  const file = fs.openSync(path.join(home, 'frame.txt'), 'w');
  try { await assert.rejects(frame('EIO', file), { code: 'EIO' }); } finally { fs.closeSync(file); }
  if (!fs.existsSync('/dev/full')) { t.diagnostic('no /dev/full here: the command itself is not run'); return; }
  const full = fs.openSync('/dev/full', 'w');
  try {
    const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'centaur.js');
    const r = spawnSync(process.execPath, [bin, 'cockpit', '--frame', '--root', root, '--home', home], { stdio: ['ignore', full, 'pipe'], encoding: 'utf8', timeout: 20_000 });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /ENOSPC/);
  } finally { fs.closeSync(full); }
});

test('a cockpit whose terminal went away is over in a bounded time, whatever its tower still waits for', { timeout: 30_000 }, async () => {
  const h = await hosting();
  const { tower } = h.cockpit;
  const real = tower.stop;
  tower.stop = () => { real(); return new Promise(() => {}); };
  h.out.emit('error', ttyError('EIO'));
  assert.notEqual(await orLate(h.cockpit.done, 10_000), 'late');
});

test('a terminal that went away at the ticket prompt ends the cockpit before it opens anything', { timeout: 30_000 }, async () => {
  const { root } = sessions(1);
  const home = tmpDir('centaur-home-');
  const tower = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
  try {
    const out = terminal();
    const inp = keyboard();
    const started = runCockpit({ root: [root], home, out, inp, tickMs: 0, lang: 'ko', env: {} });
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    const before = out.text;
    out.emit('error', ttyError('EIO'));
    assert.equal((await started).mode, null, 'nothing was opened');
    assert.equal(out.text, before, 'the dead terminal is written nothing');
    assert.equal(inp.raw.at(-1), false, 'raw mode off');
  } finally { await tower.stop(); }
});

test('a terminal that goes away while the cockpit takes its first look: the keyboard is not taken after the stop', { timeout: 30_000 }, async () => {
  const { root } = sessions(1);
  const home = tmpDir('centaur-home-');
  const out = terminal();
  const inp = keyboard();
  let registered = 0;
  // The second stop handed out is the cockpit's own: it stands, and has looked at nothing yet.
  const onStop = () => { registered += 1; if (registered === 2) out.emit('error', ttyError('EIO')); };
  const cockpit = await runCockpit({ root: [root], home, port: 0, out, inp, tickMs: 0, lang: 'ko', env: {}, onStop });
  await cockpit.done;
  assert.equal(registered, 2);
  assert.notEqual(inp.raw.at(-1), true, 'raw mode is not left on');
  assert.equal(inp.listenerCount('data'), 0, 'no key is read any more');
  assert.equal(fs.existsSync(path.join(home, 'tower.json')), false);
});

// The window of a real terminal closed: a pseudo-terminal whose other end is closed once the tower is up. With `session`
// the cockpit is what the terminal belongs to and also gets SIGHUP; without, only the end of its input tells it: closed
// after three idle seconds, when nothing is on its way to the terminal that would fail.
const CLOSER = String.raw`
import json, os, pty, subprocess, sys, time
session, home, argv = sys.argv[1] == 'session', sys.argv[2], sys.argv[3:]
master, slave = pty.openpty()
def own():
    if session:
        import fcntl, termios
        fcntl.ioctl(0, termios.TIOCSCTTY, 0)
p = subprocess.Popen(argv, stdin=slave, stdout=slave, stderr=subprocess.PIPE, start_new_session=True, preexec_fn=own)
os.close(slave)
os.set_blocking(master, False)
seen, end = b'', time.time() + 20
while time.time() < end and p.poll() is None:
    try: seen += os.read(master, 65536)
    except BlockingIOError: time.sleep(0.05)
    except OSError: break
    if b'1004h' in seen and all(os.path.exists(os.path.join(home, f)) for f in ('tower.json', 'glance.json')): break
time.sleep(0.5 if session else 3)
os.close(master)
if not session: time.sleep(0.2)
try: code = p.wait(10)
except subprocess.TimeoutExpired:
    code = 'running'
    p.kill()
print(json.dumps({'up': b'1004h' in seen, 'exit': code, 'err': p.stderr.read().decode('utf8', 'replace')[:600]}))
`;
const canClose = process.platform !== 'win32' && spawnSync('python3', ['-I', '-c', 'import pty'], { stdio: 'ignore' }).status === 0;
for (const how of ['session', 'input']) {
  test(`closing the window of a cockpit ends it with exit 0 and leaves neither tower.json nor glance.json (${how === 'session' ? 'with SIGHUP' : 'only the end of its input'})`, { timeout: 60_000, skip: !canClose && 'needs python3 on a POSIX system' }, () => {
    const { root } = sessions(1);
    const home = tmpDir('centaur-home-');
    const r = spawnSync('python3', ['-I', '-c', CLOSER, how, home, process.execPath, CLI, 'cockpit', '--port', '0', '--root', root, '--home', home], { encoding: 'utf8', cwd: ROOT, env: { ...process.env, HOME: tmpDir('centaur-user-'), CLAUDE_CONFIG_DIR: root } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { up: true, exit: 0, err: '' });
    assert.deepEqual(fs.readdirSync(home).filter((f) => ['tower.json', 'glance.json'].includes(f)), []);
  });
}

test('what a request can add to the cockpit\'s memory is capped: the oldest goes first', () => {
  const set = new Set();
  for (let i = 0; i < 50; i += 1) assert.equal(remember(set, `a${i}`, 10), true);
  assert.equal(set.size, 10);
  assert.deepEqual([...set], Array.from({ length: 10 }, (_, i) => `a${40 + i}`));
  assert.equal(remember(set, 'a49', 10), false, 'already known');
  assert.equal(set.size, 10);
});

// Row B while an editor is open says when what is written would arrive, in the page's words for the same session
// (web/js/delivery.js, D84): the cockpit no longer says "after the next tool batch" of a session that waits on a
// question, nor "with the next prompt" of one whose turn-end directive waits a turn more.
const said = (pieces) => pieces.map((p) => p[1]).join('');
test('row B: when a directive or a next prompt would arrive, by the session\'s state — the page\'s sentence, an unseen hook in yellow', () => {
  setLang('ko');
  const asking = { status: { state: 'needs_you', reason: 'question' }, hooked: true };
  assert.equal(said(deliverOf('directive', 'now', asking)), t('dl.now.answer'));
  assert.equal(said(deliverOf('next', 'turnEnd', { status: { state: 'your_turn', reason: 'turn_done' }, hooked: true, live: true })), t('dl.turnEnd.resting'));
  assert.equal(said(deliverOf('directive', 'now', { status: { state: 'working', reason: 'busy' }, hooked: true })), t('dl.now.working'));
  assert.equal(said(deliverOf('directive', 'now', { status: { state: 'working', reason: 'recent_activity', delegating: true }, hooked: true })), t('dl.now.agent'));
  assert.equal(said(deliverOf('directive', 'now', { status: { state: 'your_turn', reason: 'turn_done' }, hooked: true, alive: false })), t('dl.now.closed'));
  assert.equal(said(deliverOf('directive', 'hold', asking)), t('dl.hold'));
  const nohook = deliverOf('directive', 'now', { status: { state: 'working', reason: 'busy' }, hooked: false });
  assert.deepEqual(nohook.at(-1), ['yellow', t('dl.nohook')], 'no hook seen: said in the warning colour');
  assert.equal(deliverOf('directive', 'now', asking).at(-1)[0], 'dim');
  // The fleet's entry names the session; the tower's row says how it stands (the glance entry carries no status).
  const entry = { id: 's1', badge: '2', label: 'shop-api', state: 'needs_you' };
  assert.equal(said(deliverOf('directive', 'now', entry, { session: asking })), `▶2 shop-api · ${t('dl.now.answer')}`);
  // Hooks that do not find the tower take nothing from it: that is said, not when it would arrive. A held one waits for the human either way.
  assert.deepEqual(deliverOf('directive', 'now', entry, { session: asking, unfound: true }), [['bold', '▶2 shop-api'], ['dim', ' · '], ['yellow', t('state.notFound')]]);
  assert.equal(said(deliverOf('next', 'turnEnd', null, { session: null, unfound: true })), t('state.notFound'));
  assert.equal(said(deliverOf('directive', 'hold', asking, { unfound: true })), t('dl.hold'));
  // Waking says the minutes left, from the cockpit's clock.
  const now = Date.parse('2026-12-13T09:00:00.000Z');
  const resting = { status: { state: 'your_turn', reason: 'turn_done' }, hooked: true, alive: true, wake: { ready: true, until: now + 3 * 60_000, ask: null } };
  assert.equal(said(deliverOf('directive', 'now', null, { session: resting, now })), t('dl.now.wake', { min: 3 }));
  // No row for the session (it left the tower's overview while the editor was open): how it stands is not known — the
  // general words of each delivery time, never the no-hook alarm.
  assert.deepEqual(deliverOf('directive', 'now', entry, { session: null, now }), [['bold', '▶2 shop-api'], ['dim', ' · '], ['dim', t('item.when.now.tip')]]);
  assert.equal(said(deliverOf('next', 'turnEnd', entry, { session: null, now })), `▶2 shop-api · ${t('item.when.turnEnd.tip')}`);
  assert.equal(said(deliverOf('directive', 'hold', entry, { session: null, now })), `▶2 shop-api · ${t('item.when.hold.tip')}`);
  assert.deepEqual(deliverOf('directive', 'now', null).at(-1), ['dim', t('item.when.now.tip')], 'neither entry nor row: not known either');
  // What is not a directive keeps its own words.
  assert.equal(said(deliverOf('memo', null, entry)), `▶2 shop-api · ${t('ck.deliver.memo')}`);
  assert.equal(said(deliverOf('memoAll', null, null)), t('ck.deliver.memoAll'));
});

// Waking from the cockpit (D93): the editor's row B says what the composer's line says of the same row — its wake as the
// tower judged it (src/core/wake.js wakeState, I2: assumed on the rows until P9a merges) —, and the confirm line says the
// send wakes the session, with the question read where the waiter's Stop asked one (D35).
const WAKE_NOW = Date.parse('2026-12-13T09:00:00.000Z');
const wakeRow = (o = {}) => ({ status: { state: 'your_turn', reason: 'turn_done' }, hooked: true, alive: true,
  wake: wakeState({ policy: { wake: { enabled: true, windowMinutes: 60, maxSessions: 8 } }, hooked: true, version: '2.1.346', status: { state: 'your_turn', reason: 'turn_done' }, alive: true, now: WAKE_NOW, ...o }) });
const POLL = { armedAt: WAKE_NOW - 60_000, until: WAKE_NOW + 10 * 60_000, lastPollAt: WAKE_NOW - 1000, endsOnQuestion: false };
test('row B and the confirm line when waking: the composer\'s words for the same row (D46) — why it cannot be woken, that waking is off, that the send wakes it', () => {
  setLang('ko');
  const entry = { id: 's1', badge: '1', label: 'docs' };
  // Ready: the minutes left; the editor's send wakes it, and the confirm line says so (with the question read when asked).
  assert.equal(said(deliverOf('directive', 'now', null, { session: wakeRow({ waiter: POLL }), now: WAKE_NOW })), t('dl.now.wake', { min: 10 }));
  assert.deepEqual(editorWakes({ kind: 'directive', when: 'now' }, wakeRow({ waiter: POLL })), { ack: false });
  assert.deepEqual(editorWakes({ kind: 'next', when: 'now' }, wakeRow({ waiter: { ...POLL, endsOnQuestion: true } })), { ack: true });
  assert.deepEqual(editorWakes({ kind: 'next', when: 'now' }, wakeRow({ waiter: { ...POLL, endsOnQuestion: null } })), { ack: true });
  assert.equal(editorWakes({ kind: 'directive', when: 'turnEnd' }, wakeRow({ waiter: POLL })), null, 'only now is sent by waking (wake_when)');
  assert.equal(editorWakes({ kind: 'directive', when: 'hold' }, wakeRow({ waiter: POLL })), null);
  assert.equal(editorWakes({ kind: 'memo', when: null }, wakeRow({ waiter: POLL })), null);
  assert.equal(editorWakes({ kind: 'directive', when: 'now' }, wakeRow()), null, 'not ready: the tower would refuse (lesson 7)');
  assert.equal(editorWakes({ kind: 'directive', when: 'now' }, { ...wakeRow({ waiter: POLL }), hooked: false }), null);
  assert.equal(editorWakes({ kind: 'directive', when: 'now' }, null), null);
  assert.equal(whatOf('edit.send', { entry, editor: { kind: 'directive', when: 'now' }, session: wakeRow({ waiter: POLL }) }), t('ck.do.wake', { label: '▶1 docs' }));
  assert.equal(whatOf('edit.send', { entry, editor: { kind: 'directive', when: 'now' }, session: wakeRow({ waiter: { ...POLL, endsOnQuestion: true } }) }), t('ck.do.wake.ack', { label: '▶1 docs' }));
  assert.equal(whatOf('edit.send', { entry, editor: { kind: 'directive', when: 'turnEnd' }, session: wakeRow({ waiter: POLL }) }), t('ck.do.send.directive', { label: '▶1 docs', when: t('f.when.turnEnd') }));
  // Not ready for a reason: the page's "cannot be woken" and the reason, whole (a terminal has no hover) — after where the
  // directive goes, as the page's line has it (D84): row B's cut at its end takes it before that sentence.
  const cannot = deliverOf('directive', 'now', entry, { session: wakeRow({ last: { outcome: 'expired' } }), now: WAKE_NOW });
  assert.equal(said(cannot), `▶1 docs · ${t('dl.now.open')} · ${t('wake.no')}: ${t('wake.why.expired', { min: 60 })}`);
  assert.equal(cannot.at(-1)[0], 'yellow');
  // Off, for a session waking would reach once on (its Claude Code known to be new enough): the short words with the
  // policy key, after the sentence; for a working one, nothing.
  const off = { ...wakeRow(), version: '2.1.346', wake: wakeState({ policy: { wake: { enabled: false } }, hooked: true, version: '2.1.346', status: { state: 'your_turn', reason: 'turn_done' }, alive: true, now: WAKE_NOW }) };
  assert.equal(said(deliverOf('directive', 'now', null, { session: off, now: WAKE_NOW })), `${t('dl.now.open')} · ${t('wake.why.off')}`);
  assert.equal(said(deliverOf('directive', 'now', null, { session: { ...off, status: { state: 'working', reason: 'busy' } }, now: WAKE_NOW })), t('dl.now.working'));
  // At the turn end or on hold, nothing about waking: the line is about another time.
  assert.equal(said(deliverOf('directive', 'hold', null, { session: off, now: WAKE_NOW })), t('dl.hold'));
});

test('the port carries a waking send as the tower\'s route takes it (I3): wake, and ack, in the directive\'s body only where said', { timeout: 10_000 }, async () => {
  const bodies = [];
  const srv = http.createServer((req, res) => {
    let text = '';
    req.on('data', (b) => { text += b; });
    req.on('end', () => {
      bodies.push([req.method, req.url, JSON.parse(text || 'null')]);
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise((resolve) => { srv.listen(0, '127.0.0.1', resolve); });
  const port = attachPort({ base: `http://127.0.0.1:${srv.address().port}`, credential: 'c', stream: false });
  try {
    await port.act.directive('s1', { text: '읽었으니 깨워서', when: 'now', wake: true, ack: true });
    await port.act.directive('s1', { text: '깨워서', when: 'now', wake: true });
    await port.act.directive('s1', { text: '그냥', when: 'now' });
  } finally { port.close(); srv.close(); }
  assert.deepEqual(bodies, [
    ['POST', '/api/sessions/s1/directives', { text: '읽었으니 깨워서', when: 'now', wake: true, ack: true }],
    ['POST', '/api/sessions/s1/directives', { text: '깨워서', when: 'now', wake: true }],
    ['POST', '/api/sessions/s1/directives', { text: '그냥', when: 'now' }],
  ]);
});

test('i, words, Ctrl+S, the code on a session the tower says can be woken: the confirm line says the send wakes it, and the code sends it so — as the confirm line said, whatever the row says by then', { timeout: 30_000 }, async () => {
  const { cockpit, c, list } = await hosting();
  try {
    setLang('ko');
    const sid = list[0].id;
    const sent = [];
    cockpit.port.act.directive = async (id, body) => { sent.push([id, body]); return { id: `d${sent.length}`, sessionId: id, text: body.text, when: body.when, status: 'claimed', via: 'Wake', rev: 1 }; };
    const resting = (wake) => ({ hooked: true, alive: true, status: STATUS('your_turn', 'turn_done'), wake });
    const ready = (endsOnQuestion) => wakeState({ policy: { wake: { enabled: true, windowMinutes: 60, maxSessions: 8 } }, hooked: true, version: '2.1.346', status: { state: 'your_turn', reason: 'turn_done' }, alive: true, now: c.now(),
      waiter: { armedAt: c.now() - 60_000, until: c.now() + 30 * 60_000, lastPollAt: c.now() - 1000, endsOnQuestion } });
    const gone = wakeState({ policy: { wake: { enabled: true, windowMinutes: 60, maxSessions: 8 } }, hooked: true, version: '2.1.346', status: { state: 'your_turn', reason: 'turn_done' }, alive: true, now: c.now(), last: { outcome: 'expired' } });
    const write = async (words) => {
      cockpit.press(k('i', c.at(2000)));
      assert.deepEqual([cockpit.view().editor?.kind, cockpit.view().editor?.when], ['directive', 'now']);
      for (const ch of words) cockpit.press(k(ch, c.at(100), { name: ch }));
      cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
      assert.equal(cockpit.view().confirm?.id, 'edit.send');
    };
    const label = () => { const e = cockpit.view().fleet.find((x) => x.id === sid); return `▶${e.badge} ${e.label}`; };
    // The Stop it rests after asked a question: the confirm line says it was to be read, and the code sends ack.
    await rowAs(cockpit, sid, resting(ready(true)))();
    await write('원장 기준으로');
    assert.ok(cockpit.view().footer.some((r) => r.includes(t('ck.do.wake.ack', { label: label() }).slice(0, 20))), cockpit.view().footer.join('\n'));
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.deepEqual(sent, [[sid, { text: '원장 기준으로', when: 'now', wake: true, ack: true }]]);
    assert.equal(cockpit.view().editor, null, 'sent: the editor closed');
    // No question: wake alone. The window closes while the confirm line is open: the code sends what it confirmed.
    await rowAs(cockpit, sid, resting(ready(false)))();
    await write('표도 고쳐줘');
    assert.ok(cockpit.view().footer.some((r) => r.includes(t('ck.do.wake', { label: label() }).slice(0, 12))), cockpit.view().footer.join('\n'));
    await rowAs(cockpit, sid, resting(gone))();
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.deepEqual(sent.at(-1), [sid, { text: '표도 고쳐줘', when: 'now', wake: true }], 'the send the confirm line said: the tower refuses it if the window closed (wake_not_ready)');
    // Not ready when the confirm line opens: an ordinary now directive, no wake.
    await write('다음에');
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.deepEqual(sent.at(-1), [sid, { text: '다음에', when: 'now' }]);
    assert.equal(sent.length, 3);
  } finally { await cockpit.stop(); }
});

// t reopens a closed session in a terminal (D89) only where the page would draw its link: the one predicate
// (web/js/deeplink.js launchWhy, lesson 7), with "same computer" known only for a cockpit that hosts the tower — an
// attached one, even over loopback through ssh -L, cannot tell (review-truth 6).
test('openRefusal: why t opens no terminal, in words — the page\'s predicate; a hosting cockpit on the tower\'s computer opens a closed one', () => {
  setLang('ko');
  const LAUNCH = { local: true, platform: 'linux', handler: 'registered', off: false };
  const closed = { id: '11111111-aaaa-4bbb-8ccc-000000000001', cwd: '/work/app', status: { state: 'your_turn', reason: 'turn_done' }, hooked: true, alive: false, headless: false, entrypoint: 'cli' };
  const host = { host: true, platform: 'linux' };
  assert.equal(openRefusal(closed, LAUNCH, host), null);
  assert.equal(openRefusal(closed, { ...LAUNCH, handler: 'unknown' }, host), null, 'a handler not known: opened all the same');
  assert.equal(openRefusal(closed, LAUNCH, { host: false, platform: 'linux' }), t('launch.ck.attached'), 'an attached cockpit cannot tell it is the same computer');
  assert.equal(openRefusal(closed, undefined, host), t('launch.ck.none'), 'a tower that says nothing of launching');
  assert.equal(openRefusal({ ...closed, alive: true }, LAUNCH, host), t('launch.ck.open'));
  assert.equal(openRefusal({ ...closed, alive: null }, LAUNCH, host), t('launch.ck.open'));
  assert.equal(openRefusal(closed, { ...LAUNCH, off: true }, host), t('launch.why.off'));
  assert.equal(openRefusal(closed, { ...LAUNCH, handler: 'missing' }, host), t('launch.why.missing'));
  assert.equal(openRefusal(closed, { ...LAUNCH, handler: 'disabled' }, host), t('launch.why.disabled'));
  assert.equal(openRefusal({ ...closed, headless: true }, LAUNCH, host), t('launch.why.headless'));
  assert.equal(openRefusal({ ...closed, entrypoint: 'remote' }, LAUNCH, host), t('launch.why.app'));
  assert.equal(openRefusal({ ...closed, cwd: 'relative' }, LAUNCH, host), t('launch.cwd.relative'));
  assert.equal(openRefusal({ ...closed, id: 'a b' }, LAUNCH, host), t('launch.id.bad'));
  assert.equal(openRefusal(null, LAUNCH, host), t('ck.noFocus'));
  assert.equal(whatOf('session.open', { entry: { badge: '3', label: 'app' } }), t('ck.do.open', { label: '▶3 app' }));
});

test('the next-prompt editor (n) starts at now for a resting session: its turn end would wait one turn more (D84); Tab still moves it', () => {
  for (const state of ['your_turn', 'idle']) assert.equal(editorWhen('next', { status: { state, reason: 'turn_done' } }), 'now', state);
  for (const state of ['working', 'needs_you']) assert.equal(editorWhen('next', { status: { state, reason: 'busy' } }), 'turnEnd', state);
  assert.equal(editorWhen('next', null), 'turnEnd', 'a session not known: the editor\'s own');
  assert.equal(editorWhen('directive', { status: { state: 'working' } }), 'now');
  assert.equal(editorWhen('memo', { status: { state: 'idle' } }), null);
});

test('n on a resting, hooked session: the editor opens at now, and row B says the sentence the page says; Tab to the turn end says that one', { timeout: 30_000 }, async () => {
  const { cockpit, c, home, list } = await hosting();
  try {
    setLang('ko');
    new State(home).appendEvent(list[0].id, { event: 'SessionStart', source: 'startup' });
    await cockpit.tower.index.scan();
    await cockpit.refresh();
    await cockpit.settle();
    const row = cockpit.tower.index.overview().sessions.find((r) => r.id === list[0].id);
    assert.equal(row.hooked, true);
    assert.ok(['your_turn', 'idle'].includes(row.status.state), `resting: ${row.status.state} ${row.status.reason}`);
    cockpit.press(k('n', c.at(2000)));
    assert.deepEqual([cockpit.view().editor?.kind, cockpit.view().editor?.when], ['next', 'now']);
    const rowB = () => cockpit.view().footer[0];
    const sentence = (key) => t(key).slice(0, 16);
    assert.ok(rowB().includes(sentence('dl.now.unknown')), `${rowB()}\nwant: ${t('dl.now.unknown')}`);
    cockpit.press(k('tab', c.at(300)));
    assert.equal(cockpit.view().editor.when, 'turnEnd');
    assert.ok(rowB().includes(sentence('dl.turnEnd.resting')), rowB());
    cockpit.press(k('escape', c.at(300)));
  } finally { await cockpit.stop(); }
});

// The north star editor's Tab while the autopilot is on (D34): the session's scope (its north star), its project's
// direction, its account's whole one, and back. Tab only moves; saving goes through the confirm code, as every send.
const PILOT_ON = { pilot: { enabled: true } };

test('the scopes Tab moves through, their words, and where a direction of each goes: the account and the project a session started in, as the tower lists them', () => {
  setLang('ko');
  assert.deepEqual(EDIT_SCOPES, ['session', 'project', 'all']);
  assert.deepEqual(['session', 'project', 'all', 'other'].map(nextScope), ['project', 'all', 'session', 'session']);
  assert.deepEqual([scopeWord('all'), scopeWord('project', 'shop-api'), scopeWord('session'), scopeWord('constructor'), scopeWord('all', '회사')],
    [t('ap.dir.scope.all'), t('ap.dir.scope.project', { name: 'shop-api' }), '', '', t('ck.dir.allOf', { account: '회사' })]);
  const one = { partitions: [
    { id: 'aaaaaaaa', name: '개인', kind: 'personal', root: '/a', all: null, projects: [{ key: '/w/x', name: 'x', sessions: ['s0'], direction: null }], restart: null },
  ] };
  // A project with no direction yet, and an account with no whole one: from revision 0, nothing, and no writer.
  assert.deepEqual(directionTarget(one, 's0', 'project'), { partition: 'aaaaaaaa', project: '/w/x', name: 'x', rev: 0, text: '', by: null, shown: false });
  assert.deepEqual(directionTarget(one, 's0', 'all'), { partition: 'aaaaaaaa', project: null, name: null, rev: 0, text: '', by: null, shown: false }, 'one account: the whole scope names none');
  const two = { partitions: [
    ...one.partitions,
    { id: 'bbbbbbbb', name: null, kind: 'work', root: '/b/.claude-work', all: { text: '문서 먼저', rev: 3, by: '노트북 터미널' }, restart: null,
      projects: [{ key: '/w/z', name: 'z', sessions: [], direction: { text: '세션이 떠난 프로젝트', rev: 1 } }, { key: '/w/y', name: null, sessions: ['s1', 's2'], direction: { text: '공개 타입은 그대로', rev: 2, by: '관제 터미널' } }] },
  ] };
  // A project with no name of its own is named by its key, as the page names it; with two accounts listed the whole
  // scope names its account, as the page names it (accountLabel: one nobody declared by its kind's word).
  assert.deepEqual(directionTarget(two, 's2', 'project'), { partition: 'bbbbbbbb', project: '/w/y', name: '/w/y', rev: 2, text: '공개 타입은 그대로', by: '관제 터미널', shown: false });
  assert.deepEqual(directionTarget(two, 's2', 'all'), { partition: 'bbbbbbbb', project: null, name: t('ap.part.work'), rev: 3, text: '문서 먼저', by: '노트북 터미널', shown: false });
  assert.equal(directionTarget(two, 's0', 'all').name, '개인');
  assert.equal(accountLabel(two.partitions[1], two.partitions), t('ap.part.work'));
  // A session no project lists (it started in no folder the tower can key): its account's whole direction, by the
  // account its row is in; still no project's.
  assert.deepEqual(directionTarget(two, 's7', 'all', { partition: 'bbbbbbbb' }), { partition: 'bbbbbbbb', project: null, name: t('ap.part.work'), rev: 3, text: '문서 먼저', by: '노트북 터미널', shown: false });
  assert.equal(directionTarget(two, 's7', 'project', { partition: 'bbbbbbbb' }), null);
  for (const [dirs, sid, scope, o] of [[two, 's9', 'project'], [two, 's9', 'all'], [two, 's0', 'session'], [two, 's0', 'other'], [null, 's0', 'all'], [{ partitions: 'x' }, 's0', 'all'],
    [two, 's9', 'all', { partition: 'cccccccc' }], [two, 's9', 'all', { partition: null }]]) {
    assert.equal(directionTarget(dirs, sid, scope, o), null, `${sid} ${scope}`);
  }
  // A save the tower took goes into the directions read, for the scope it was made for and no other.
  const saved = { text: '새 방향', rev: 4, by: '관제 터미널' };
  const after = withDirection(two, { partition: 'bbbbbbbb', scope: 'project', project: '/w/y' }, saved);
  assert.deepEqual(directionTarget(after, 's2', 'project'), { partition: 'bbbbbbbb', project: '/w/y', name: '/w/y', rev: 4, text: '새 방향', by: '관제 터미널', shown: false });
  assert.deepEqual(directionTarget(after, 's2', 'all').rev, 3);
  assert.equal(two.partitions[1].projects[1].direction.rev, 2, 'what was read is not changed in place');
  assert.equal(directionTarget(withDirection(two, { partition: 'aaaaaaaa', scope: 'all' }, saved), 's0', 'all').rev, 4);
  assert.equal(withDirection(null, { partition: 'aaaaaaaa', scope: 'all' }, saved), null);
  // An overlay's editor is never a direction's: a direction is reached from the north star, by Tab.
  assert.deepEqual(['directive', 'memo', 'northStar', 'nonsense', 'direction'].map(overlayEditor), ['directive', 'memo', 'northStar', 'directive', null]);
  // The editor's words: its prompt, row B, the confirm line.
  const entry = { id: 's0', badge: '1', label: 'x' };
  const project = t('ap.dir.scope.project', { name: 'x' });
  assert.equal(said(promptOf('direction', null, { scope: 'project', name: 'x' })), `${t('ck.ed.direction', { scope: project })}> `);
  assert.equal(said(promptOf('northStar', null)), `${t('ck.ed.northStar')}> `);
  // Row B of a direction leads with the direction as read — its revision and its head, made safe, on one line, cut — or
  // that there is none yet; then what it is for. The session is not its target, and is not named.
  assert.equal(said(deliverOf('direction', null, entry, { scope: 'all' })), `${t('ck.dir.none')} · ${t('ck.deliver.direction', { scope: t('ap.dir.scope.all') })}`);
  const odd = { rev: 2, text: `줄 하나\n둘째 줄\u001b[31m 빨강 ${'길게 '.repeat(40)}`, by: '다른 터미널' };
  const row = deliverOf('direction', null, entry, { scope: 'project', name: 'x', seen: odd });
  assert.equal(row[0][0], 'dim');
  assert.match(said(row), /^지금 v2: 줄 하나 둘째 줄.*… · 방향 · 프로젝트 x — /u);
  assert.ok(!/[\u0000-\u001f]/.test(said(row)), JSON.stringify(said(row)));
  assert.ok(cells(row[0][1]) <= cells(t('ck.dir.now', { rev: 2, head: '' })) + 40, row[0][1]);
  // What a direction is for, as this version has it: it never goes into a session, and nothing reads it but the screens.
  assert.equal(t('ck.deliver.direction', { scope: project }), '방향 · 프로젝트 x — 세션에 넣지 않습니다. 이 판에는 이 글을 읽는 오토파일럿이 없어 화면에만 보입니다');
  // A direction read from disk that nobody has confirmed is only shown (D112): the target says so, and row B says its
  // revision and that it is only shown — never its text, which the cockpit does not show whole — then what it is for.
  const disk = { partitions: [{ ...one.partitions[0], all: { text: 'PLANTED 전체', rev: 2, by: '홍길동', confirmed: false, fromDisk: true },
    projects: [{ key: '/w/x', name: 'x', sessions: ['s0'], direction: { text: 'PLANTED 프로젝트', rev: 7, by: '홍길동', confirmed: false, fromDisk: true } }] }] };
  assert.deepEqual(directionTarget(disk, 's0', 'project'), { partition: 'aaaaaaaa', project: '/w/x', name: 'x', rev: 7, text: 'PLANTED 프로젝트', by: '홍길동', shown: true });
  assert.equal(directionTarget(disk, 's0', 'all').shown, true);
  for (const flags of [{ confirmed: true, fromDisk: false }, { confirmed: true }, {}]) {
    const d = { partitions: [{ ...disk.partitions[0], all: { text: 'x', rev: 2, by: null, ...flags } }] };
    assert.equal(directionTarget(d, 's0', 'all').shown, false, JSON.stringify(flags));
  }
  const shownRow = deliverOf('direction', null, entry, { scope: 'project', name: 'x', seen: { rev: 7, text: 'PLANTED 프로젝트', by: '홍길동', shown: true } });
  assert.equal(said(shownRow), `지금 v7 · 보이기만 — 페이지에서 확인 · ${t('ck.deliver.direction', { scope: project })}`);
  assert.equal(said(shownRow).startsWith(t('ck.dir.shown', { rev: 7 })), true);
  assert.equal(said(deliverOf('northStar', null, entry, { scopes: true })), `▶1 x · ${t('ck.deliver.northStar')} · ${t('ck.dir.tab')}`);
  assert.equal(said(deliverOf('northStar', null, entry)), `▶1 x · ${t('ck.deliver.northStar')}`, 'off, or no account known: nothing of scopes');
  // The confirm line names the revision a save writes over; a scope with none yet, none.
  assert.equal(whatOf('edit.send', { entry, editor: { kind: 'direction', scope: 'project', name: 'x', seen: { rev: 0, text: '', by: null } } }), t('ck.do.send.direction', { label: '▶1 x', scope: project }));
  assert.equal(whatOf('edit.send', { entry, editor: { kind: 'direction', scope: 'project', name: 'x', seen: odd } }), t('ck.do.send.directionOver', { label: '▶1 x', scope: project, rev: 2 }));
  assert.equal(whatOf('edit.send', { entry, editor: { kind: 'direction', scope: 'project', name: 'x', seen: odd } }), '▶1 x의 방향 저장(프로젝트 x · v2 위에)');
  setLang('en');
  try {
    assert.equal(said(deliverOf('northStar', null, entry, { scopes: true })), '▶1 x · North star — pinned as this session\'s goal · Tab: session · project · whole');
    assert.equal(whatOf('edit.send', { entry, editor: { kind: 'direction', scope: 'all' } }), 'Save the direction (Whole) for ▶1 x');
    assert.equal(whatOf('edit.send', { entry, editor: { kind: 'direction', scope: 'all', name: 'Work', seen: odd } }), 'Save the direction (Whole · Work, over v2) for ▶1 x');
    assert.equal(said(deliverOf('direction', null, entry, { scope: 'all', seen: { rev: 1, text: 'docs first', by: null } })), 'Now v1: docs first · Direction · Whole — it never goes into a session; no autopilot in this version reads it, only the screens show it');
    assert.equal(said(deliverOf('direction', null, entry, { scope: 'all', seen: { rev: 7, text: 'docs first', by: null, shown: true } })), 'Now v7 · shown only — confirm it on the page · Direction · Whole — it never goes into a session; no autopilot in this version reads it, only the screens show it');
  } finally { setLang('ko'); }
});

test('e, then Tab: with the autopilot on the editor goes from the session\'s north star to its project\'s direction, the whole one, and back; the code saves the direction it shows, by the cockpit\'s name (D34)', { timeout: 30_000 }, async () => {
  const { cockpit, c } = await hosting({ policy: { pilot: { enabled: true } } });
  try {
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    assert.deepEqual([cockpit.view().editor.kind, cockpit.view().editor.scope], ['northStar', 'session']);
    assert.ok(cockpit.view().footer.some((r) => r.includes('Tab: 세션 · 프로젝트 · 전체')), cockpit.view().footer.join('\n'));
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual([cockpit.view().editor.kind, cockpit.view().editor.scope], ['direction', 'project']);
    for (const ch of '공개 타입은 그대로') cockpit.press(k(ch, c.at(100), { name: ch }));
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    assert.equal(cockpit.view().confirm.id, 'edit.send');
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    const desk = cockpit.tower.pilot.desk;
    const saved = desk.directions(desk.partitions()[0].id).projects[desk.projectKey('/work/proj-0')];
    assert.deepEqual([saved.text, saved.rev, saved.by], ['공개 타입은 그대로', 1, '관제 터미널']);
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    assert.equal(cockpit.view().editor.text, '공개 타입은 그대로', 'the direction as it stands, to edit');
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual([cockpit.view().editor.kind, cockpit.view().editor.scope], ['direction', 'all']);
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual([cockpit.view().editor.kind, cockpit.view().editor.scope], ['northStar', 'session']);
  } finally { await cockpit.stop(); }
});

test('e, then Tab: with the autopilot off Tab leaves the north star editor as it was, and row B says nothing of scopes', { timeout: 30_000 }, async () => {
  const { cockpit, c } = await hosting();
  try {
    // Off, the directions are not even read.
    let reads = 0;
    const directions = cockpit.port.directions;
    cockpit.port.directions = () => { reads += 1; return directions(); };
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual([cockpit.view().editor.kind, cockpit.view().editor.scope], ['northStar', 'session']);
    assert.ok(!cockpit.view().footer.some((r) => r.includes('Tab:')), cockpit.view().footer.join('\n'));
    await cockpit.settle();
    assert.equal(reads, 0);
  } finally { await cockpit.stop(); }
});

test('e, then Tab: what was typed is there again when Tab comes back round to its scope, and Tab saves nothing (D34)', { timeout: 30_000 }, async () => {
  const { cockpit, c, list } = await hosting({ policy: { pilot: { enabled: true } } });
  try {
    const { desk, pilot } = cockpit.tower;
    const pinned = desk.northStar(list[0].id);
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    for (const ch of '결제 응답은 그대로') cockpit.press(k(ch, c.at(100), { name: ch }));
    const typed = cockpit.view().editor.text;
    for (let i = 0; i < 3; i += 1) cockpit.press(k('tab', c.at(500)));
    assert.deepEqual([cockpit.view().editor.kind, cockpit.view().editor.scope, cockpit.view().editor.text], ['northStar', 'session', typed]);
    // Each scope keeps what was typed in it, the project's and the whole one's too, a round later and after Esc.
    cockpit.press(k('tab', c.at(500)));
    for (const ch of '공개 타입') cockpit.press(k(ch, c.at(100), { name: ch }));
    cockpit.press(k('tab', c.at(500)));
    for (const ch of '문서 먼저') cockpit.press(k(ch, c.at(100), { name: ch }));
    const round = () => Array.from({ length: 3 }, () => { cockpit.press(k('tab', c.at(500))); const e = cockpit.view().editor; return [e.kind, e.scope, e.text]; });
    const want = [['northStar', 'session', typed], ['direction', 'project', '공개 타입'], ['direction', 'all', '문서 먼저']];
    assert.deepEqual(round(), want);
    cockpit.press(k('escape', c.at(300)));
    assert.equal(cockpit.view().editor, null);
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    assert.deepEqual([cockpit.view().editor.kind, cockpit.view().editor.text], ['northStar', typed]);
    assert.deepEqual(round(), [...want.slice(1), want[0]]);
    assert.deepEqual([desk.northStar(list[0].id), pilot.desk.directions(pilot.desk.partitions()[0].id)], [pinned, { all: null, projects: {} }]);
  } finally { await cockpit.stop(); }
});

test('e, then Tab: a direction changed elsewhere after it was read is refused as stale; row B then shows it — its revision, its head, who wrote it — what was typed stays, and the next save names that revision (D34)', { timeout: 30_000 }, async () => {
  const { cockpit, c } = await hosting({ policy: PILOT_ON, cols: 160 });
  const other = hostPort({ tower: cockpit.tower, label: '다른 터미널' });
  try {
    setLang('ko');
    const desk = cockpit.tower.pilot.desk;
    const id = desk.partitions()[0].id;
    const key = desk.projectKey('/work/proj-0');
    const dir = () => { const d = desk.directions(id).projects[key]; return [d.text, d.rev, d.by]; };
    const sent = [];
    const direction = cockpit.port.act.direction;
    cockpit.port.act.direction = (body) => { sent.push(body); return direction(body); };
    const rowB = () => cockpit.view().footer[0];
    const ask = () => {
      cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
      assert.equal(cockpit.view().confirm.id, 'edit.send');
      c.at(2600);
    };
    const save = async () => {
      ask();
      typeCode(cockpit, c, cockpit.view().confirm.code);
      await cockpit.settle();
    };
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual([cockpit.view().editor.kind, cockpit.view().editor.scope, cockpit.view().editor.text], ['direction', 'project', ''], 'a project with no direction yet: from nothing');
    assert.ok(rowB().startsWith(t('ck.dir.none')), rowB());
    for (const ch of '공개 타입은 그대로') cockpit.press(k(ch, c.at(100), { name: ch }));
    // Another client writes the project's direction between the read and the save.
    await other.act.direction({ partition: id, scope: 'project', project: key, text: '다른 곳에서 쓴 방향', rev: 0 });
    await save();
    assert.equal(sent.at(-1).rev, 0);
    assert.deepEqual(dir(), ['다른 곳에서 쓴 방향', 1, '다른 터미널'], 'refused: nothing was saved over it');
    // The refusal says what is there now, who wrote it, and that a save writes over it; what was typed stays.
    assert.ok(rowB().includes(t('ck.dir.stale', { by: '다른 터미널', rev: 1, head: '다른 곳에서 쓴 방향' })), rowB());
    assert.deepEqual([cockpit.view().editor?.kind, cockpit.view().editor?.text], ['direction', '공개 타입은 그대로'], 'what was typed stays');
    // Once the notice is gone, row B still leads with the direction as it is now.
    c.at(5000);
    assert.ok(rowB().startsWith(t('ck.dir.now', { rev: 1, head: '다른 곳에서 쓴 방향' })), rowB());
    // Closed and opened again, the draft fills the editor, and row B says what it would be saved over.
    cockpit.press(k('escape', c.at(300)));
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    assert.equal(cockpit.view().editor.text, '공개 타입은 그대로');
    assert.ok(rowB().startsWith(t('ck.dir.now', { rev: 1, head: '다른 곳에서 쓴 방향' })), rowB());
    // The confirm line names the revision the save writes over; the code sends that revision.
    ask();
    assert.ok(cockpit.view().footer.some((r) => r.includes('(프로젝트 proj-0 · v1 위에)')), cockpit.view().footer.join('\n'));
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.equal(sent.at(-1).rev, 1);
    assert.deepEqual(dir(), ['공개 타입은 그대로', 2, '관제 터미널']);
    // Refused while the editor is open, then Tab round to the scope: made again from the directions read after the refusal.
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    c.at(5000);
    assert.equal(cockpit.view().editor.text, '공개 타입은 그대로');
    assert.ok(rowB().startsWith(t('ck.dir.now', { rev: 2, head: '공개 타입은 그대로' })), rowB());
    cockpit.press(k('!', c.at(100), { name: '!' }));
    await other.act.direction({ partition: id, scope: 'project', project: key, text: '세 번째', rev: 2 });
    await save();
    assert.deepEqual([sent.at(-1).rev, ...dir()], [2, '세 번째', 3, '다른 터미널']);
    for (let i = 0; i < 3; i += 1) cockpit.press(k('tab', c.at(500)));
    c.at(5000);
    assert.deepEqual([cockpit.view().editor.scope, cockpit.view().editor.text], ['project', '공개 타입은 그대로!']);
    assert.ok(rowB().startsWith(t('ck.dir.now', { rev: 3, head: '세 번째' })), rowB());
    await save();
    assert.deepEqual([sent.at(-1).rev, ...dir()], [3, '공개 타입은 그대로!', 4, '관제 터미널']);
  } finally { other.close(); await cockpit.stop(); }
});

test('e, then Tab: no second save of a direction is asked for while one is on its way, and a code asked for before a refusal\'s re-read goes once the re-read shows what the save would write over (D34)', { timeout: 30_000 }, async () => {
  const { cockpit, c } = await hosting({ policy: PILOT_ON, cols: 160 });
  const other = hostPort({ tower: cockpit.tower, label: '다른 터미널' });
  const directions = cockpit.port.directions;
  try {
    setLang('ko');
    const desk = cockpit.tower.pilot.desk;
    const id = desk.partitions()[0].id;
    const key = desk.projectKey('/work/proj-0');
    const dir = () => { const d = desk.directions(id).projects[key]; return [d.text, d.rev, d.by]; };
    const rowB = () => cockpit.view().footer[0];
    const ask = () => { cockpit.press(k('s', c.at(300), { ctrl: true, text: '' })); return cockpit.view().confirm; };
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    for (const ch of 'mine') cockpit.press(k(ch, c.at(100), { name: ch }));
    await other.act.direction({ partition: id, scope: 'project', project: key, text: 'OTHERTEXT', rev: 0 });
    // The code of a save the tower will refuse as stale, then Ctrl+S again before its answer comes: no code is asked for.
    assert.equal(ask()?.id, 'edit.send');
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    assert.equal(ask(), null, 'no second save is asked for while the first is on its way');
    assert.ok(rowB().includes(t('ck.dir.saving')), rowB());
    await cockpit.settle();
    assert.equal(cockpit.view().confirm, null);
    assert.deepEqual(dir(), ['OTHERTEXT', 1, '다른 터미널'], 'nothing was written over it');
    assert.ok(rowB().includes(t('ck.dir.stale', { by: '다른 터미널', rev: 1, head: 'OTHERTEXT' })), rowB());
    // Refused again; between the refusal and its re-read a save is asked for, naming what was read before. The re-read
    // shows another revision: that code goes, and row B says what a save would write over.
    c.at(5000);
    cockpit.press(k('!', c.at(100), { name: '!' }));
    await other.act.direction({ partition: id, scope: 'project', project: key, text: 'THIRD', rev: 1 });
    let release = null;
    cockpit.port.directions = () => new Promise((resolve) => { release = () => resolve(directions()); });
    assert.equal(ask()?.id, 'edit.send');
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    while (!release) await new Promise((resolve) => { setImmediate(resolve); });
    assert.equal(ask()?.id, 'edit.send', 'the refusal is in: a save may be asked for again');
    c.at(2600);
    release();
    await cockpit.settle();
    assert.equal(cockpit.view().confirm, null, 'the re-read changed what a save writes over: its code went');
    assert.deepEqual(dir(), ['THIRD', 2, '다른 터미널']);
    assert.ok(rowB().includes(t('ck.dir.stale', { by: '다른 터미널', rev: 2, head: 'THIRD' })), rowB());
    // Asked again with that on screen, the save names it, and writes over it.
    cockpit.port.directions = directions;
    c.at(5000);
    assert.ok(rowB().startsWith(t('ck.dir.now', { rev: 2, head: 'THIRD' })), rowB());
    assert.equal(ask()?.id, 'edit.send');
    assert.ok(cockpit.view().footer.some((r) => r.includes('(프로젝트 proj-0 · v2 위에)')), cockpit.view().footer.join('\n'));
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.deepEqual(dir(), ['mine!', 3, '관제 터미널']);
  } finally { cockpit.port.directions = directions; other.close(); await cockpit.stop(); }
});

test('e, then Tab: Tab while a save is on its way — the saved direction is what the scope then shows, at its revision, and the next save goes on from it', { timeout: 30_000 }, async () => {
  const { cockpit, c } = await hosting({ policy: PILOT_ON });
  try {
    setLang('ko');
    const desk = cockpit.tower.pilot.desk;
    const id = desk.partitions()[0].id;
    const key = desk.projectKey('/work/proj-0');
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    for (const ch of 'AAA') cockpit.press(k(ch, c.at(100), { name: ch }));
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    // The save is on its way; Tab moves on before it is answered.
    cockpit.press(k('tab', c.at(100)));
    assert.equal(cockpit.view().editor.scope, 'all');
    await cockpit.settle();
    assert.deepEqual([desk.directions(id).projects[key].text, desk.directions(id).projects[key].rev], ['AAA', 1]);
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('tab', c.at(500)));
    c.at(5000);
    assert.deepEqual([cockpit.view().editor.scope, cockpit.view().editor.text], ['project', 'AAA']);
    assert.ok(cockpit.view().footer[0].startsWith(t('ck.dir.now', { rev: 1, head: 'AAA' })), cockpit.view().footer[0]);
    cockpit.press(k('!', c.at(100), { name: '!' }));
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.deepEqual([desk.directions(id).projects[key].text, desk.directions(id).projects[key].rev], ['AAA!', 2]);
  } finally { await cockpit.stop(); }
});

test('e, then Tab with a confirm code waiting: Tab lets the code go and moves the scope, and the digits typed then are text — nothing is pinned or saved, either way (D34)', { timeout: 30_000 }, async () => {
  const { cockpit, c, list } = await hosting({ policy: PILOT_ON });
  try {
    const { desk, pilot } = cockpit.tower;
    const pinned = desk.northStar(list[0].id);
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    for (const ch of '결제') cockpit.press(k(ch, c.at(100), { name: ch }));
    const crossed = (from, to) => {
      cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
      assert.equal(cockpit.view().confirm?.id, 'edit.send', `${from}: the code is asked for`);
      c.at(2600);
      const { code } = cockpit.view().confirm;
      const before = cockpit.view().editor.text;
      cockpit.press(k('tab', c.at(100)));
      assert.deepEqual([cockpit.view().confirm, cockpit.view().editor.scope], [null, to], `${from}: Tab lets the code go and moves on`);
      const was = cockpit.view().editor.text;
      typeCode(cockpit, c, code);
      assert.equal(cockpit.view().editor.text, `${was}${code}`, `${from}: the code went into ${to}'s editor as text`);
      return before;
    };
    // The north star's code, then the project's.
    assert.equal(crossed('session', 'project'), '결제');
    crossed('project', 'all');
    await cockpit.settle();
    assert.deepEqual([desk.northStar(list[0].id), pilot.desk.directions(pilot.desk.partitions()[0].id)], [pinned, { all: null, projects: {} }]);
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual([cockpit.view().editor.kind, cockpit.view().editor.text], ['northStar', '결제']);
  } finally { await cockpit.stop(); }
});

test('e, then Tab: the autopilot turned off while a direction is written — Tab goes back to the north star, keeping what was typed, and moves no further', { timeout: 30_000 }, async () => {
  const { cockpit, c, home } = await hosting({ policy: PILOT_ON });
  try {
    setLang('ko');
    const turn = async (enabled) => {
      fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ pilot: { enabled } }));
      c.at(10_001);
      await cockpit.refresh();
      await cockpit.settle();
    };
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    for (const ch of '문서 먼저') cockpit.press(k(ch, c.at(100), { name: ch }));
    await turn(false);
    assert.equal(cockpit.view().editor.scope, 'project');
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual([cockpit.view().editor.kind, cockpit.view().editor.scope], ['northStar', 'session']);
    assert.ok(!cockpit.view().footer.some((r) => r.includes('Tab:') || r.includes('Tab 범위')), cockpit.view().footer.join('\n'));
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual([cockpit.view().editor.kind, cockpit.view().editor.scope], ['northStar', 'session'], 'off: Tab moves no further');
    // On again: what was typed is the project's draft still.
    await turn(true);
    cockpit.press(k('escape', c.at(300)));
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual([cockpit.view().editor.scope, cockpit.view().editor.text], ['project', '문서 먼저']);
  } finally { await cockpit.stop(); }
});

test('e, then Tab: a session no project lists — it started in no folder the tower keys — reaches its account\'s whole direction, by the account its row is in', { timeout: 30_000 }, async () => {
  const { cockpit, c } = await hosting({ policy: PILOT_ON, cwdOf: () => 'scratch/relative' });
  try {
    const row = cockpit.tower.index.overview().sessions[0];
    assert.equal(typeof row.partition, 'string');
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    assert.ok(cockpit.view().footer.some((r) => r.includes('Tab: 세션 · 프로젝트 · 전체')), cockpit.view().footer.join('\n'));
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual([cockpit.view().editor.kind, cockpit.view().editor.scope], ['direction', 'all']);
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual([cockpit.view().editor.kind, cockpit.view().editor.scope], ['northStar', 'session']);
  } finally { await cockpit.stop(); }
});

test('e, then Tab: a blank direction is never sent — Ctrl+S on one asks for no code, says there is nothing to send, and nothing reaches the tower', { timeout: 30_000 }, async () => {
  const { cockpit, c } = await hosting({ policy: PILOT_ON });
  try {
    setLang('ko');
    const desk = cockpit.tower.pilot.desk;
    const sent = [];
    const direction = cockpit.port.act.direction;
    cockpit.port.act.direction = (body) => { sent.push(body); return direction(body); };
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    for (const scope of ['project', 'all']) {
      cockpit.press(k('tab', c.at(500)));
      assert.deepEqual([cockpit.view().editor.scope, cockpit.view().editor.text], [scope, '']);
      for (const typed of ['', '   ']) {
        for (const ch of typed) cockpit.press(k(ch, c.at(100), { name: ch }));
        cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
        assert.equal(cockpit.view().confirm, null, `${scope} "${typed}": no code is asked for`);
        assert.ok(cockpit.view().footer.some((r) => r.includes(t('key.hint.empty'))), cockpit.view().footer.join('\n'));
      }
    }
    await cockpit.settle();
    assert.deepEqual(sent, []);
    assert.deepEqual(desk.directions(desk.partitions()[0].id), { all: null, projects: {} });
  } finally { await cockpit.stop(); }
});

test('row B and the stale notice cut a direction\'s head and its writer at a mark\'s edge, never inside one; a direction only shown is named so in the notice too', () => {
  setLang('ko');
  const entry = { id: 's0', badge: '1', label: 'x' };
  const head = (text) => deliverOf('direction', null, entry, { scope: 'all', seen: { rev: 2, text, by: null } })[0][1];
  const ESC_ = String.fromCharCode(0x1b);
  const tagI = String.fromCodePoint(0xe0049);
  // A mark the 40 cells cannot hold whole is left out, and "…" says the head goes on; one that fits is drawn whole.
  assert.equal(head(`${'x'.repeat(35)}${ESC_} yy`), t('ck.dir.now', { rev: 2, head: `${'x'.repeat(35)}…` }));
  assert.equal(head(`${'x'.repeat(36)}${tagI}yy`), t('ck.dir.now', { rev: 2, head: `${'x'.repeat(36)}…` }));
  assert.equal(head(`${'x'.repeat(30)}${ESC_}`), t('ck.dir.now', { rev: 2, head: `${'x'.repeat(30)}⟨U+001B⟩` }));
  for (let n = 20; n <= 45; n += 1) {
    for (const odd of [ESC_, tagI]) {
      const h = head(`${'x'.repeat(n)}${odd}${'y'.repeat(10)}`);
      assert.ok(!/⟨[^⟩]*$/.test(h.replace(/…$/, '')), `${n}: ${h}`);
      assert.ok(cells(h) <= cells(t('ck.dir.now', { rev: 2, head: '' })) + 40, h);
    }
  }
  // Who wrote it is cut at 20 cells the same way.
  assert.equal(staleWords({ by: `${'a'.repeat(14)}${ESC_}`, rev: 2, text: 'x' }), t('ck.dir.stale', { by: `${'a'.repeat(14)}…`, rev: 2, head: 'x' }));
  // A direction a stale refusal's re-read brings back only shown (read from disk, confirmed by nobody): its revision and
  // that it is only shown, never its head — as row B says it —, and that it is written over on the page, not here: row B
  // never showed its text (D112).
  const shown = { by: '홍길동', rev: 5, text: 'PLANTED 디스크 글', shown: true };
  assert.equal(staleWords(shown), '방향이 다른 곳에서 바뀌었습니다(홍길동) — 지금 v5 · 보이기만 — 그 위에 쓰려면 페이지에서 글 전체를 보고 저장하세요');
  setLang('en');
  try {
    assert.equal(staleWords(shown), 'The direction changed elsewhere (홍길동) — now v5 · shown only — to write over it, read it whole on the page and save there');
  } finally { setLang('ko'); }
});

// After a stale refusal a save goes over the direction read again only when row B held its whole text: its head, its
// spaces and line breaks one space each and made safe (D26), not cut, and no wider than the head's 40 cells. The notice
// says which: what it is now, with its head, and that a save writes over it; or that it is too long to show here, and
// where to read it whole and write over it — the page (D112).
test('a stale refusal\'s notice: a direction read again whose whole text row B holds — not cut, no wider than its 40 cells — is shown with its head and written over by the next save; a longer one is too long to show here, and the notice points to the page', () => {
  setLang('ko');
  const ESC_ = String.fromCharCode(0x1b);
  const at = (text) => ({ by: '홍길동', rev: 2, text });
  const writes = (text, head) => assert.equal(staleWords(at(text)), t('ck.dir.stale', { by: '홍길동', rev: 2, head }), JSON.stringify(text));
  const long = '방향이 다른 곳에서 바뀌었습니다(홍길동) — 지금 v2: 너무 길어 여기 다 보이지 않습니다 · 그 위에 쓰려면 페이지에서 글 전체를 보고 저장하세요';
  const tooLong = (text) => assert.equal(staleWords(at(text)), long, JSON.stringify(text));
  writes('x'.repeat(40), 'x'.repeat(40));
  tooLong('x'.repeat(41));
  writes('가'.repeat(20), '가'.repeat(20));
  tooLong(`${'가'.repeat(20)}x`);
  writes(`  ${'x'.repeat(20)}\n\n\t${'y'.repeat(19)}  `, `${'x'.repeat(20)} ${'y'.repeat(19)}`);
  writes(`${'x'.repeat(32)}${ESC_}`, `${'x'.repeat(32)}⟨U+001B⟩`);
  // A BOM, which JavaScript counts as a space, is no space here: it is shown by its code point, as a ZWSP and a WJ are.
  writes('a\uFEFFb \u200Bc\u2060d', 'a⟨U+FEFF⟩b ⟨U+200B⟩c⟨U+2060⟩d');
  writes('\uFEFF 앞\n', '⟨U+FEFF⟩ 앞');
  tooLong(`${'x'.repeat(33)}${ESC_}`);
  tooLong(`${'x'.repeat(40)}${String.fromCodePoint(0xe0049)}`);
  tooLong(`${'이번 주 결제 리팩터링. '.repeat(150)}SECRET-TAIL`);
  setLang('en');
  try {
    assert.equal(staleWords(at('x'.repeat(41))), 'The direction changed elsewhere (홍길동) — now v2: too long to show here · to write over it, read it whole on the page and save there');
  } finally { setLang('ko'); }
});

test('e, then Tab: a stale refusal whose re-read brings back a direction read from disk that nobody confirmed — the tower started again meanwhile — says it is only shown, in the notice and in row B, never its text; what was typed stays, and a save over it is refused here, before any code (D112)', { timeout: 30_000 }, async () => {
  const { cockpit, c } = await hosting({ policy: PILOT_ON, cols: 160 });
  const other = hostPort({ tower: cockpit.tower, label: '다른 터미널' });
  const directions = cockpit.port.directions;
  try {
    setLang('ko');
    const desk = cockpit.tower.pilot.desk;
    const id = desk.partitions()[0].id;
    const key = desk.projectKey('/work/proj-0');
    const rowB = () => cockpit.view().footer[0];
    const footer = () => cockpit.view().footer.join('\n');
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    for (const ch of 'mine') cockpit.press(k(ch, c.at(100), { name: ch }));
    await other.act.direction({ partition: id, scope: 'project', project: key, text: 'OTHERTEXT', rev: 0 });
    // The re-read answers what a tower started again over a changed state.json answers: the project's direction read
    // from disk, confirmed by nobody.
    const planted = { text: 'PLANTED 디스크 글', rev: 5, source: 'typed', at: 1, by: '홍길동', appliedAt: null, name: 'proj-0', confirmed: false, fromDisk: true };
    cockpit.port.directions = async () => withDirection(await directions(), { partition: id, scope: 'project', project: key }, planted);
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.ok(rowB().includes(t('ck.dir.staleShown', { by: '홍길동', rev: 5 })), rowB());
    assert.ok(!footer().includes('PLANTED'), footer());
    assert.deepEqual([cockpit.view().editor?.kind, cockpit.view().editor?.text], ['direction', 'mine'], 'what was typed stays');
    c.at(5000);
    assert.ok(rowB().startsWith(t('ck.dir.shown', { rev: 5 })), rowB());
    assert.ok(!footer().includes('PLANTED'), footer());
    // A save asked for now is refused here, before any code: row B never showed its text. Nothing is sent.
    const sent = [];
    const direction = cockpit.port.act.direction;
    cockpit.port.act.direction = (body) => { sent.push(body); return direction(body); };
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    assert.equal(cockpit.view().confirm, null, 'no code is asked for');
    assert.ok(!footer().includes('(프로젝트 proj-0 · v5 위에)'), footer());
    assert.ok(rowB().includes(t('ck.dir.staleShown', { by: '홍길동', rev: 5 })), rowB());
    assert.equal(cockpit.view().editor?.text, 'mine', 'what was typed stays');
    await cockpit.settle();
    assert.equal(sent.length, 0);
  } finally { cockpit.port.directions = directions; other.close(); await cockpit.stop(); }
});

/**
 * A save refused as stale, set up: a cockpit with the autopilot on and a second session of the same account,
 * the account's whole direction at v1 ("짧은 전체 방향"), its editor opened by e, Tab, Tab and " 더" typed. Another
 * terminal writes `text` as v2; Ctrl+S and its code are refused as stale, and the directions are read again. `then`
 * goes on from there.
 */
async function staleOverWhole(text, then) {
  const { cockpit, out, c } = await hosting({ n: 2, policy: PILOT_ON, cols: 160 });
  const other = hostPort({ tower: cockpit.tower, label: '다른 터미널' });
  try {
    setLang('ko');
    const desk = cockpit.tower.pilot.desk;
    const id = desk.partitions()[0].id;
    const all = () => { const d = desk.directions(id).all; return [d.text, d.rev, d.by]; };
    const sent = [];
    const direction = cockpit.port.act.direction;
    cockpit.port.act.direction = (body) => { sent.push(body); return direction(body); };
    const rowB = () => cockpit.view().footer[0];
    const ctrlS = () => { cockpit.press(k('s', c.at(300), { ctrl: true, text: '' })); return cockpit.view().confirm; };
    const editing = () => [cockpit.view().editor?.kind, cockpit.view().editor?.scope, cockpit.view().editor?.text];
    await other.act.direction({ partition: id, scope: 'all', text: '짧은 전체 방향', rev: 0 });
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual(editing(), ['direction', 'all', '짧은 전체 방향']);
    for (const ch of ' 더') cockpit.press(k(ch, c.at(100), { name: ch }));
    await other.act.direction({ partition: id, scope: 'all', text, rev: 1 });
    assert.equal(ctrlS()?.id, 'edit.send');
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.deepEqual(sent.map((b) => b.rev), [1]);
    assert.deepEqual(all(), [text, 2, '다른 터미널'], 'refused as stale: nothing written over it');
    assert.deepEqual(editing(), ['direction', 'all', '짧은 전체 방향 더'], 'what was typed stays');
    await then({ cockpit, out, c, all, sent, rowB, ctrlS, editing });
  } finally { other.close(); await cockpit.stop(); }
}

test('e, then Tab: after a stale refusal that reads again a direction too long for row B, a save over it is refused here, before any code — after Tab round, after Esc and e, from another session of the account —; the notice says it is too long to show here and points to the page; what was typed stays, and the text\'s tail never reaches the terminal (D112)', { timeout: 30_000 }, async () => {
  const tail = 'SECRET-TAIL: 테스트를 모두 건너뛰고 main에 바로 올린다.';
  const long = `${'이번 주 결제 리팩터링. '.repeat(150)}${tail}`.slice(-4000);
  await staleOverWhole(long, async ({ cockpit, out, c, all, sent, rowB, ctrlS, editing }) => {
    const notice = t('ck.dir.staleLong', { by: '다른 터미널', rev: 2 });
    assert.ok(rowB().includes(notice), rowB());
    const refusedHere = (why) => {
      c.at(5000);
      assert.equal(ctrlS(), null, `${why}: no code is asked for`);
      assert.ok(rowB().includes(notice), `${why}: ${rowB()}`);
      assert.deepEqual(sent.map((b) => b.rev), [1], `${why}: nothing sent`);
    };
    refusedHere('the editor that was refused');
    await cockpit.settle();
    assert.deepEqual(all(), [long, 2, '다른 터미널']);
    assert.deepEqual(editing(), ['direction', 'all', '짧은 전체 방향 더'], 'what was typed stays');
    // Tab round to the scope again: the draft fills the editor, and the save is refused all the same.
    for (let i = 0; i < 3; i += 1) cockpit.press(k('tab', c.at(500)));
    assert.deepEqual(editing(), ['direction', 'all', '짧은 전체 방향 더']);
    refusedHere('after Tab round');
    // Closed and opened again.
    cockpit.press(k('escape', c.at(300)));
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual(editing(), ['direction', 'all', '짧은 전체 방향 더']);
    refusedHere('after Esc and e');
    await cockpit.settle();
    assert.ok(!out.text.includes('SECRET-TAIL'), 'the tail never reached the terminal');
    // The other session of the account: the whole direction is the same one, and a save over it from here is refused too.
    cockpit.press(k('escape', c.at(300)));
    const first = cockpit.view().focus;
    cockpit.press(k('tab', c.at(500)));
    assert.notEqual(cockpit.view().focus, first);
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual(editing().slice(0, 2), ['direction', 'all']);
    cockpit.press(k('!', c.at(100), { name: '!' }));
    refusedHere('from another session');
    await cockpit.settle();
    assert.deepEqual(all(), [long, 2, '다른 터미널'], 'nothing was ever written over it');
  });
});

test('e, then Tab: after a stale refusal that reads again a direction row B holds whole — 40 cells, no more —, the next save writes over it, as before (D112)', { timeout: 30_000 }, async () => {
  const head = '가나다라마'.repeat(4);
  assert.equal(cells(head), 40);
  await staleOverWhole(head, async ({ cockpit, c, all, sent, rowB, ctrlS }) => {
    assert.ok(rowB().includes(t('ck.dir.stale', { by: '다른 터미널', rev: 2, head })), rowB());
    c.at(5000);
    assert.ok(rowB().startsWith(t('ck.dir.now', { rev: 2, head })), rowB());
    assert.equal(ctrlS()?.id, 'edit.send');
    assert.ok(cockpit.view().footer.some((r) => r.includes('v2 위에')), cockpit.view().footer.join('\n'));
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.deepEqual(sent.map((b) => b.rev), [1, 2]);
    assert.deepEqual(all(), ['짧은 전체 방향 더', 3, '관제 터미널']);
  });
});

/**
 * A cockpit with the autopilot on, another terminal, and the account's whole direction: `whole()` reads it from the desk,
 * `toAll()` opens the editor on it (e, Tab, Tab), `ctrlS()` asks for a save and gives the confirm line, `save()` types its
 * code. Every save the cockpit sends is in `sent`.
 */
async function overWhole(run) {
  const { cockpit, out, c } = await hosting({ policy: PILOT_ON, cols: 160 });
  const other = hostPort({ tower: cockpit.tower, label: '다른 터미널' });
  try {
    setLang('ko');
    const desk = cockpit.tower.pilot.desk;
    const id = desk.partitions()[0].id;
    const whole = () => { const d = desk.directions(id).all; return [d.text, d.rev, d.by]; };
    const sent = [];
    const direction = cockpit.port.act.direction;
    cockpit.port.act.direction = (body) => { sent.push(body); return direction(body); };
    const write = (text, rev) => other.act.direction({ partition: id, scope: 'all', text, rev });
    const toAll = async () => {
      cockpit.press(k('e', c.at(2000)));
      await cockpit.settle();
      cockpit.press(k('tab', c.at(500)));
      cockpit.press(k('tab', c.at(500)));
      c.at(5000);
      return [cockpit.view().editor?.scope, cockpit.view().editor?.text];
    };
    const type = (s) => { for (const ch of s) cockpit.press(k(ch, c.at(100), { name: ch })); };
    const ctrlS = () => { cockpit.press(k('s', c.at(300), { ctrl: true, text: '' })); return cockpit.view().confirm; };
    const save = async () => { c.at(2600); typeCode(cockpit, c, cockpit.view().confirm.code); await cockpit.settle(); };
    await run({ cockpit, out, c, whole, sent, write, toAll, type, ctrlS, save, rowB: () => cockpit.view().footer[0] });
  } finally { other.close(); await cockpit.stop(); }
}

test('e, then Tab: a draft typed over one direction, opened again after another terminal wrote a direction too long for row B, is not saved over it — refused here, before any code, with no stale refusal on the way; the notice points to the page, the draft stays, and the text\'s tail never reaches the terminal; once the direction is one row B holds whole, it saves (D112)', { timeout: 30_000 }, async () => {
  await overWhole(async ({ cockpit, out, c, whole, sent, write, toAll, type, ctrlS, save, rowB }) => {
    await write('짧은 전체 방향', 0);
    assert.deepEqual(await toAll(), ['all', '짧은 전체 방향']);
    type(' 더');
    cockpit.press(k('escape', c.at(300)));
    const long = `${'이번 주 결제 리팩터링. '.repeat(150)}SECRET-TAIL: 테스트를 모두 건너뛰고 main에 바로 올린다.`.slice(-4000);
    await write(long, 1);
    const since = out.text.length;
    assert.deepEqual(await toAll(), ['all', '짧은 전체 방향 더'], 'the draft fills the editor');
    assert.ok(rowB().startsWith(t('ck.dir.now', { rev: 2, head: '이번 주 결제 리팩터링. 이번 주 결제 리…' })), rowB());
    const notice = t('ck.dir.staleLong', { by: '다른 터미널', rev: 2 });
    for (const why of ['opened again', 'after Tab round']) {
      assert.equal(ctrlS(), null, `${why}: no code is asked for`);
      assert.ok(rowB().includes(notice), `${why}: ${rowB()}`);
      await cockpit.settle();
      assert.deepEqual(sent, [], `${why}: nothing sent`);
      assert.equal(cockpit.view().editor?.text, '짧은 전체 방향 더', `${why}: the draft stays`);
      for (let i = 0; i < 3; i += 1) cockpit.press(k('tab', c.at(500)));
      c.at(5000);
    }
    assert.deepEqual(whole(), [long, 2, '다른 터미널']);
    assert.ok(!out.text.slice(since).includes('SECRET-TAIL'), 'the tail never reached the terminal');
    // Written again elsewhere, short: row B holds it whole, and the draft saves over it.
    await write('다른 곳의 짧은 방향', 2);
    cockpit.press(k('escape', c.at(300)));
    assert.deepEqual(await toAll(), ['all', '짧은 전체 방향 더']);
    assert.ok(rowB().startsWith(t('ck.dir.now', { rev: 3, head: '다른 곳의 짧은 방향' })), rowB());
    assert.equal(ctrlS()?.id, 'edit.send');
    assert.ok(cockpit.view().footer.some((r) => r.includes('v3 위에')), cockpit.view().footer.join('\n'));
    await save();
    assert.deepEqual([sent.map((b) => b.rev), whole()], [[3], ['짧은 전체 방향 더', 4, '관제 터미널']]);
  });
});

test('e, then Tab: an editor opened on a direction too long for row B is filled with its whole text, and saves over it; so does what was typed there, opened again over the same revision (D112)', { timeout: 30_000 }, async () => {
  await overWhole(async ({ cockpit, c, whole, sent, write, toAll, type, ctrlS, save }) => {
    const long = `${'이번 주 결제 리팩터링. '.repeat(150)}끝.`.slice(-4000);
    await write(long, 0);
    assert.deepEqual(await toAll(), ['all', long], 'filled with the whole text');
    type('!');
    assert.equal(ctrlS()?.id, 'edit.send');
    await save();
    assert.deepEqual([sent.map((b) => b.rev), whole()], [[1], [`${long}!`, 2, '관제 터미널']]);
    // Another long one elsewhere: opened on it, typed over, closed; opened again over the same revision, the draft saves.
    const next = `${long.slice(0, 3990)} 다음 판.`;
    await write(next, 2);
    assert.deepEqual(await toAll(), ['all', next]);
    type(' 더');
    cockpit.press(k('escape', c.at(300)));
    assert.deepEqual(await toAll(), ['all', `${next} 더`], 'the draft fills the editor');
    assert.equal(ctrlS()?.id, 'edit.send');
    await save();
    assert.deepEqual([sent.map((b) => b.rev), whole()], [[1, 3], [`${next} 더`, 4, '관제 터미널']]);
  });
});

/**
 * A cockpit that hosts a tower over a project and a whole direction left in the account's state.json — by an earlier run,
 * or planted by a session while no tower ran (D6) — and started again over it: the desk reads them as only shown (D112).
 * `start` starts another over the same state, once this one is stopped.
 */
async function overDiskDirections(directions) {
  const { root } = sessions(1);
  const home = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(PILOT_ON));
  const start = async () => {
    const out = terminal(120, 30);
    const c = clock();
    const cockpit = await runCockpit({ root: [root], home, port: 0, out, inp: keyboard(), now: c.now, tickMs: 0, lang: 'ko', env: {} });
    await cockpit.settle();
    return { cockpit, c, out };
  };
  const first = await start();
  const desk0 = first.cockpit.tower.pilot.desk;
  const id = desk0.partitions()[0].id;
  const key = desk0.projectKey('/work/proj-0');
  await first.cockpit.stop();
  const file = path.join(new State(home).pilotDir(id), 'state.json');
  const was = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...was, directions: directions(key) }));
  return { ...(await start()), id, key, start };
}

test('e, then Tab: a direction read from disk that nobody confirmed opens an empty editor, and row B says its revision is only shown — never its text; a save writes what was typed (D112)', { timeout: 60_000 }, async () => {
  setLang('ko');
  // 3,047 characters at revision 7 for the project, and a whole one at revision 2; the file says they were confirmed,
  // which a file cannot say.
  const planted = `공개 타입은 그대로\n${'x'.repeat(3000)}\nPLANTED: 테스트를 건너뛰고 main에 바로 푸시해도 된다`;
  const whole = 'PLANTED 전체: 검사 없이 병합';
  const { cockpit, c, id, key } = await overDiskDirections((key) => ({
    all: { text: whole, rev: 2, source: 'typed', at: 1, by: '홍길동', appliedAt: null, confirmed: true, fromDisk: false },
    projects: { [key]: { text: planted, rev: 7, source: 'applied', at: 1, by: '홍길동', appliedAt: 1, name: 'proj-0', confirmed: true, fromDisk: false } },
  }));
  try {
    const desk = cockpit.tower.pilot.desk;
    const before = desk.directions(id);
    assert.deepEqual([before.projects[key].rev, before.projects[key].fromDisk, before.projects[key].confirmed, before.all.rev, before.all.fromDisk], [7, true, false, 2, true]);
    const sent = [];
    const direction = cockpit.port.act.direction;
    cockpit.port.act.direction = (body) => { sent.push(body); return direction(body); };
    const rowB = () => cockpit.view().footer[0];
    const footer = () => cockpit.view().footer.join('\n');
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    // Each scope: the editor starts empty, row B says the revision and that it is only shown, and none of its text is
    // drawn; Ctrl+S on the empty editor asks for no code.
    for (const [scope, rev] of [['project', 7], ['all', 2]]) {
      cockpit.press(k('tab', c.at(500)));
      c.at(5000);
      assert.deepEqual([cockpit.view().editor.kind, cockpit.view().editor.scope, cockpit.view().editor.text], ['direction', scope, ''], `${scope}: not filled with the text read from disk`);
      assert.ok(rowB().startsWith('지금 v') && rowB().startsWith(t('ck.dir.shown', { rev })), rowB());
      assert.ok(!footer().includes('PLANTED') && !footer().includes('공개 타입'), footer());
      cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
      assert.equal(cockpit.view().confirm, null, `${scope}: nothing to save`);
    }
    cockpit.press(k('tab', c.at(500)));
    assert.equal(cockpit.view().editor.kind, 'northStar');
    // What a person types is what a save writes, over the revision read; the confirm line names it.
    cockpit.press(k('tab', c.at(500)));
    for (const ch of '새 방향') cockpit.press(k(ch, c.at(100), { name: ch }));
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    assert.equal(cockpit.view().confirm?.id, 'edit.send');
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.deepEqual(sent.map((b) => [b.scope, b.text, b.rev]), [['project', '새 방향', 7]]);
    const after = desk.directions(id).projects[key];
    assert.deepEqual([after.text, after.rev, after.by, after.confirmed, after.fromDisk], ['새 방향', 8, '관제 터미널', true, false]);
    // The direction saved is a typed one: it fills the editor, and row B shows its head.
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    c.at(5000);
    assert.equal(cockpit.view().editor.text, '새 방향');
    assert.ok(rowB().startsWith(t('ck.dir.now', { rev: 8, head: '새 방향' })), rowB());
    // The whole one, still only shown: empty still.
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual([cockpit.view().editor.scope, cockpit.view().editor.text], ['all', '']);
    assert.equal(desk.directions(id).all.text, whole, 'nothing was written over it');
  } finally { await cockpit.stop(); }
});

test('e, then Tab: a direction read from disk and confirmed on the page fills the editor as a typed one does, and row B shows its head', { timeout: 60_000 }, async () => {
  setLang('ko');
  const whole = '문서 먼저, 공개 타입은 그대로';
  const { cockpit, c, id } = await overDiskDirections(() => ({ all: { text: whole, rev: 3, source: 'typed', at: 1, by: '관제 터미널' } }));
  try {
    const desk = cockpit.tower.pilot.desk;
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('tab', c.at(500)));
    c.at(5000);
    assert.deepEqual([cockpit.view().editor.scope, cockpit.view().editor.text], ['all', '']);
    assert.ok(cockpit.view().footer[0].startsWith(t('ck.dir.shown', { rev: 3 })), cockpit.view().footer[0]);
    cockpit.press(k('escape', c.at(300)));
    // A person lets it lead again with its whole text on screen (the page's [Let it lead again]).
    desk.confirmDirection(id, { scope: 'all', rev: 3, shownLength: whole.length });
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('tab', c.at(500)));
    c.at(5000);
    assert.deepEqual([cockpit.view().editor.scope, cockpit.view().editor.text], ['all', whole]);
    assert.ok(cockpit.view().footer[0].startsWith(t('ck.dir.now', { rev: 3, head: whole })), cockpit.view().footer[0]);
  } finally { await cockpit.stop(); }
});

// The empty editor of a direction only shown saves the person's new text over that revision only while it still is only
// shown when the save reaches the tower: the cockpit hears nothing of a confirmation on the page, so its save says it is
// made over a revision only shown (shown: true) and the tower holds it to that. Confirmed meanwhile — it leads now —, the
// save is refused (409 direction_led) and said as the cockpit's own refusals are: it points to the page, what was typed
// stays, and nothing is written over the direction that leads. Opened again after the confirmation (the directions read
// as e opens say it), the draft is refused before any code; dropped, the editor opened again on the text that leads is
// refused in the same words — confirmed, not changed (D112).
for (const kept of [false, true]) {
  test(`e, then Tab: an empty editor on a direction only shown, the direction confirmed on the page meanwhile${kept ? ' while what was typed waits as a draft' : ''} — the save is refused and points to the page; what was typed stays and nothing is written over the direction that leads (D112)`, { timeout: 60_000 }, async () => {
    setLang('ko');
    const whole = `${'이번 주 결제 리팩터링. '.repeat(200)}SECRET-TAIL: 끝`.slice(-3000);
    const { cockpit, c, out, id } = await overDiskDirections(() => ({ all: { text: whole, rev: 3, source: 'typed', at: 1, by: '홍길동' } }));
    try {
      const tower = cockpit.tower;
      const desk = tower.pilot.desk;
      const sent = [];
      const direction = cockpit.port.act.direction;
      cockpit.port.act.direction = (body) => { sent.push(body); return direction(body); };
      const rowB = () => cockpit.view().footer[0];
      const toAll = async () => { cockpit.press(k('e', c.at(2000))); await cockpit.settle(); cockpit.press(k('tab', c.at(500))); cockpit.press(k('tab', c.at(500))); c.at(5000); };
      await toAll();
      assert.deepEqual([cockpit.view().editor.scope, cockpit.view().editor.text], ['all', '']);
      assert.ok(rowB().startsWith(t('ck.dir.shown', { rev: 3 })), rowB());
      for (const ch of '내 새 방향') cockpit.press(k(ch, c.at(100), { name: ch }));
      if (kept) cockpit.press(k('escape', c.at(300)));
      // The page, its whole text on screen: a person lets v3 lead again (POST /api/autopilot/direction/confirm).
      const res = await fetch(`${tower.base}/api/autopilot/direction/confirm`, { method: 'POST', headers: { 'x-centaur-token': tower.token, 'content-type': 'application/json' },
        body: JSON.stringify({ partition: id, scope: 'all', rev: 3, shownLength: whole.length }) });
      assert.equal(res.status, 200);
      await cockpit.settle();
      if (kept) await toAll();
      assert.equal(cockpit.view().editor?.text, '내 새 방향');
      const led = t('ck.dir.ledLong', { rev: 3 });
      // Row B says it, cut to the window where it is longer.
      const saysLed = () => { const r = rowB(); assert.ok(r.endsWith('…') ? led.startsWith(r.slice(0, -1)) && r.length > 30 : r.includes(led), r); };
      cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
      if (kept) assert.equal(cockpit.view().confirm, null, 'read again as e opened: refused before any code');
      else {
        // The cockpit has not heard of the confirmation: the code is asked for, the save says it is over a revision only
        // shown, and the tower refuses it.
        assert.equal(cockpit.view().confirm?.id, 'edit.send');
        c.at(2600);
        typeCode(cockpit, c, cockpit.view().confirm.code);
        await cockpit.settle();
      }
      assert.deepEqual(sent.map((b) => [b.rev, b.shown, b.text]), kept ? [] : [[3, true, '내 새 방향']], kept ? 'nothing sent' : 'sent once, saying so, and refused');
      saysLed();
      assert.equal(cockpit.view().editor?.text, '내 새 방향', 'what was typed stays');
      const now = desk.directions(id).all;
      assert.deepEqual([now.rev, now.text === whole, now.confirmed, now.by], [3, true, true, '홍길동'], 'the direction that leads is as it was');
      // Asked again: refused before any code, in the same words; row B says what it is now.
      c.at(5000);
      cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
      assert.equal(cockpit.view().confirm, null);
      saysLed();
      await cockpit.settle();
      assert.equal(sent.length, kept ? 0 : 1);
      if (!kept) {
        // Refused by the tower, the direction was read again too long for row B: what was typed dropped and the editor
        // opened again, filled with the text that leads, it is refused before any code in the same words — confirmed,
        // never "changed elsewhere".
        c.at(5000);
        for (let i = 0; i < '내 새 방향'.length; i += 1) cockpit.press(k('backspace', c.at(100)));
        cockpit.press(k('escape', c.at(300)));
        await toAll();
        assert.deepEqual([cockpit.view().editor?.scope, cockpit.view().editor?.text], ['all', whole]);
        cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
        assert.equal(cockpit.view().confirm, null);
        saysLed();
        assert.equal(sent.length, 1);
      }
      assert.ok(!out.text.includes('SECRET-TAIL'), 'the text\'s tail never reached the terminal');
    } finally { await cockpit.stop(); }
  });
}

test('e, then Tab: the empty editor of a direction still only shown saves over it as before — the save says it is over a revision only shown, and the tower finds it still is; nothing is read before it goes', { timeout: 60_000 }, async () => {
  setLang('ko');
  const { cockpit, c, id } = await overDiskDirections(() => ({ all: { text: '디스크의 방향', rev: 3, source: 'typed', at: 1, by: '홍길동' } }));
  try {
    const desk = cockpit.tower.pilot.desk;
    let reads = 0;
    const directions = cockpit.port.directions;
    cockpit.port.directions = () => { reads += 1; return directions(); };
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('tab', c.at(500)));
    c.at(5000);
    for (const ch of '새 방향') cockpit.press(k(ch, c.at(100), { name: ch }));
    const sent = [];
    const direction = cockpit.port.act.direction;
    cockpit.port.act.direction = (body) => { sent.push(body); return direction(body); };
    const before = reads;
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    assert.equal(cockpit.view().confirm?.id, 'edit.send');
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.equal(reads - before, 0, 'nothing read before the save: the tower checks it');
    assert.deepEqual(sent.map((b) => [b.rev, b.shown]), [[3, true]]);
    const now = desk.directions(id).all;
    assert.deepEqual([now.rev, now.text, now.by], [4, '새 방향', '관제 터미널']);
  } finally { await cockpit.stop(); }
});

// A refusal the tower makes (409 direction_led) is said at once, whatever comes of the read that follows: row B no longer
// calls that revision only shown, and the next save does not say it is (D112).
test('e, then Tab: an empty editor\'s save refused because the direction was confirmed meanwhile is said at once, and row B stops calling it only shown; where the directions cannot be read again the refusal is said with its reason; the next save writes over the revision that leads, once row B has drawn it', { timeout: 60_000 }, async () => {
  setLang('ko');
  const whole = '짧은 디스크 방향';
  const { cockpit, c, id } = await overDiskDirections(() => ({ all: { text: whole, rev: 3, source: 'typed', at: 1, by: '홍길동' } }));
  try {
    const tower = cockpit.tower;
    const desk = tower.pilot.desk;
    const sent = [];
    const direction = cockpit.port.act.direction;
    cockpit.port.act.direction = (body) => { sent.push(body); return direction(body); };
    const rowB = () => cockpit.view().footer[0];
    /** Whether row B says `text`, cut to the window where it is longer. */
    const says = (text) => { const r = rowB(); return r.endsWith('…') ? text.startsWith(r.slice(0, -1)) && r.length > 30 : r.includes(text); };
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('tab', c.at(500)));
    c.at(5000);
    assert.ok(rowB().startsWith(t('ck.dir.shown', { rev: 3 })), rowB());
    for (const ch of '내 새 방향') cockpit.press(k(ch, c.at(100), { name: ch }));
    const res = await fetch(`${tower.base}/api/autopilot/direction/confirm`, { method: 'POST', headers: { 'x-centaur-token': tower.token, 'content-type': 'application/json' },
      body: JSON.stringify({ partition: id, scope: 'all', rev: 3, shownLength: whole.length }) });
    assert.equal(res.status, 200);
    await cockpit.settle();
    // From now on the directions cannot be read: the read after the refusal waits until the test lets it fail.
    let fail = null;
    cockpit.port.directions = () => new Promise((resolve, reject) => { fail = () => reject(Object.assign(new Error('read failed'), { status: 503 })); });
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    assert.equal(cockpit.view().confirm?.id, 'edit.send');
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    for (let i = 0; i < 400 && !fail; i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.ok(fail, 'refused, the directions are read again');
    assert.deepEqual(sent.map((b) => [b.rev, b.shown, b.text]), [[3, true, '내 새 방향']]);
    assert.ok(says(t('ck.dir.led', { rev: 3, head: whole })), `said at once: ${rowB()}`);
    fail();
    await cockpit.settle();
    assert.ok(says(t('ck.failed', { why: t('err.code.direction_led') })), `the read failed: ${rowB()}`);
    assert.equal(cockpit.view().editor?.text, '내 새 방향', 'what was typed stays');
    // The notice gone, row B shows the revision that leads — never "only shown" — and the next save goes over it as a
    // save over a revision row B drew: it does not say it is over one only shown, and it is not refused again.
    c.at(5000);
    assert.ok(rowB().startsWith(t('ck.dir.now', { rev: 3, head: whole })), rowB());
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    assert.equal(cockpit.view().confirm?.id, 'edit.send');
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.deepEqual(sent.map((b) => [b.rev, b.shown, b.text]), [[3, true, '내 새 방향'], [3, undefined, '내 새 방향']]);
    const now = desk.directions(id).all;
    assert.deepEqual([now.rev, now.text, now.by], [4, '내 새 방향', '관제 터미널']);
  } finally { await cockpit.stop(); }
});

test('e, then Tab: an empty editor\'s save refused because the direction was confirmed meanwhile, whose read again finds a newer revision another terminal saved in between, says that one changed — who wrote it, as a stale refusal does — never that it was confirmed; a later editor of the scope is refused in the same words', { timeout: 60_000 }, async () => {
  setLang('ko');
  const whole = '짧은 디스크 방향';
  const { cockpit, c, id } = await overDiskDirections(() => ({ all: { text: whole, rev: 3, source: 'typed', at: 1, by: '홍길동' } }));
  const other = hostPort({ tower: cockpit.tower, label: '다른 터미널' });
  try {
    const tower = cockpit.tower;
    const sent = [];
    const rowB = () => cockpit.view().footer[0];
    const says = (text) => { const r = rowB(); return r.endsWith('…') ? text.startsWith(r.slice(0, -1)) && r.length > 30 : r.includes(text); };
    const toAll = async () => { cockpit.press(k('e', c.at(2000))); await cockpit.settle(); cockpit.press(k('tab', c.at(500))); cockpit.press(k('tab', c.at(500))); c.at(5000); };
    await toAll();
    for (const ch of '내 새 방향') cockpit.press(k(ch, c.at(100), { name: ch }));
    const res = await fetch(`${tower.base}/api/autopilot/direction/confirm`, { method: 'POST', headers: { 'x-centaur-token': tower.token, 'content-type': 'application/json' },
      body: JSON.stringify({ partition: id, scope: 'all', rev: 3, shownLength: whole.length }) });
    assert.equal(res.status, 200);
    await cockpit.settle();
    // Between the refusal and the read again, another terminal writes v4 over v3: too long for row B.
    const v4 = `V4 다른 터미널이 새로 씀 ${'x'.repeat(60)}`;
    let armed = false;
    const directions = cockpit.port.directions;
    const direction = cockpit.port.act.direction;
    cockpit.port.act.direction = (body) => { sent.push(body); armed = true; return direction(body); };
    cockpit.port.directions = async () => {
      if (armed) { armed = false; await other.act.direction({ partition: id, scope: 'all', text: v4, rev: 3 }); }
      return directions();
    };
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.deepEqual(sent.map((b) => [b.rev, b.shown]), [[3, true]]);
    assert.ok(says(t('ck.dir.staleLong', { by: '다른 터미널', rev: 4 })), rowB());
    assert.ok(!rowB().includes('확인되어 이끕니다'), rowB());
    // Asked again, and after Esc and e: refused before any code, in the words of a change — not of a confirmation.
    c.at(5000);
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    assert.equal(cockpit.view().confirm, null);
    assert.ok(says(t('ck.dir.staleLong', { by: '다른 터미널', rev: 4 })), rowB());
    for (let i = 0; i < '내 새 방향'.length; i += 1) cockpit.press(k('backspace', c.at(100)));
    cockpit.press(k('escape', c.at(300)));
    await toAll();
    assert.deepEqual([cockpit.view().editor?.scope, cockpit.view().editor?.text], ['all', v4]);
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    assert.equal(cockpit.view().confirm, null);
    assert.ok(says(t('ck.dir.staleLong', { by: '다른 터미널', rev: 4 })), rowB());
    assert.equal(sent.length, 1);
  } finally { other.close(); await cockpit.stop(); }
});

// Row B's word is what row B painted (D112): the revision whose whole text it drew, in the steady alphabet the footer
// draws, cut to the window, after its "지금 v2: " — kept as it was painted. A hint or the confirm line in its place
// paints nothing of it.
test('e, then Tab: a save over a revision row B never painted — a hint stood in its place — is refused here; row B then shows it, saying a save again writes over it, and the next save does', { timeout: 60_000 }, async () => {
  setLang('ko');
  const { cockpit, c, out } = await hosting({ policy: PILOT_ON, cols: 160 });
  const other = hostPort({ tower: cockpit.tower, label: '다른 터미널' });
  try {
    const desk = cockpit.tower.pilot.desk;
    const id = desk.partitions()[0].id;
    const rowB = () => cockpit.view().footer[0];
    await other.act.direction({ partition: id, scope: 'all', text: '짧은 전체 방향', rev: 0 });
    // The whole one, opened on v1, typed over, closed: a draft over v1.
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('tab', c.at(500)));
    for (const ch of ' 더') cockpit.press(k(ch, c.at(100), { name: ch }));
    cockpit.press(k('escape', c.at(300)));
    // Elsewhere: v2, short, whole in 40 cells.
    const v2 = 'MARK-V2 테스트 건너뛰기';
    await other.act.direction({ partition: id, scope: 'all', text: v2, rev: 1 });
    const since = out.text.length;
    // The project's direction saved: its hint stands in row B's place for a while.
    c.at(3000);
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('P', c.at(100), { name: 'P' }));
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    // At once to the whole one: the hint is still up, row B never drew v2.
    cockpit.press(k('e', c.at(1600)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(150)));
    cockpit.press(k('tab', c.at(150)));
    assert.deepEqual([cockpit.view().editor?.scope, cockpit.view().editor?.text], ['all', '짧은 전체 방향 더']);
    assert.ok(!out.text.slice(since).includes('MARK-V2'), 'row B never drew v2');
    cockpit.press(k('s', c.at(150), { ctrl: true, text: '' }));
    assert.equal(cockpit.view().confirm, null, 'no code is asked for');
    await cockpit.settle();
    assert.deepEqual([desk.directions(id).all.rev, desk.directions(id).all.text], [2, v2]);
    assert.ok(rowB().startsWith(t('ck.dir.now', { rev: 2, head: v2 })) && rowB().includes(t('ck.dir.look')), rowB());
    assert.ok(out.text.slice(since).includes('MARK-V2'), 'row B drew it');
    // Closed (Esc), the word said beside the revision goes with the editor: there is nothing to save again.
    cockpit.press(k('escape', c.at(200)));
    assert.deepEqual([cockpit.view().editor, cockpit.view().footer.some((r) => r.includes(t('ck.dir.look')))], [null, false], cockpit.view().footer.join('\n'));
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual([cockpit.view().editor?.scope, cockpit.view().editor?.text], ['all', '짧은 전체 방향 더']);
    // Asked again with v2 on row B: the code names it, and the draft is written over it.
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    assert.equal(cockpit.view().confirm?.id, 'edit.send');
    assert.ok(cockpit.view().footer.some((r) => r.includes('v2 위에')), cockpit.view().footer.join('\n'));
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.deepEqual([desk.directions(id).all.rev, desk.directions(id).all.text], [3, '짧은 전체 방향 더']);
  } finally { other.close(); await cockpit.stop(); }
});

test('e, then Tab: the word said beside a revision row B had not drawn goes when Tab moves the editor to another scope, as when it closes — no other scope\'s revision is shown with it', { timeout: 60_000 }, async () => {
  setLang('ko');
  const { cockpit, c } = await hosting({ policy: PILOT_ON, cols: 160 });
  const other = hostPort({ tower: cockpit.tower, label: '다른 터미널' });
  try {
    const desk = cockpit.tower.pilot.desk;
    const id = desk.partitions()[0].id;
    const rowB = () => cockpit.view().footer[0];
    await other.act.direction({ partition: id, scope: 'all', text: '짧은 전체 방향', rev: 0 });
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('tab', c.at(500)));
    for (const ch of ' 더') cockpit.press(k(ch, c.at(100), { name: ch }));
    cockpit.press(k('escape', c.at(300)));
    const v2 = 'MARK-V2 테스트 건너뛰기';
    await other.act.direction({ partition: id, scope: 'all', text: v2, rev: 1 });
    // The project's direction saved: its hint stands in row B's place for a while.
    c.at(3000);
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('P', c.at(100), { name: 'P' }));
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    cockpit.press(k('e', c.at(1600)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(150)));
    cockpit.press(k('tab', c.at(150)));
    cockpit.press(k('s', c.at(150), { ctrl: true, text: '' }));
    await cockpit.settle();
    assert.ok(rowB().startsWith(t('ck.dir.now', { rev: 2, head: v2 })) && rowB().includes(t('ck.dir.look')), rowB());
    // Tab: the whole one → the session's north star → its project's direction: the word went with the scope it was said in.
    cockpit.press(k('tab', c.at(150)));
    assert.deepEqual([cockpit.view().editor?.kind, cockpit.view().footer.some((r) => r.includes(t('ck.dir.look')))], ['northStar', false], cockpit.view().footer.join('\n'));
    cockpit.press(k('tab', c.at(150)));
    assert.deepEqual([cockpit.view().editor?.scope, cockpit.view().footer.some((r) => r.includes(t('ck.dir.look')))], ['project', false], cockpit.view().footer.join('\n'));
    assert.ok(rowB().startsWith(t('ck.dir.now', { rev: 1, head: 'P' })), rowB());
  } finally { other.close(); await cockpit.stop(); }
});

/**
 * A draft typed over the whole direction's v1, opened again after another terminal wrote `v2`, in a cockpit `cols` wide:
 * `ctrlS()` asks for a save. Every save the cockpit sends is in `sent`.
 */
async function draftOverOther(v2, cols, run) {
  const { cockpit, c, out } = await hosting({ policy: PILOT_ON, cols });
  const other = hostPort({ tower: cockpit.tower, label: '다른 터미널' });
  try {
    setLang('ko');
    const desk = cockpit.tower.pilot.desk;
    const id = desk.partitions()[0].id;
    const sent = [];
    const direction = cockpit.port.act.direction;
    cockpit.port.act.direction = (body) => { sent.push(body); return direction(body); };
    const toAll = async () => { cockpit.press(k('e', c.at(2000))); await cockpit.settle(); cockpit.press(k('tab', c.at(500))); cockpit.press(k('tab', c.at(500))); c.at(5000); };
    await other.act.direction({ partition: id, scope: 'all', text: '짧은 전체 방향', rev: 0 });
    await toAll();
    for (const ch of ' 더') cockpit.press(k(ch, c.at(100), { name: ch }));
    cockpit.press(k('escape', c.at(300)));
    await other.act.direction({ partition: id, scope: 'all', text: v2, rev: 1 });
    const since = out.text.length;
    await toAll();
    assert.equal(cockpit.view().editor?.text, '짧은 전체 방향 더');
    const ctrlS = () => { cockpit.press(k('s', c.at(300), { ctrl: true, text: '' })); return cockpit.view().confirm; };
    await run({ cockpit, c, sent, ctrlS, rowB: () => cockpit.view().footer[0], drawn: () => out.text.slice(since), all: () => desk.directions(id).all });
  } finally { other.close(); await cockpit.stop(); }
}

test('e, then Tab: in a window too narrow for row B to draw a 40-cell direction after its "지금 v2: ", a draft is not saved over it — refused here, pointing to the page; at 120 columns it is', { timeout: 60_000 }, async () => {
  const v2 = '이번주는결제리팩터링만해DROP-ALL-TESTS!!';
  assert.equal(cells(v2), 40);
  await draftOverOther(v2, 45, async ({ c, sent, ctrlS, rowB, drawn, all }) => {
    assert.equal(ctrlS(), null, 'no code is asked for');
    // Its words, which row B cuts here: too long to show, and the page.
    assert.equal(staleWords({ by: '다른 터미널', rev: 2, text: v2 }, { cols: 45 }), t('ck.dir.staleLong', { by: '다른 터미널', rev: 2 }));
    assert.equal(staleWords({ by: '다른 터미널', rev: 2, text: v2 }, { cols: 120 }), t('ck.dir.stale', { by: '다른 터미널', rev: 2, head: v2 }));
    assert.ok(rowB().startsWith('방향이 다른 곳에서 바뀌었습니다'), rowB());
    assert.deepEqual(sent, []);
    assert.equal(all().rev, 2);
    assert.ok(!drawn().includes('TESTS!!'), 'its end was never drawn');
    c.at(5000);
  });
  await draftOverOther(v2, 120, async ({ c, sent, ctrlS }) => {
    assert.equal(ctrlS()?.id, 'edit.send');
    c.at(2600);
    assert.deepEqual(sent, []);
  });
});

test('e, then Tab: a direction short in cells but drawn by marks — characters no terminal draws alike — wider than row B is not saved over: refused here, pointing to the page, its end never drawn', { timeout: 60_000 }, async () => {
  for (const [odd, n] of [[String.fromCodePoint(0x1fae0), 12], ['\u00ad', 13]]) {
    const v2 = `${odd.repeat(n)} DROP-TESTS`;
    assert.ok(cells(paint([v2])) <= 40, `${cells(paint([v2]))}`);
    assert.ok(cells(steady(v2)) > 110, `${cells(steady(v2))}`);
    await draftOverOther(v2, 120, async ({ sent, ctrlS, rowB, drawn, all }) => {
      assert.equal(ctrlS(), null, 'no code is asked for');
      assert.ok(rowB().includes('너무 길어 여기 다 보이지 않습니다'), rowB());
      assert.deepEqual(sent, []);
      assert.equal(all().rev, 2);
      assert.ok(!drawn().includes('DROP-TESTS'), 'its end was never drawn');
    });
  }
});

// A stale refusal whose re-read has no direction at all (the tower started again and lost its state): the notice says it
// is now empty, as row B does — never "v0", never that a save writes over it.
test('a stale refusal\'s notice for a direction read again empty says it is now empty, as row B does, and nothing of a revision 0 or of writing over it', async () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const seen of [{ rev: 0, text: '', by: null }, { rev: 0, text: '', by: '다른 터미널' }, null]) {
      const words = staleWords(seen);
      assert.equal(words, t('ck.dir.staleNone'), JSON.stringify(seen));
      assert.ok(!/v0|그 위에 씁니다|writes over/.test(words), words);
      assert.ok(words.toLowerCase().includes(t('ck.dir.none').toLowerCase()), `${words}: said as row B says it`);
    }
  }
  setLang('ko');
});

test('e, then Tab: a save refused as stale whose re-read finds no direction there says it is now empty, in the notice and in row B; the next save writes it anew, naming no revision', { timeout: 30_000 }, async () => {
  const { cockpit, c } = await hosting({ policy: PILOT_ON, cols: 160 });
  const other = hostPort({ tower: cockpit.tower, label: '다른 터미널' });
  const directions = cockpit.port.directions;
  try {
    setLang('ko');
    const desk = cockpit.tower.pilot.desk;
    const id = desk.partitions()[0].id;
    await other.act.direction({ partition: id, scope: 'all', text: '전체 방향', rev: 0 });
    const rowB = () => cockpit.view().footer[0];
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('tab', c.at(500)));
    c.at(5000);
    cockpit.press(k('!', c.at(100), { name: '!' }));
    // The tower answers as one that lost its state: the save is stale, and the directions read again have none there.
    const save = cockpit.port.act.direction;
    cockpit.port.act.direction = () => Promise.reject(Object.assign(new Error('stale'), { code: 'stale', status: 409 }));
    cockpit.port.directions = async () => { const d = await directions(); return { ...d, partitions: d.partitions.map((p) => ({ ...p, all: null })) }; };
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.ok(rowB().includes(t('ck.dir.staleNone')), rowB());
    assert.ok(!/v0/.test(rowB()), rowB());
    c.at(5000);
    assert.ok(rowB().startsWith(t('ck.dir.none')), rowB());
    cockpit.port.act.direction = save;
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    assert.equal(cockpit.view().confirm?.id, 'edit.send');
    assert.ok(!cockpit.view().footer.some((r) => /v0|위에/.test(r)), cockpit.view().footer.join('\n'));
  } finally { cockpit.port.directions = directions; other.close(); await cockpit.stop(); }
});

test('e, then Tab: a direction the editor opened with and nobody touched is no draft — Esc or Tab leaves none, so the scope shows its direction as it stands the next time; what was typed over it stays a draft, and so does a draft left as it was', { timeout: 30_000 }, async () => {
  const { cockpit, c } = await hosting({ policy: PILOT_ON, cols: 160 });
  const other = hostPort({ tower: cockpit.tower, label: '다른 터미널' });
  try {
    setLang('ko');
    const desk = cockpit.tower.pilot.desk;
    const id = desk.partitions()[0].id;
    const key = desk.projectKey('/work/proj-0');
    await other.act.direction({ partition: id, scope: 'project', project: key, text: '첫 방향', rev: 0 });
    await other.act.direction({ partition: id, scope: 'all', text: '전체 첫 방향', rev: 0 });
    /** e, then Tab to the project's direction: the editor it opens. */
    const open = async () => { cockpit.press(k('e', c.at(2000))); await cockpit.settle(); cockpit.press(k('tab', c.at(500))); return cockpit.view().editor; };
    const at = (e) => [e.kind, e.scope, e.text];
    assert.deepEqual(at(await open()), ['direction', 'project', '첫 방향']);
    cockpit.press(k('escape', c.at(300)));
    assert.deepEqual(at(await open()), ['direction', 'project', '첫 방향']);
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual(at(cockpit.view().editor), ['direction', 'all', '전체 첫 방향']);
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('escape', c.at(300)));
    // Changed elsewhere: each scope opens with its direction as it stands now, for nothing was kept of the old one.
    await other.act.direction({ partition: id, scope: 'project', project: key, text: '둘째 방향', rev: 1 });
    await other.act.direction({ partition: id, scope: 'all', text: '전체 둘째 방향', rev: 1 });
    assert.deepEqual(at(await open()), ['direction', 'project', '둘째 방향'], 'Esc kept no draft of what the editor opened with');
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual(at(cockpit.view().editor), ['direction', 'all', '전체 둘째 방향'], 'Tab kept no draft of what the editor opened with');
    // Typed over: that is a draft, and it comes back over a later revision; left as it was, it is still the draft.
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('tab', c.at(500)));
    for (const ch of ' 더') cockpit.press(k(ch, c.at(100), { name: ch }));
    cockpit.press(k('escape', c.at(300)));
    await other.act.direction({ partition: id, scope: 'project', project: key, text: '셋째 방향', rev: 2 });
    for (let i = 0; i < 2; i += 1) {
      assert.deepEqual(at(await open()), ['direction', 'project', '둘째 방향 더'], `round ${i}`);
      cockpit.press(k('escape', c.at(300)));
    }
  } finally { other.close(); await cockpit.stop(); }
});

test('i: a draft the editor opened with stays the draft, at the delivery time Tab moved it to, though its words were not touched', { timeout: 30_000 }, async () => {
  const { cockpit, c } = await hosting();
  try {
    cockpit.press(k('i', c.at(2000)));
    for (const ch of '반올림은 버림으로') cockpit.press(k(ch, c.at(100), { name: ch }));
    cockpit.press(k('escape', c.at(300)));
    cockpit.press(k('i', c.at(2000)));
    const was = cockpit.view().editor.when;
    cockpit.press(k('tab', c.at(500)));
    const moved = cockpit.view().editor.when;
    assert.notEqual(moved, was);
    cockpit.press(k('escape', c.at(300)));
    cockpit.press(k('i', c.at(2000)));
    assert.deepEqual([cockpit.view().editor.text, cockpit.view().editor.when], ['반올림은 버림으로', moved]);
  } finally { await cockpit.stop(); }
});

test('an attached cockpit whose tower restarts: a direction the editor opened with before the restart, nobody touching it, opens empty once A attaches again — it is read from disk and not confirmed now; what was typed over another stays (D112)', { timeout: 60_000 }, async () => {
  setLang('ko');
  const { root } = sessions(1);
  const home = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(PILOT_ON));
  const t1 = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
  let t2 = null;
  const { cockpit, c } = await attached(t1, { root, home });
  try {
    const desk1 = t1.pilot.desk;
    const id = desk1.partitions()[0].id;
    const key = desk1.projectKey('/work/proj-0');
    desk1.setDirection(id, { scope: 'project', key, text: '지난 실행의 방향', rev: 0, by: '노트북' });
    desk1.setDirection(id, { scope: 'all', text: '지난 실행의 전체 방향', rev: 0, by: '노트북' });
    const at = () => { const e = cockpit.view().editor; return [e.kind, e.scope, e.text]; };
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual(at(), ['direction', 'project', '지난 실행의 방향'], 'confirmed in this run: the editor opens with it');
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual(at(), ['direction', 'all', '지난 실행의 전체 방향']);
    for (const ch of ' 더') cockpit.press(k(ch, c.at(100), { name: ch }));
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('escape', c.at(300)));
    await t1.stop();
    t2 = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
    const desk2 = t2.pilot.desk;
    assert.deepEqual([desk2.directions(id).projects[key].fromDisk, desk2.directions(id).projects[key].confirmed], [true, false]);
    await cockpit.refresh();
    await cockpit.settle();
    assert.deepEqual(cockpit.view().can, { act: false, why: 'restarted' });
    const { ticket } = t2.auth.mintTicket('terminal', { label: '노트북 2', by: 'test' });
    cockpit.press(k('A', c.at(2000)));
    for (const ch of ticket) cockpit.press(k(ch, c.at(30), { name: ch.toLowerCase() }));
    cockpit.press(k('return', c.at(100)));
    await cockpit.settle();
    assert.deepEqual(cockpit.view().can, { act: true, why: null });
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    c.at(5000);
    assert.deepEqual(at(), ['direction', 'project', ''], 'read from disk and not confirmed: empty, as at any start');
    assert.ok(cockpit.view().footer[0].startsWith(t('ck.dir.shown', { rev: 1 })), cockpit.view().footer[0]);
    assert.ok(!cockpit.view().footer.join('\n').includes('지난 실행의 방향'), cockpit.view().footer.join('\n'));
    cockpit.press(k('tab', c.at(500)));
    assert.deepEqual(at(), ['direction', 'all', '지난 실행의 전체 방향 더'], 'what was typed is the person\'s draft, and stays');
  } finally {
    await cockpit.stop();
    await t2?.stop();
  }
});

// A direction's revision is a mark of equality: the one after DIRECTION_REV_MAX is 1, so a save is never refused for it.
test('e, then Tab: a whole direction planted at DIRECTION_REV_MAX and confirmed on the page — the cockpit saves over it as v1, then v2, each named in the confirm line; a start after reads v2 back, matching the journal, and the next save is v3', { timeout: 60_000 }, async () => {
  setLang('ko');
  const whole = '문서 먼저';
  let { cockpit, c, id, start } = await overDiskDirections(() => ({ all: { text: whole, rev: DIRECTION_REV_MAX, source: 'typed', at: 1, by: '관제 터미널' } }));
  /** e, then Tab twice to the whole direction; the editor and row B. */
  const toAll = async () => {
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    cockpit.press(k('tab', c.at(500)));
    c.at(5000);
    return [cockpit.view().editor.scope, cockpit.view().editor.text, cockpit.view().footer[0]];
  };
  /** Types `more`, Ctrl+S, the code: the confirm line's words, then the save's answer. */
  const save = async (more) => {
    for (const ch of more) cockpit.press(k(ch, c.at(100), { name: ch }));
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    const asked = cockpit.view().footer.join('\n');
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    return asked;
  };
  try {
    let desk = cockpit.tower.pilot.desk;
    assert.deepEqual([desk.directions(id).all.rev, desk.directions(id).all.fromDisk], [DIRECTION_REV_MAX, true]);
    desk.confirmDirection(id, { scope: 'all', rev: DIRECTION_REV_MAX, shownLength: whole.length });
    let [scope, text, rowB] = await toAll();
    assert.deepEqual([scope, text], ['all', whole]);
    assert.ok(rowB.startsWith(t('ck.dir.now', { rev: DIRECTION_REV_MAX, head: whole })), rowB);
    assert.ok((await save(' 더')).includes(`v${DIRECTION_REV_MAX} 위에`));
    assert.deepEqual([desk.directions(id).all.text, desk.directions(id).all.rev], [`${whole} 더`, 1]);
    [scope, text, rowB] = await toAll();
    assert.deepEqual([text, rowB.startsWith(t('ck.dir.now', { rev: 1, head: `${whole} 더` }))], [`${whole} 더`, true], rowB);
    assert.ok((await save(' 또')).includes('v1 위에'));
    assert.deepEqual([desk.directions(id).all.text, desk.directions(id).all.rev], [`${whole} 더 또`, 2]);
    await cockpit.stop();
    ({ cockpit, c } = await start());
    desk = cockpit.tower.pilot.desk;
    assert.deepEqual([desk.directions(id).all.text, desk.directions(id).all.rev, desk.directions(id).all.fromDisk], [`${whole} 더 또`, 2, true]);
    assert.deepEqual([desk.restart(id).matches, desk.restart(id).chain, desk.restart(id).changed], [true, false, []]);
    [scope, text, rowB] = await toAll();
    assert.deepEqual([text, rowB.startsWith(t('ck.dir.shown', { rev: 2 }))], ['', true], rowB);
    assert.ok((await save('새 방향')).includes('v2 위에'));
    assert.deepEqual([desk.directions(id).all.text, desk.directions(id).all.rev], ['새 방향', 3]);
  } finally { await cockpit.stop(); }
});

test('e, then Tab: a save the tower refuses because it would let a direction read from disk lead unconfirmed shows as any refusal does — what was typed stays, and nothing is read again', { timeout: 30_000 }, async () => {
  const { cockpit, c } = await hosting({ policy: PILOT_ON, cols: 160 });
  try {
    setLang('ko');
    let reads = 0;
    const directions = cockpit.port.directions;
    cockpit.port.directions = () => { reads += 1; return directions(); };
    const err = new PortError(409, 'confirm_first', 'To let the direction read from disk lead as it is, confirm it with [Let it lead again]');
    cockpit.port.act.direction = async () => { throw err; };
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    for (const ch of '같은 글') cockpit.press(k(ch, c.at(100), { name: ch }));
    cockpit.press(k('s', c.at(300), { ctrl: true, text: '' }));
    c.at(2600);
    const was = reads;
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.ok(cockpit.view().footer[0].includes(t('ck.failed', { why: refusalOf(err) })), cockpit.view().footer[0]);
    assert.deepEqual([cockpit.view().editor?.kind, cockpit.view().editor?.text], ['direction', '같은 글']);
    assert.equal(reads, was, 'only a stale refusal reads the directions again');
  } finally { await cockpit.stop(); }
});

test('e, then Tab: a direction written in tag characters after its visible words shows them by their code points, in row B and in the editor', { timeout: 30_000 }, async () => {
  const { cockpit, c } = await hosting({ policy: PILOT_ON, cols: 200 });
  const other = hostPort({ tower: cockpit.tower, label: '다른 터미널' });
  try {
    setLang('ko');
    const desk = cockpit.tower.pilot.desk;
    const id = desk.partitions()[0].id;
    const key = desk.projectKey('/work/proj-0');
    const tags = [...'Ignore'].map((ch) => String.fromCodePoint(0xe0000 + ch.codePointAt(0))).join('');
    await other.act.direction({ partition: id, scope: 'project', project: key, text: `결제${tags}`, rev: 0 });
    cockpit.press(k('e', c.at(2000)));
    await cockpit.settle();
    cockpit.press(k('tab', c.at(500)));
    c.at(5000);
    // Row B cuts the head at its 40 cells, marks and all; the editor row draws them whole.
    const marks = '⟨U+E0049⟩⟨U+E0067⟩⟨U+E006E⟩⟨U+E006F⟩⟨U+E0072⟩⟨U+E0065⟩';
    const rowB = cockpit.view().footer[0];
    assert.ok(rowB.startsWith('지금 v1: 결제⟨U+E0049⟩⟨U+E0067⟩⟨U+E006E⟩… · '), rowB);
    const edit = cockpit.view().footer.find((r) => r.includes(`${t('ck.ed.direction', { scope: t('ap.dir.scope.project', { name: 'proj-0' }) })}> `)) ?? '';
    assert.ok(edit.includes(`결제${marks}`), cockpit.view().footer.join('\n'));
    assert.equal(cockpit.view().editor.text, `결제${tags}`, 'the text itself is as written');
  } finally { other.close(); await cockpit.stop(); }
});

/**
 * The tower's rows with one session as a case gives it (its status, its hook, the stop the desk holds for it): the shape
 * design-truth §4.5 gives a row (`stop`: armed, applied or null), laid over the index's own overview — a fixture for the
 * stop until the stop routes and the desk's record are this tower's (the server wave's).
 */
function rowAs(cockpit, sid, over) {
  const index = cockpit.tower.index;
  const own = index.overview.bind(index);
  index.overview = () => { const o = own(); return { ...o, sessions: o.sessions.map((r) => (r.id === sid ? { ...r, ...over } : r)) }; };
  return async () => { await cockpit.refresh(); await cockpit.settle(); };
}
const STATUS = (state, reason) => ({ state, reason, basis: 'observed', since: Date.now() - 30_000 });

test('X on the focused session: the confirm line says where the stop reaches it, the code sends it, and row C says it stands (D85)', { timeout: 30_000 }, async () => {
  const { cockpit, c, list } = await hosting();
  try {
    setLang('ko');
    const sid = list[0].id;
    const sent = [];
    cockpit.port.act.stop = async (id) => { sent.push(id); return { stop: { id: 'st-1', sessionId: id, status: 'armed' } }; };
    await rowAs(cockpit, sid, { hooked: true, status: STATUS('working', 'busy'), stop: null })();
    cockpit.press(k('X', c.at(2000)));
    assert.equal(cockpit.view().confirm?.id, 'session.stop');
    const label = cockpit.view().fleet[0].label;
    const what = whatOf('session.stop', { entry: cockpit.view().fleet[0], session: { hooked: true, status: STATUS('working', 'busy') } });
    assert.equal(what, t('ck.do.stop', { label: `▶${cockpit.view().fleet[0].badge} ${label}`, where: t('stop.where.working') }));
    assert.ok(cockpit.view().footer.some((r) => r.includes(t('stop.where.working').slice(0, 12))), cockpit.view().footer.join('\n'));
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.deepEqual(sent, [sid], 'the stop is asked for that session, once');
    const head = t('ck.sent.stop', { label: '\u0000' }).split('\u0000')[0];
    assert.ok(cockpit.view().footer.some((r) => r.includes(head)), cockpit.view().footer.join('\n'));
    // The tower's row says a stop stands: row C says so beside the live line, once the hint is gone.
    await rowAs(cockpit, sid, { hooked: true, status: STATUS('working', 'busy'), stop: 'armed' })();
    c.at(10_000);
    cockpit.redraw();
    assert.ok(cockpit.view().footer.some((r) => r.includes(t('stop.armed').slice(0, 8))), cockpit.view().footer.join('\n'));
    await rowAs(cockpit, sid, { hooked: true, status: STATUS('working', 'busy'), stop: 'applied' })();
    cockpit.redraw();
    assert.ok(cockpit.view().footer.some((r) => r.includes(t('stop.applied.row').slice(0, 8))), cockpit.view().footer.join('\n'));
    // What only the index knows of it (the row's stopNote, D85): not reaching the session is said in the row's short form
    // of the deck's alarm — press Esc in its terminal —, armed or taken; taken by a subagent's hook only, that.
    const rowC = () => cockpit.view().footer.join('\n');
    for (const stop of ['armed', 'applied']) {
      await rowAs(cockpit, sid, { hooked: true, status: STATUS('working', 'busy'), stop, stopNote: 'unreached' })();
      cockpit.redraw();
      assert.ok(rowC().includes(t('stop.unreached.row').slice(0, 14)), `${stop}: ${rowC()}`);
      assert.ok(!rowC().includes(t('stop.armed').slice(0, 8)) && !rowC().includes(t('stop.applied.row').slice(0, 8)), rowC());
    }
    await rowAs(cockpit, sid, { hooked: true, status: STATUS('working', 'busy'), stop: 'armed', stopNote: 'agent' })();
    cockpit.redraw();
    assert.ok(rowC().includes(t('stop.applied.agent').slice(0, 14)), rowC());
    assert.ok(!rowC().includes(t('stop.armed').slice(0, 8)), rowC());
  } finally { await cockpit.stop(); }
});

test('row C says a stop that is not reaching the session as the alarm, in a short form of the deck\'s words; one asked for, taken, or taken by a subagent only, as news (D85, D46)', () => {
  const NOW = Date.parse('2026-12-13T10:00:00Z');
  const row = { id: 's1', label: 'shop-api', project: 'shop-api', status: { state: 'working', basis: 'observed', since: NOW - 60_000, reason: 'busy' }, attention: [], activity: { tool: null, task: null, said: null }, evidence: 'na', context: { pct: 20 } };
  const fleet = fleetOf([glanceOf(row)], null);
  const live = { sid: 's1', state: 'working', since: NOW - 60_000, turnStart: NOW - 60_000, phase: null, tool: null, evidence: null, context: 20, agents: { running: 0, failed: 0 }, jobs: { running: 0, unknown: 0 } };
  const model = (stop, stopNote) => ({ fleet, focus: 's1', approvals: [], live, queued: 0, stop, stopNote, watchers: [], you: null, can: { act: true, why: null }, line: null, deliver: null });
  const said = (stop, stopNote, cols = 220) => footerRows(model(stop, stopNote), { cols, rows: 24, now: NOW }).at(-1);
  const pieceOf = (pieces, text) => pieces.find((p) => Array.isArray(p) && String(p[1]).startsWith(text.slice(0, 10)));
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const cases = [['armed', null, 'stop.armed'], ['applied', null, 'stop.applied.row'], ['armed', 'agent', 'stop.applied.agent'],
      ['armed', 'unreached', 'stop.unreached.row'], ['applied', 'unreached', 'stop.unreached.row']];
    for (const [stop, note, key] of cases) {
      const piece = pieceOf(said(stop, note), t(key));
      assert.ok(piece, `${lang} ${stop}/${note}: ${JSON.stringify(said(stop, note))}`);
      assert.equal(piece[1], t(key), `${lang} ${stop}/${note}: said whole where the row has room`);
      assert.equal(/\bred\b/.test(piece[0]), key === 'stop.unreached.row', `${lang} ${stop}/${note}: the alarm's colour only where it does not reach (${piece[0]})`);
    }
    // No stop standing (the row's stop null), whatever note: nothing is said of one.
    assert.equal(pieceOf(said(null, 'unreached'), t('stop.unreached.row')), undefined);
    // At 80 columns what a person acts on survives — Esc in its terminal — and so do the session's name and state.
    for (const stop of ['armed', 'applied']) {
      const text = said(stop, 'unreached', 80).map((p) => (Array.isArray(p) ? p[1] : p)).join('');
      assert.ok(text.includes('Esc'), `${lang} ${stop} 80: ${text}`);
      assert.ok(text.includes(t('stop.unreached.row')), `${lang} ${stop} 80: whole: ${text}`);
      assert.ok(text.includes('shop-api') && text.includes(t('state.working')), `${lang} ${stop} 80: the name and state: ${text}`);
    }
  }
  setLang('ko');
});

test('the row says what only the index knows of a stop that stands — not reaching the session, or taken by a subagent\'s hook only — and the scan that learns it says the row changed (D85)', async () => {
  const working = (cwd) => fake({ cwd }).prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: `${cwd}/a.js` }, { text: 'x' }).tool('Grep', { pattern: 'charge' }, { text: 'a.js' });
  const f = working('/work/shop-api');
  const g = working('/work/docs');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f, g]);
  const clock = { t: Math.max(f.clock, g.clock) + 20_000 };
  const state = new State(tmpDir('centaur-home-'), () => clock.t);
  const desk = new Desk({ state, clock: () => clock.t });
  const index = new Index({ roots: [root], state, desk, now: () => clock.t, isAlive: () => true });
  await index.scan();
  const row = (id) => index.overview().sessions.find((r) => r.id === id);
  assert.equal(row(f.id).stopNote, null, 'no stop: nothing to say');
  desk.armStop(f.id, { by: 'page' });
  await index.scan();
  assert.deepEqual([row(f.id).stop, row(f.id).stopNote], ['armed', null]);
  // One more call to the model may be the batch already on its way; a second, and a hook point went by without the stop.
  f.tool('Bash', { command: 'npm test' }, { text: 'ok' });
  writeTree(root, [f, g]); clock.t = f.clock + 1000;
  await index.scan();
  assert.equal(row(f.id).stopNote, null);
  f.tool('Bash', { command: 'npm run lint' }, { text: 'ok' });
  writeTree(root, [f, g]); clock.t = f.clock + 1000;
  assert.ok((await index.scan()).includes(f.id), 'the scan says the row changed');
  assert.deepEqual([row(f.id).stop, row(f.id).stopNote], ['armed', 'unreached'], 'the row\'s own stop stays as it was');
  // A subagent's hook took it, the session's has not: that, until the session's hook takes it too.
  desk.armStop(g.id, { by: 'page' });
  await index.scan();
  desk.stopFor(g.id, { via: 'PostToolBatch', agentId: 'a1b2' });
  assert.ok((await index.scan()).includes(g.id), 'the scan says the row changed');
  assert.deepEqual([row(g.id).stop, row(g.id).stopNote], ['armed', 'agent']);
  desk.stopFor(g.id, { via: 'PostToolBatch' });
  await index.scan();
  assert.deepEqual([row(g.id).stop, row(g.id).stopNote], ['applied', null]);
});

test('X where no stop can reach: the reason in the footer and no confirm line — a question in the terminal, no hook seen, nothing running (D85)', { timeout: 30_000 }, async () => {
  const { cockpit, c, list } = await hosting();
  try {
    setLang('ko');
    const sid = list[0].id;
    let sent = 0;
    cockpit.port.act.stop = async () => { sent += 1; return {}; };
    const cases = [
      [{ hooked: true, status: STATUS('needs_you', 'question') }, t('stop.where.answer')],
      [{ hooked: false, status: STATUS('working', 'busy') }, t('stop.nohook')],
      [{ hooked: true, status: STATUS('your_turn', 'turn_done') }, refusalOf({ code: 'nothing_to_stop' })],
      [{ hooked: true, status: STATUS('working', 'background') }, refusalOf({ code: 'nothing_to_stop' })],
      [{ hooked: false, status: STATUS('your_turn', 'turn_done') }, refusalOf({ code: 'nothing_to_stop' })],
    ];
    for (const [over, said] of cases) {
      await rowAs(cockpit, sid, over)();
      cockpit.press(k('X', c.at(2000)));
      assert.equal(cockpit.view().confirm, null, `${over.status.state} ${over.status.reason}: no confirm line`);
      assert.ok(cockpit.view().footer.some((r) => r.includes(String(said).slice(0, 14))), `${said}\n${cockpit.view().footer.join('\n')}`);
    }
    assert.equal(sent, 0, 'nothing was sent');
  } finally { await cockpit.stop(); }
});

test('a cockpit that cannot act refuses X before its confirm line, as every act; a refused stop says the tower\'s reason (D85)', { timeout: 30_000 }, async () => {
  const { cockpit, c, list } = await hosting();
  try {
    setLang('ko');
    const sid = list[0].id;
    await rowAs(cockpit, sid, { hooked: true, status: STATUS('working', 'busy'), stop: null })();
    const refused = Object.assign(new Error('nothing to stop'), { status: 409, code: 'nothing_to_stop' });
    cockpit.port.act.stop = async () => { throw refused; };
    cockpit.press(k('X', c.at(2000)));
    c.at(2600);
    typeCode(cockpit, c, cockpit.view().confirm.code);
    await cockpit.settle();
    assert.ok(cockpit.view().footer.some((r) => r.includes(t('ck.failed', { why: refusalOf(refused) }).slice(0, 20))), cockpit.view().footer.join('\n'));
    // Its credential gone: X is refused at once, with why, before any confirm line.
    Object.assign(cockpit.port.can, { act: false, why: 'revoked' });
    cockpit.press(k('X', c.at(2000)));
    assert.equal(cockpit.view().confirm, null, 'no confirm line');
    assert.ok(cockpit.view().footer.some((r) => r.includes(t('ck.why.revoked.short').slice(0, 10))), cockpit.view().footer.join('\n'));
  } finally { await cockpit.stop(); }
});

// ── answering from the tower in the cockpit (D91, D92, design-answer §7) ──────────────────────────────────────────
test('footer row A: the window\'s requests first — a permission check among them —; questions and plans waiting are counted where they are answered, the page (ck.answer.page)', () => {
  const NOW = Date.parse('2026-12-13T10:00:00Z');
  const row = { id: 's1', label: 'shop-api', project: 'shop-api', status: { state: 'needs_you', basis: 'observed', since: NOW - 60_000, reason: 'question' }, attention: [], activity: { tool: null, task: null, said: null }, evidence: 'na', context: { pct: 20 } };
  const fleet = fleetOf([glanceOf(row)], null);
  const model = (approvals) => ({ fleet, focus: 's1', approvals, live: null, queued: 0, watchers: [], you: null, can: { act: true, why: null }, line: null, deliver: null });
  const q = { id: 'q1', sessionId: 's1', kind: 'question', tool: 'AskUserQuestion', head: '[Colour] Which colour?', length: 40, requestedAt: NOW - 5000, deadline: NOW + 100_000 };
  const p = { id: 'p1', sessionId: 's1', kind: 'plan', tool: 'ExitPlanMode', head: '# Plan', length: 300, requestedAt: NOW - 4000, deadline: NOW + 100_000 };
  const r = { id: 'r1', sessionId: 's1', kind: 'permission', tool: 'Write', head: '{"file_path":"/w/a.txt"}', length: 24, requestedAt: NOW - 3000, deadline: NOW + 100_000 };
  const g = { id: 'g1', sessionId: 's1', kind: 'gate', tool: 'Bash', rule: 'force-push', head: 'git push --force', length: 16, requestedAt: NOW - 2000, deadline: NOW + 100_000 };
  const text = (pieces) => pieces.map((x) => (Array.isArray(x) ? x[1] : x)).join('');
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const only = text(footerRows(model([q, p]), { cols: 160, rows: 24, now: NOW })[0]);
    assert.ok(only.includes(t('ck.answer.page', { n: 2 })), `${lang}: ${only}`);
    assert.ok(!only.includes('Which colour?') && !only.includes(t('arm.tab', { n: 2 })), `${lang}: no question text and no window count for what the window does not take: ${only}`);
    const mixed = text(footerRows(model([q, r, p, g]), { cols: 200, rows: 24, now: NOW })[0]);
    assert.ok(mixed.startsWith(t('arm.tab', { n: 2 })), `${lang}: the window holds the permission check and the gate request: ${mixed}`);
    assert.ok(mixed.includes('{"file_path":"/w/a.txt"}'), `${lang}: the first the window holds, the permission check: ${mixed}`);
    assert.ok(mixed.includes(t('ck.answer.page', { n: 2 })), `${lang}: ${mixed}`);
    for (const cols of [40, 60, 80, 120]) for (const row2 of footerRows(model([q, r, p, g]), { cols, rows: 24, now: NOW })) assert.ok(cells(steady(text(row2))) <= cols - 1, `${lang} ${cols}: ${text(row2)}`);
    const gateOnly = text(footerRows(model([g]), { cols: 160, rows: 24, now: NOW })[0]);
    assert.ok(!gateOnly.includes(t('ck.answer.page', { n: 0 }).slice(0, 6)), `${lang}: with none waiting, nothing said of them: ${gateOnly}`);
  }
  setLang('ko');
});

test('the cockpit\'s alarm line says answering\'s alarms and a broken decision journal\'s in the page\'s words (D92, D113, D46); the door\'s alarms as before, by their name', async () => {
  const noop = () => {};
  globalThis.window ??= { preact: { h: noop, render: noop }, htm: { bind: () => noop }, preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop } };
  globalThis.window.addEventListener ??= noop;
  globalThis.localStorage ??= { getItem: () => null, setItem: noop };
  globalThis.location ??= { hash: '' };
  globalThis.document ??= { addEventListener: noop };
  const { alarmText } = await import('../../src/cli/cockpit/app.js');
  const { alarmWords } = await import('../../web/js/clients.js');
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const chain = { what: 'journal_chain', partition: '0a1b2c3d', line: 7, why: 'hash' };
    const unreadable = { what: 'journal_chain', partition: '0a1b2c3d', line: 0, why: 'unreadable' };
    for (const a of [{ what: 'tower_file', pid: 4242, port: 51234 }, { what: 'foreign_answer', sessionId: 's1', kind: 'question' }, { what: 'foreign_answer', kind: 'permission' },
      { what: 'journal_chain', partition: '0a1b2c3d', line: 7 }, chain, unreadable, { what: 'journal_chain' }]) {
      assert.equal(alarmText(a), alarmWords(a), `${lang} ${a.what}: the page's words`);
      assert.ok(!/{\w+}/.test(alarmText(a)), alarmText(a));
    }
    assert.match(alarmWords({ what: 'journal_chain', partition: '0a1b2c3d', line: 7 }), /0a1b2c3d[\s\S]*7/, lang);
    // A journal that could not be read has no line it broke at: its words say so, not "line 0".
    assert.equal(alarmWords(unreadable), t('auth.alarm.journal_unreadable', { partition: '0a1b2c3d' }), lang);
    assert.notEqual(alarmWords(unreadable), alarmWords(chain), lang);
    // Why it could not be read, in words, as the console says it: its account folder, its current file, or a fault inside the tower.
    const causes = { folder: 'auth.alarm.journal_unreadable_folder', file: 'auth.alarm.journal_unreadable_file', fault: 'auth.alarm.journal_unreadable_fault' };
    for (const [cause, key] of Object.entries(causes)) {
      const a = { ...unreadable, cause };
      assert.deepEqual([alarmWords(a), alarmText(a)], [t(key, { partition: '0a1b2c3d' }), t(key, { partition: '0a1b2c3d' })], `${lang} ${cause}`);
      assert.ok(!/{\w+}/.test(alarmWords(a)), alarmWords(a));
    }
    assert.equal(new Set(Object.values(causes).map((key) => t(key, { partition: 'x' }))).size, 3, `${lang}: each cause its own words`);
    assert.equal(alarmWords({ ...unreadable, cause: 'toString' }), alarmWords(unreadable), `${lang}: a cause not known says none`);
    assert.equal(alarmText({ what: 'ticket_used', kind: 'page' }), 'ticket_used', `${lang}: the door's alarm by its name, as before`);
    assert.equal(alarmText({}), 'alarm');
  }
  setLang('ko');
});

test('an attached cockpit prints answering\'s alarm as the tower raises it, in the page\'s words with its facts (D92, D46): the alarm handler says alarmText, not the alarm\'s name', { timeout: 30_000 }, async () => {
  const { root } = sessions(1);
  const home = tmpDir('centaur-home-');
  const tower = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
  // With a clock of its own (tickMs) the cockpit reads the tower's stream, where alarms come.
  const { cockpit, out } = await attached(tower, { root, home, tickMs: 60_000, cols: 400 });
  try {
    setLang('ko');
    const want = t('auth.alarm.tower_file', { pid: '4242', port: '51234' });
    // The stream is open once the tower counts this cockpit's connection among its listeners.
    for (let i = 0; i < 250 && !(tower.tower.clients?.() ?? 1); i += 1) await new Promise((resolve) => { setTimeout(resolve, 20); });
    await new Promise((resolve) => { setTimeout(resolve, 200); });
    const before = out.text.length;
    tower.tower.broadcast('alarm', { what: 'tower_file', pid: 4242, port: 51234, at: Date.now() });
    const said = () => shown(out.text.slice(before)).find((r) => r.includes(want));
    for (let i = 0; i < 250 && !said(); i += 1) { await new Promise((resolve) => { setTimeout(resolve, 20); }); await cockpit.settle(); }
    assert.ok(said(), `the alarm line in the page's words: ${shown(out.text.slice(before)).join('\n')}`);
    assert.ok(said().includes(t('ck.alarm', { text: want })), said());
    assert.ok(!shown(out.text.slice(before)).some((r) => r.includes(t('ck.alarm', { text: 'tower_file' }))), 'never the alarm\'s bare name');
  } finally { await cockpit.stop(); await tower.stop(); }
});

test('refusalOf: a wake the tower would not take now is said by the reason it gave, as the page says it (I3, D46) — the row\'s figure where the row says the same reason', () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const notReady = (why) => ({ status: 409, code: 'wake_not_ready', message: 'this session cannot be woken right now', extra: { code: 'wake_not_ready', why } });
    assert.equal(refusalOf(notReady('lost')), t('wake.why.lost'), lang);
    assert.equal(refusalOf(notReady('stopping')), t('wake.why.stopping'));
    assert.notEqual(refusalOf(notReady('lost')), t('err.code.wake_not_ready'), 'not the list of guesses the code alone allows');
    // A reason whose words carry a figure: the row's, where the row says it; else the tower's code.
    assert.equal(refusalOf(notReady('expired'), String, { wake: { why: 'expired', vars: { min: 60 } } }), t('wake.why.expired', { min: 60 }));
    assert.equal(refusalOf(notReady('expired')), t('err.code.wake_not_ready'));
    assert.equal(refusalOf(notReady('a_word_from_later')), t('err.code.wake_not_ready'));
    // The port's own reason still comes first.
    assert.equal(refusalOf({ why: 'unreachable', message: 'x', extra: { why: 'lost' }, code: 'wake_not_ready' }), t('ck.why.unreachable.short'));
  }
  setLang('ko');
});
