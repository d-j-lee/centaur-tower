// What the screens say of a resting session and of a directive handed to a wake (D93, D94, D89), as the W4 review found
// them saying it differently from one surface to the next (D46: the same computation, the same words):
//   · a closed session is reopened in one folder — where it is now (detail.resume.cwd = cwdNow) — by the page's link and
//     the cockpit's t alike, the row carrying that folder as the detail does;
//   · a read-only cockpit says why t opens nothing in its own words, not an older tower's.
// The page's modules bind to browser globals at import: those are stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { awayDigest } from '../../src/core/fleet.js';
import { wakeState } from '../../src/core/wake.js';
import { WAKE_MIN_CLAUDE as CORE_WAKE_MIN, versionAtLeast } from '../../src/core/version.js';
import { runCockpit } from '../../src/cli/cockpit/app.js';
import { runTower } from '../../src/cli/tower.js';
import * as commands from '../../src/cli/cockpit/commands.js';
import { reopenLink } from '../../web/js/deeplink.js';

const noop = () => {};
const kept = new Map();
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.window.innerWidth ??= 1440;
globalThis.localStorage = { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop, getElementById: () => null, documentElement: { dataset: {} } };

const { setLang, t } = await import('../../web/js/i18n.js');
const { pendingOf, pendingWhat, pendingTip } = await import('../../web/js/pending.js');
const { directiveFlag } = await import('../../web/js/rack.js');
const { ledgerOutcome } = await import('../../web/js/flow.js');
const { wakeNotes, directiveOutcome, WAKE_MIN_CLAUDE } = await import('../../web/js/ledger.js');
const { itemStanding } = await import('../../web/js/notes.js');

const { deliverOf, openRefusal } = commands;
/** The cockpit's reopening link (its t): one function for the confirm line and the launch. */
const reopenOf = (session) => commands.reopenOf(session);
const MIN = 60_000;
const NOW = T0 + 30 * MIN;
const said = (pieces) => pieces.map((p) => p[1]).join('');
const S = (state, reason, o = {}) => ({ id: 's1', hooked: true, alive: true, headless: false, entrypoint: 'cli', version: '2.1.346', directives: [], ...o, status: { state, reason, basis: 'observed', ...(o.status ?? {}) } });
const POLICY_ON = { wake: { enabled: true, windowMinutes: 60, maxSessions: 8 } };
const POLICY_OFF = { wake: { enabled: false } };
const REST = { state: 'your_turn', reason: 'turn_done' };
const POLLING = { armedAt: NOW - MIN, until: NOW + 30 * MIN, lastPollAt: NOW - 5_000, endsOnQuestion: false };
const wakeOf = (o = {}) => wakeState({ policy: POLICY_ON, hooked: true, version: '2.1.346', status: REST, alive: true, now: NOW, ...o });

// ── B1: one folder for reopening a closed session — where it is now — on the page and in the cockpit ──────────────────
const LAUNCH = { local: true, platform: process.platform, handler: 'registered', off: false };
const START = '/work/shop';
const MOVED = '/work/shop/packages/web';

/** A session that started in /work/shop and moved into packages/web as it ran: its records' cwd moved. */
function movedSession(start = T0) {
  const f = fake({ start, cwd: START }).prompt('웹 패키지의 빌드를 고쳐줘');
  f.cwd = MOVED;
  f.say('웹 패키지로 옮겨 빌드를 봅니다.').tool('Read', { file_path: `${MOVED}/package.json` }, { text: '{}' }).end('빌드를 고쳤습니다.');
  return f;
}

test('B1: the row carries the folder a closed session is reopened in — where it is now, the detail\'s resume.cwd — and the cockpit\'s t builds the page\'s link from it', async () => {
  const f = movedSession();
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const state = new State(tmpDir('centaur-home-'), () => NOW);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => NOW }), now: () => NOW, isAlive: () => false });
  await index.scan();
  const row = index.overview().sessions.find((r) => r.id === f.id);
  const detail = await index.detail(f.id);
  assert.equal(row.cwd, START, 'the row still names where the session started');
  assert.equal(detail.resume.cwd, MOVED, 'the detail resumes where it is now');
  assert.deepEqual(row.resume, detail.resume, 'one source: the row carries the resume the detail does');
  // The page's link (web/js/deck.js: the detail's resume.cwd) and the cockpit's (its row): the same link, in the moved folder.
  const page = reopenLink({ cwd: detail.resume?.cwd ?? detail.cwd ?? '', id: detail.id });
  assert.ok(page.url.includes(encodeURIComponent(MOVED).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)), page.url);
  const closed = { ...row, alive: false };
  assert.equal(openRefusal(closed, LAUNCH, { host: true, platform: process.platform }), null);
  assert.equal(reopenOf(closed).url, page.url, 'the cockpit\'s t opens the folder the page\'s link opens');
});

test('B1: t in a hosting cockpit on a closed session whose cwd moved hands the launcher the link in the folder it moved to, as the page\'s link and y r do', { timeout: 30_000 }, async () => {
  setLang('ko');
  const f = movedSession(Date.now() - 20 * MIN);
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  const out = new EventEmitter();
  Object.assign(out, { isTTY: true, columns: 120, rows: 30, text: '' });
  out.write = (s, cb) => { out.text += s; if (typeof cb === 'function') setImmediate(cb); return true; };
  const inp = new EventEmitter();
  Object.assign(inp, { isTTY: true, setRawMode() {}, resume() {}, pause() {} });
  const c = { t: Date.now(), now: () => c.t, at(ms) { c.t += ms; return c.t; } };
  const opened = [];
  const cockpit = await runCockpit({ root: [root], home, port: 0, out, inp, now: c.now, tickMs: 0, lang: 'ko', env: {}, open: (url) => { opened.push(url); return true; } });
  try {
    await cockpit.settle();
    // Closed (its process seen gone) and the tower's computer able to open a link: laid over what the cockpit reads.
    const index = cockpit.tower.index;
    const own = index.overview.bind(index);
    index.overview = () => { const o = own(); return { ...o, sessions: o.sessions.map((r) => ({ ...r, alive: false })) }; };
    const ownHealth = cockpit.port.health.bind(cockpit.port);
    cockpit.port.health = async () => ({ ...(await ownHealth()), launch: LAUNCH });
    c.at(11_000);
    await cockpit.refresh();
    await cockpit.settle();
    const key = (name, at) => ({ name, text: name.length === 1 ? name : '', at });
    cockpit.press(key('t', c.at(2000)));
    assert.equal(cockpit.view().confirm?.id, 'session.open', cockpit.view().footer.join('\n'));
    c.at(2600);
    for (const d of cockpit.view().confirm.code) cockpit.press(key(d, c.at(120)));
    await cockpit.settle();
    const detail = await index.detail(f.id);
    assert.deepEqual(opened, [reopenLink({ cwd: detail.resume.cwd, id: f.id }).url]);
    assert.ok(opened[0].includes(encodeURIComponent('packages')), `the folder it moved to: ${opened[0]}`);
  } finally { await cockpit.stop(); }
});

// ── B8: a read-only cockpit's t ──────────────────────────────────────────────────────────────────────────────────────
// A read-only cockpit hosts no tower and is attached to none: one that found a tower running and was given no ticket
// (Enter alone at the prompt), or one frame. With no tower running, `centaur cockpit` hosts one (app.js) — so its words
// say what holds in every read-only cockpit, never that no tower runs.
test('B8: a read-only cockpit\'s t says a read-only cockpit opens no terminal, and the way left — never "an older tower", in both languages', () => {
  const closed = { id: '11111111-aaaa-4bbb-8ccc-000000000001', cwd: '/work/app', status: REST, hooked: true, alive: false, headless: false, entrypoint: 'cli' };
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const why = openRefusal(closed, undefined, { host: false, platform: process.platform, readOnly: true });
    assert.equal(why, t('launch.ck.readOnly'), lang);
    assert.notEqual(why, t('launch.ck.none'));
    assert.match(why, lang === 'ko' ? /읽기 전용 콕핏은 터미널을 열지 않습니다/ : /A read-only cockpit opens no terminal/);
    assert.doesNotMatch(why, lang === 'ko' ? /이전 판/ : /older version/);
    assert.match(why, /y r/, `${lang}: the way left: copy the resume command`);
    // Whatever the health says: a read-only cockpit's reader has none of a tower's.
    assert.equal(openRefusal(closed, LAUNCH, { host: false, platform: process.platform, readOnly: true }), t('launch.ck.readOnly'));
    // A cockpit with a tower that says nothing of launching still says that.
    assert.equal(openRefusal(closed, undefined, { host: true, platform: process.platform }), t('launch.ck.none'));
    assert.equal(openRefusal(null, undefined, { readOnly: true }), t('ck.noFocus'));
  }
  setLang('ko');
});

test('B8: t in a read-only cockpit (a tower runs, no ticket given) refuses in the read-only cockpit\'s words, and opens no confirm line', { timeout: 30_000 }, async () => {
  setLang('ko');
  const f = fake({ start: Date.now() - 20 * MIN, cwd: '/work/app' }).prompt('정리해줘').end('정리했습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  const tower = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
  try {
    const out = new EventEmitter();
    Object.assign(out, { isTTY: true, columns: 120, rows: 30, text: '' });
    out.write = (s, cb) => { out.text += s; if (typeof cb === 'function') setImmediate(cb); return true; };
    const inp = new EventEmitter();
    Object.assign(inp, { isTTY: true, setRawMode() {}, resume() {}, pause() {} });
    const c = { t: Date.now(), now: () => c.t, at(ms) { c.t += ms; return c.t; } };
    const opened = [];
    const started = runCockpit({ root: [root], home, out, inp, now: c.now, tickMs: 0, lang: 'ko', env: {}, open: (url) => { opened.push(url); return true; } });
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    inp.emit('data', '\r');
    const cockpit = await started;
    try {
      await cockpit.settle();
      assert.equal(cockpit.mode, 'read-only');
      cockpit.press({ name: 't', text: 't', at: c.at(2000) });
      assert.equal(cockpit.view().confirm, null, 'no confirm line');
      assert.ok(cockpit.view().footer.some((r) => r.includes(t('launch.ck.readOnly').slice(0, 12))), cockpit.view().footer.join('\n'));
      assert.ok(!cockpit.view().footer.some((r) => r.includes(t('launch.ck.none').slice(0, 12))), cockpit.view().footer.join('\n'));
      assert.deepEqual(opened, []);
    } finally { await cockpit.stop(); }
  } finally { await tower.stop(); }
});
