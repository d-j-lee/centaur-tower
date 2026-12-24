// The assisting session's routes (src/server/routes/assist.js): off unless the policy turns it on; a run sends only
// the exact bytes a preview showed; one at a time, so many an hour, from this machine unless the policy says otherwise;
// what comes back is kept masked, the last 20, and marked as read from disk after a restart. The fake `claude`
// (CENTAUR_CLAUDE) answers; the real one is never run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State, DEFAULT_CONFIG } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { createAuth } from '../../src/server/auth.js';
import { openPilot } from '../../src/store/pilotdesk.js';
import { partitionId } from '../../src/core/partition.js';
import { killAll, liveRuns, systemPrompt } from '../../src/assist/run.js';
import { AssistLog, KEPT, FLEET, sessionScope } from '../../src/store/assistlog.js';
import { runDoctor } from '../../src/cli/doctor.js';
import { getLang, setLang, tOr } from '../../web/js/i18n.js';
import { ko as assistKo, en as assistEn } from '../../web/js/strings/assist.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(HERE, '..', '..', 'web');
const FAKE = path.join(HERE, '..', 'fixtures', process.platform === 'win32' ? 'fake-claude.cmd' : 'fake-claude.mjs');
process.env.CENTAUR_CLAUDE = FAKE;
process.env.FAKE_CLAUDE_MODE = 'ok';
test.after(() => killAll());

const on = (over = {}) => ({ assist: { ...DEFAULT_CONFIG.assist, enabled: true, ...over } });
/** Whether this machine lets the test make a symbolic link: Windows asks for a privilege or Developer Mode. */
const LINKS = (() => {
  const dir = tmpDir('centaur-link-');
  try { fs.symlinkSync(path.join(dir, 'to'), path.join(dir, 'from')); return true; } catch (err) { if (process.platform === 'win32') return false; throw err; }
})();

/**
 * A tower over one session, with the policy the test gives (or a function that gives the policy in force now), listening
 * where it says; `home` carries over a restart; `clock` is the tower's own (the routes' `ctx.now`: the time a preview
 * is kept for, the hour a run is counted in), the computer's unless given.
 */
async function boot(t, { policy = null, listen = '127.0.0.1', root = null, home = null, sessions: given = null, clock = undefined } = {}) {
  let sessions = null;
  if (!root) {
    root = tmpDir('centaur-claude-');
    sessions = given ?? [fake().prompt('결제 모듈을 리팩터링해줘 password=hunter2hunter2').tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('끝났습니다 T1')];
    writeTree(root, sessions);
  }
  const now = () => T0 + 10 * 60_000;
  const state = new State(home ?? tmpDir('centaur-home-'), now);
  if (policy) { const real = state.config.bind(state); state.config = () => ({ ...real(), ...(typeof policy === 'function' ? policy() : policy) }); }
  const desk = new Desk({ state, clock: now });
  const index = new Index({ roots: [root], state, desk, now, isAlive: () => true });
  await index.scan();
  const auth = createAuth();
  const tower = createTower({ index, state, desk, webDir: WEB, auth, clock, log: () => {} });
  await tower.ready;
  await new Promise((resolve) => tower.server.listen(0, listen, resolve));
  t.after(() => tower.close());
  const base = `http://127.0.0.1:${tower.server.address().port}`;
  const page = { 'x-centaur-token': auth.token };
  const call = (p, init = {}, who = page) => fetch(base + p, { ...init, headers: { ...who, ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers } });
  const id = sessions?.[0].id ?? [...index.entries.keys()][0];
  return { call, id, state, root, home: state.home, auth, base, index, tower };
}

const json = async (res) => ({ status: res.status, body: await res.json() });

const realFetch = globalThis.fetch;
/**
 * The page's own client (web/js/api.js) in Node, against this tower: the browser globals it binds to at import, stubbed;
 * its paths, which are relative, resolved against the tower; the page's token where the page keeps it. `asked` holds
 * every path it asked for.
 */
async function pageApi(t, b) {
  const noop = () => {};
  globalThis.window ??= { preact: { h: noop, render: noop }, htm: { bind: () => noop }, preactHooks: {} };
  globalThis.localStorage = { getItem: (key) => (key === 'centaur.token' ? b.auth.token : null), setItem: noop };
  globalThis.document ??= { activeElement: null };
  const asked = [];
  globalThis.fetch = (url, init) => {
    const u = String(url);
    if (/^https?:/.test(u)) return realFetch(u, init);
    asked.push(u);
    return realFetch(`${b.base}/${u}`, init);
  };
  t.after(() => { globalThis.fetch = realFetch; });
  return { ...(await import('../../web/js/api.js')), asked };
}
const preview = (b, q = '') => b.call(`/api/sessions/${b.id}/assist/preview${q}`).then(json);
const run = (b, sha) => b.call(`/api/sessions/${b.id}/assist`, { method: 'POST', body: JSON.stringify({ sha }) }).then(json);
const list = (b) => b.call(`/api/sessions/${b.id}/assist`).then(json);
async function settled(b, runId) {
  for (let i = 0; i < 400; i += 1) {
    const { body } = await list(b);
    const got = body.find((r) => r.runId === runId);
    if (got) return got;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('the run did not finish');
}

test('assist is off by default: preview and run refuse with assist_off', async (t) => {
  const b = await boot(t);
  const p = await preview(b);
  assert.equal(p.status, 403);
  assert.equal(p.body.code, 'assist_off');
  const r = await run(b, 'a'.repeat(64));
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'assist_off');
  assert.equal((await b.call('/api/assist/fleet/preview').then(json)).body.code, 'assist_off');
});

test('preview: the exact bytes, masked, with their size, mask count, sha, model and cap; the run sends those bytes and keeps a masked answer', async (t) => {
  const b = await boot(t, { policy: on({ model: 'test-model', maxUsdPerRun: 0.25 }) });
  const p = await preview(b, '?kind=brief&ask=' + encodeURIComponent('what next? token=hunter2hunter2'));
  assert.equal(p.status, 200);
  const { stdin, chars, masked, sha, model, maxUsd } = p.body;
  assert.equal(chars, stdin.length);
  assert.ok(!stdin.includes('hunter2hunter2'), 'masked, the ask too');
  assert.ok(masked >= 2);
  assert.match(sha, /^[0-9a-f]{64}$/);
  assert.equal(model, 'test-model');
  assert.equal(maxUsd, 0.25);
  assert.match(p.body.system, /⟦q:/, 'the system prompt is shown too');
  assert.equal(p.body.claude, true);
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  process.env.FAKE_CLAUDE_LOG = log;
  t.after(() => { delete process.env.FAKE_CLAUDE_LOG; });
  const r = await run(b, sha);
  assert.equal(r.status, 202);
  assert.match(r.body.runId, /^[0-9a-f-]{36}$/);
  const rec = await settled(b, r.body.runId);
  const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.equal(seen.stdin, stdin, 'byte for byte what the preview showed');
  assert.equal(seen.argv[seen.argv.indexOf('--model') + 1], 'test-model');
  assert.equal(seen.argv[seen.argv.indexOf('--max-budget-usd') + 1], '0.25');
  assert.equal(rec.error, null);
  assert.equal(rec.kind, 'brief');
  assert.equal(rec.model, 'test-model');
  assert.equal(rec.costUsd, 0.0123);
  assert.equal(rec.fromDisk, false);
  assert.deepEqual(rec.stale, { turns: 0 });
  assert.equal(rec.basis.turn, 1);
  assert.equal(typeof rec.citations.total, 'number');
  assert.equal(rec.by, 'page');
  const file = path.join(b.home, 'assist', `session-${b.id}.jsonl`);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('preview: a mail address in the session, the question and a memo goes as ‹email› — the policy\'s pilot switch on or off (D114)', async (t) => {
  for (const pilot of [false, true]) {
    const b = await boot(t, { policy: { ...on(), pilot: { enabled: pilot } }, sessions: [fake().prompt('kim.lee@example.co.kr 에게 결제 오류를 알려줘').end('보냈습니다')] });
    assert.equal((await b.call(`/api/sessions/${b.id}/memos`, { method: 'POST', body: JSON.stringify({ text: 'park@example.com 과 상의할 것' }) })).status, 201);
    const p = await preview(b, `?kind=brief&memos=1&ask=${encodeURIComponent('lee@example.org 은 누구?')}`);
    assert.equal(p.status, 200);
    for (const address of ['kim.lee@example.co.kr', 'park@example.com', 'lee@example.org']) assert.ok(!p.body.stdin.includes(address), `${pilot}: ${address}`);
    assert.ok(p.body.stdin.includes('‹email›'), String(pilot));
    const fleet = await b.call('/api/assist/fleet/preview?ask=x').then(json);
    assert.equal(fleet.status, 200);
    assert.ok(!fleet.body.stdin.includes('kim.lee@example.co.kr'), `${pilot}: the fleet's digest too`);
  }
});

test('preview: a mail address that runs across the digest\'s cut of a prompt or a memo (400 characters) leaves no fragment — the session and the memos are masked for mail before they are cut (D114)', async (t) => {
  // The digest keeps 399 characters of each: unmasked, 14 of the address would be left, which no rule reads as one.
  const across = (fill) => `${fill.repeat(384)} kim.lee@example.co.kr tail`;
  const b = await boot(t, { policy: on(), sessions: [fake().prompt(across('a')).end('보냈습니다')] });
  assert.equal((await b.call(`/api/sessions/${b.id}/memos`, { method: 'POST', body: JSON.stringify({ text: across('m') }) })).status, 201);
  const p = await preview(b, '?kind=brief&memos=1');
  assert.equal(p.status, 200);
  assert.ok(p.body.stdin.includes(`${'a'.repeat(384)} ‹email›`), 'the prompt, with the address masked whole');
  assert.ok(p.body.stdin.includes(`${'m'.repeat(384)} ‹email›`), 'the memo, with the address masked whole');
  assert.ok(!p.body.stdin.includes('kim.lee@'));
});

test('the system prompts: wherever one tells the model what ‹redacted› is, the same sentence says ‹email› — an address like user@host, mail or not, is a masked value too, not to be guessed (D114)', () => {
  const kinds = [...new Set(fs.readdirSync(path.join(HERE, '..', '..', 'src', 'assist', 'prompts')).map((f) => f.split('.')[0]))];
  assert.deepEqual(kinds.sort(), ['brief', 'decide', 'drift', 'fleet']);
  for (const kind of kinds) {
    for (const lang of ['ko', 'en']) {
      const said = systemPrompt(kind, lang).split('\n').filter((line) => line.includes('‹redacted›'));
      assert.ok(said.length > 0, `${kind}.${lang} says what ‹redacted› is`);
      for (const line of said) assert.ok(line.includes('‹email›'), `${kind}.${lang}: ${line}`);
      for (const line of said) assert.ok(line.includes('user@host'), `${kind}.${lang} says ‹email› is an address like user@host, not necessarily a mail address: ${line}`);
    }
  }
});

test('a preview this tower did not show for this in the last ten minutes — a sha it never gave, one for the fleet, one older than ten minutes, one from before a restart — is 409 preview_unknown, not stale_preview: nothing it was shown under changed', async (t) => {
  let at = Date.now();
  const b = await boot(t, { policy: on(), clock: () => at });
  const r = await run(b, 'f'.repeat(64));
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'preview_unknown');
  const fleet = await b.call('/api/assist/fleet/preview').then(json);
  assert.equal(fleet.status, 200);
  assert.equal((await run(b, fleet.body.sha)).body.code, 'preview_unknown', 'a fleet preview does not send for a session');
  assert.equal((await run(b, 42)).body.code, 'preview_unknown');
  // Older than ten minutes: forgotten.
  const old = await preview(b);
  at += 10 * 60_000 + 1;
  const late = await run(b, old.body.sha);
  assert.equal(late.status, 409, JSON.stringify(late.body));
  assert.equal(late.body.code, 'preview_unknown');
  assert.match(late.body.error, /older than ten minutes/);
  // Shown by the tower before this one (a restart over the same state directory): unknown here.
  const shown = await preview(b);
  const again = await boot(t, { policy: on(), root: b.root, home: b.home, clock: () => at });
  const restarted = await run(again, shown.body.sha);
  assert.equal(restarted.status, 409, JSON.stringify(restarted.body));
  assert.equal(restarted.body.code, 'preview_unknown');
  assert.equal(liveRuns(), 0, 'nothing ran');
});

test('a preview is sent once: sent again a moment later (a double click, a second tab), or again after it was refused as stale, it is 409 preview_unknown, and neither the tower nor the page claims the tower never showed it', async (t) => {
  const home = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ assist: { enabled: true } }));
  const b = await boot(t, { home });
  const p = await preview(b);
  const first = await run(b, p.body.sha);
  assert.equal(first.status, 202, JSON.stringify(first.body));
  const second = await run(b, p.body.sha);
  assert.deepEqual([second.status, second.body.code], [409, 'preview_unknown'], JSON.stringify(second.body));
  await settled(b, first.body.runId);
  // Refused as stale (the policy file was written), then sent again: the refusal used it up.
  const q = await preview(b);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ assist: { enabled: true }, gate: { timeoutSec: 30 } }));
  assert.equal((await run(b, q.body.sha)).body.code, 'stale_preview');
  const retry = await run(b, q.body.sha);
  assert.deepEqual([retry.status, retry.body.code], [409, 'preview_unknown'], JSON.stringify(retry.body));
  // What each says holds for every way here: it names being sent once, and does not claim the tower never showed it.
  for (const said of [second.body.error, retry.body.error]) {
    assert.match(said, /sent once/);
    assert.match(said, /already sent/);
    assert.doesNotMatch(said, /not one this tower showed/);
    assert.match(said, /preview again$/);
  }
  const noop = () => {};
  globalThis.window ??= { preact: { h: noop, render: noop }, htm: { bind: () => noop }, preactHooks: {} };   // as pageApi binds the page's modules
  const { explain } = await import('../../web/js/format.js');
  const was = getLang();
  t.after(() => setLang(was));
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const words = explain({ status: 409, code: second.body.code, message: second.body.error });
    assert.match(words, lang === 'ko' ? /한 번만/ : /sent once/, `${lang}: a preview is sent once`);
    assert.match(words, lang === 'ko' ? /이미 보냈/ : /already sent/, `${lang}: it may have been sent already`);
    assert.doesNotMatch(words, lang === 'ko' ? /보여 준 미리보기가 아닙니다/ : /not a preview this tower showed/, `${lang}: it does not say the tower never showed it`);
  }
});

test('a kind the session routes do not take (the fleet\'s, say) is 400 assist_kind, and the page\'s client words it in the page\'s language', async (t) => {
  const b = await boot(t, { policy: on() });
  const { api, ApiError } = await pageApi(t, b);
  const { explain } = await import('../../web/js/format.js');
  const was = getLang();
  t.after(() => setLang(was));
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const err = await api.assistPreview(b.id, 'fleet', '').then(() => null, (e) => e);
    assert.ok(err instanceof ApiError, lang);
    assert.deepEqual([err.status, err.code], [400, 'assist_kind'], lang);
    assert.equal(explain(err), tOr('err.code.assist_kind', null), `${lang}: the page's words, not the tower's English`);
  }
  assert.ok(assistKo['err.code.assist_kind'] && assistEn['err.code.assist_kind'], 'worded with the other assist refusals');
});

test('the page words an unknown preview by the ways a preview is gone (sent once, refused, pushed out, ten minutes, a restart), and a stale one by what changed (CLAUDE.md rule 10)', async (t) => {
  const noop = () => {};
  globalThis.window ??= { preact: { h: noop, render: noop }, htm: { bind: () => noop }, preactHooks: {} };   // as pageApi binds the page's modules
  const { explain } = await import('../../web/js/format.js');
  const was = getLang();
  t.after(() => setLang(was));
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const unknown = explain({ status: 409, code: 'preview_unknown', message: 'x' });
    assert.equal(unknown, tOr('err.code.preview_unknown', null), lang);
    for (const way of lang === 'ko' ? [/한 번만/, /이미 보냈/, /거절/, /밀려/, /10분/, /다시 시작/, /다시 미리 보/] : [/sent once/, /already sent/, /refused/, /pushed out/, /ten minutes/, /restarted/, /Preview again/]) {
      assert.match(unknown, way, `${lang}: ${way}`);
    }
    assert.doesNotMatch(unknown, lang === 'ko' ? /정책|한도/ : /policy|cap/, `${lang}: it blames no policy and no cap`);
    // That a preview is sent once is said on its own, not as the cause of every way after it (an expiry or a restart is not
    // caused by it): in Korean no "-어서" joins it to them.
    if (lang === 'ko') {
      assert.doesNotMatch(unknown, /한 번만 보낼 수 있어서/, unknown);
      assert.match(unknown, /한 번만 보낼 수 있습니다\. /, unknown);
    }
    const stale = explain({ status: 409, code: 'stale_preview', message: 'x' });
    assert.match(stale, lang === 'ko' ? /정책 파일/ : /policy file/, `${lang}: a stale preview names what may have changed`);
  }
  assert.ok(assistKo['err.code.preview_unknown'] && assistEn['err.code.preview_unknown'], 'worded with the other assist refusals');
});

test('one at a time: a second run while one is going is 409 assist_busy', async (t) => {
  const b = await boot(t, { policy: on() });
  process.env.FAKE_CLAUDE_MODE = 'hang';
  t.after(() => { process.env.FAKE_CLAUDE_MODE = 'ok'; killAll(); });
  const first = await run(b, (await preview(b)).body.sha);
  assert.equal(first.status, 202);
  const second = await run(b, (await preview(b)).body.sha);
  assert.equal(second.status, 409);
  assert.equal(second.body.code, 'assist_busy');
  const fleet = await b.call('/api/assist/fleet', { method: 'POST', body: JSON.stringify({ sha: (await b.call('/api/assist/fleet/preview').then(json)).body.sha }) }).then(json);
  assert.equal(fleet.body.code, 'assist_busy', 'one at a time across the fleet too');
});

test('so many an hour: a preview over assist.maxRunsPerHour is 429 assist_rate, and a preview made before the cap was reached is stale', async (t) => {
  const b = await boot(t, { policy: on({ maxRunsPerHour: 1 }) });
  const early = (await preview(b)).body.sha;
  const first = await run(b, (await preview(b)).body.sha);
  assert.equal(first.status, 202);
  await settled(b, first.body.runId);
  const second = await preview(b);
  assert.equal(second.status, 429);
  assert.equal(second.body.code, 'assist_rate');
  assert.equal(second.body.limit, 1);
  const late = await run(b, early);
  assert.equal(late.status, 409, 'what the earlier preview showed (a run left this hour) no longer holds');
  assert.equal(late.body.code, 'stale_preview');
  assert.match(late.body.error, /assist\.maxRunsPerHour/, 'stale because the cap was reached, not for some other reason');
  assert.equal((await list(b)).body.length, 1, 'no second run was started');
});

test('so many an hour, counted at the send: a fresh preview sent after another process spent the cap is refused, and nothing starts', async (t) => {
  const b = await boot(t, { policy: on({ maxRunsPerHour: 1 }) });
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  process.env.FAKE_CLAUDE_LOG = log;
  t.after(() => { delete process.env.FAKE_CLAUDE_LOG; });
  const fresh = await preview(b);
  assert.equal(fresh.status, 200);
  assert.equal(fresh.body.runsLeft, 1);
  // Another process over the same state directory (`centaur brief`, a second tower) runs once in the meantime. The
  // tower here counts the hour by the real clock (boot gives it none of its own).
  const now = Date.now();
  new AssistLog(b.home).noteRun(now);
  const r = await run(b, fresh.body.sha);
  assert.equal(r.status, 409, 'over the cap at the send: refused, though this tower showed the preview a moment ago');
  assert.equal(r.body.code, 'stale_preview');
  assert.match(r.body.error, /assist\.maxRunsPerHour/);
  assert.equal(fs.existsSync(log), false, 'nothing was started');
  assert.deepEqual((await list(b)).body, []);
  assert.equal(new AssistLog(b.home).runsSince(now).length, 1, 'and nothing more was counted');
});

test('beyond loopback: 403 loopback_only unless assist.remote says so', async (t) => {
  const b = await boot(t, { policy: on(), listen: '0.0.0.0' });
  const p = await preview(b);
  assert.equal(p.status, 403);
  assert.equal(p.body.code, 'loopback_only');
  const r = await run(b, 'a'.repeat(64));
  assert.equal(r.body.code, 'loopback_only');
  const remote = await boot(t, { policy: on({ remote: true }), listen: '0.0.0.0' });
  assert.equal((await preview(remote)).status, 200);
});

test('/api/health says whether assist is on and whether this caller may reach it, before any preview is asked for', async (t) => {
  const health = async (b) => (await b.call('/api/health').then(json)).body.assist;
  assert.deepEqual(await health(await boot(t)), { enabled: false, reachable: true }, 'off by default; from this machine the routes are reachable');
  assert.deepEqual(await health(await boot(t, { policy: on() })), { enabled: true, reachable: true });
  assert.deepEqual(await health(await boot(t, { policy: on(), listen: '0.0.0.0' })), { enabled: true, reachable: false }, 'beyond loopback the preview would be 403 loopback_only');
  assert.deepEqual(await health(await boot(t, { policy: on({ remote: true }), listen: '0.0.0.0' })), { enabled: true, reachable: true });
});

test('the door: no credential is 401, a foreign Origin is 403 — the routes are registered acts like any other', async (t) => {
  const b = await boot(t, { policy: on() });
  assert.equal((await b.call(`/api/sessions/${b.id}/assist/preview`, {}, {})).status, 401);
  const foreign = await b.call(`/api/sessions/${b.id}/assist`, { method: 'POST', body: JSON.stringify({ sha: 'x' }), headers: { origin: 'http://evil.example' } }).then(json);
  assert.equal(foreign.status, 403);
  assert.equal(foreign.body.code, 'origin_refused');
  assert.equal((await b.call('/api/sessions/nope/assist/preview').then(json)).status, 404);
});

test('history: the last 20 are kept, and after a restart they are marked as read from disk', async (t) => {
  const home = tmpDir('centaur-home-');
  const first = await boot(t, { policy: on(), home });
  const log = new AssistLog(home);
  for (let i = 0; i < KEPT + 5; i += 1) log.append(sessionScope(first.id), { runId: `r${i}`, kind: 'brief', at: T0 + i, text: `answer ${i}`, citations: { total: 0, missing: 0 }, basis: { turn: 1, line: 1, at: T0 }, error: null });
  const r = await run(first, (await preview(first)).body.sha);
  await settled(first, r.body.runId);
  const listed = (await list(first)).body;
  assert.equal(listed.length, KEPT);
  assert.equal(listed.at(-1).runId, r.body.runId);
  assert.equal(listed.at(-1).fromDisk, false, 'this tower ran it');
  assert.ok(listed.slice(0, -1).every((x) => x.fromDisk === true));
  const again = await boot(t, { policy: on(), home, root: first.root });
  const after = (await list(again)).body;
  assert.equal(after.length, KEPT);
  assert.ok(after.every((x) => x.fromDisk === true), 'a restarted tower did not run any of them');
});

test('fleet: preview and run over every session, kept apart from the sessions\' own', async (t) => {
  const b = await boot(t, { policy: on() });
  const p = await b.call('/api/assist/fleet/preview').then(json);
  assert.equal(p.status, 200);
  assert.match(p.body.stdin, /- S1 /);
  const r = await b.call('/api/assist/fleet', { method: 'POST', body: JSON.stringify({ sha: p.body.sha }) }).then(json);
  assert.equal(r.status, 202);
  let got = null;
  for (let i = 0; i < 400 && !got; i += 1) {
    got = (await b.call('/api/assist/fleet').then(json)).body.find((x) => x.runId === r.body.runId) ?? null;
    if (!got) await new Promise((res) => setTimeout(res, 25));
  }
  assert.equal(got.kind, 'fleet');
  assert.deepEqual((await list(b)).body, []);
});


// ── the preview fixes the run (I4) ──────────────────────────────────────────────────────────────────────────────

test('the preview fixes the run: what it shows (model, cost cap, time cap, setting sources) is what runs, and a policy changed since is 409 stale_preview', async (t) => {
  let policy = on({ model: 'shown-model', maxUsdPerRun: 0.1, timeoutSec: 30, settingSources: 'user' });
  const b = await boot(t, { policy: () => policy });
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  process.env.FAKE_CLAUDE_LOG = log;
  t.after(() => { delete process.env.FAKE_CLAUDE_LOG; });
  const shown = await preview(b);
  assert.equal(shown.status, 200);
  assert.deepEqual([shown.body.model, shown.body.maxUsd, shown.body.timeoutSec, shown.body.settingSources], ['shown-model', 0.1, 30, 'user']);
  for (const change of [{ model: 'other-model' }, { maxUsdPerRun: 5 }, { timeoutSec: 600 }, { settingSources: 'user,project' }]) {
    policy = on({ model: 'shown-model', maxUsdPerRun: 0.1, timeoutSec: 30, settingSources: 'user' });
    const p = await preview(b);
    policy = { assist: { ...policy.assist, ...change } };
    const r = await run(b, p.body.sha);
    assert.equal(r.status, 409, JSON.stringify(change));
    assert.equal(r.body.code, 'stale_preview', JSON.stringify(change));
  }
  assert.equal(fs.existsSync(log), false, 'nothing was started');
  // Unchanged: the run takes the values the preview showed.
  policy = on({ model: 'shown-model', maxUsdPerRun: 0.1, timeoutSec: 30, settingSources: 'user' });
  const r = await run(b, (await preview(b)).body.sha);
  assert.equal(r.status, 202);
  await settled(b, r.body.runId);
  const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.equal(seen.argv[seen.argv.indexOf('--model') + 1], 'shown-model');
  assert.equal(seen.argv[seen.argv.indexOf('--max-budget-usd') + 1], '0.1');
  assert.equal(seen.argv[seen.argv.indexOf('--setting-sources') + 1], 'user');
});

test('assist.enabled turned off after a preview: that preview is stale (409); with no preview, off is 403 assist_off', async (t) => {
  let policy = on();
  const b = await boot(t, { policy: () => policy });
  const p = await preview(b);
  policy = { assist: { ...policy.assist, enabled: false } };
  const r = await run(b, p.body.sha);
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'stale_preview');
  const again = await preview(b);
  assert.equal(again.status, 403, 'previewing again says why');
  assert.equal(again.body.code, 'assist_off');
});

test('assist.enabled turned off and on again after a preview: that preview is stale (409), though the policy reads as it did then — the file was written since', async (t) => {
  const home = tmpDir('centaur-home-');
  const file = path.join(home, 'config.json');
  // Each write is a human's edit, seconds after the one before: its modification time says so, whatever the grain of
  // the file system's clock.
  let at = Math.floor(T0 / 1000);
  const write = (policy) => { fs.writeFileSync(file, JSON.stringify(policy)); at += 5; fs.utimesSync(file, at, at); };
  write({ assist: { enabled: true } });
  const b = await boot(t, { home });
  const p = await preview(b);
  assert.equal(p.status, 200);
  write({ assist: { enabled: false } });
  write({ assist: { enabled: true } });
  const r = await run(b, p.body.sha);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.code, 'stale_preview');
  // The tower knows that the file was written, not what it said in between: any write since the preview makes it stale.
  const q = await preview(b);
  write({ assist: { enabled: true }, gate: { timeoutSec: 30 } });
  const r2 = await run(b, q.body.sha);
  assert.equal(r2.status, 409, JSON.stringify(r2.body));
  assert.equal(r2.body.code, 'stale_preview');
  // Previewed again, it runs.
  const ok = await run(b, (await preview(b)).body.sha);
  assert.equal(ok.status, 202, JSON.stringify(ok.body));
  await settled(b, ok.body.runId);
});

test('a policy file that is a symbolic link, pointed at an "off" file after a preview and back again: that preview is stale (409), though the file it reads is the one it read', { skip: !LINKS && 'symbolic links need a privilege (or Developer Mode) on Windows' }, async (t) => {
  // People keep the policy with their dotfiles, as a link the tower follows; a dotfile manager switches it by pointing
  // the link elsewhere. Pointing it back reads the very file it read before, untouched: only the link itself changed.
  const home = tmpDir('centaur-home-');
  const dot = tmpDir('centaur-dotfiles-');
  const onFile = path.join(dot, 'assist-on.json');
  const offFile = path.join(dot, 'assist-off.json');
  fs.writeFileSync(onFile, JSON.stringify({ assist: { enabled: true } }));
  fs.writeFileSync(offFile, JSON.stringify({ assist: { enabled: false } }));
  const link = path.join(home, 'config.json');
  const point = (to) => { fs.rmSync(link, { force: true }); fs.symlinkSync(to, link); };
  point(onFile);
  const b = await boot(t, { home });
  const p = await preview(b);
  assert.equal(p.status, 200, JSON.stringify(p.body));
  point(offFile);
  assert.equal(b.state.config().assist.enabled, false, 'off in between');
  point(onFile);
  const r = await run(b, p.body.sha);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.code, 'stale_preview');
  // A link pointed one step further along (config.json → current.json → the file) is watched link by link.
  const current = path.join(dot, 'current.json');
  fs.symlinkSync(onFile, current);
  point(current);
  const q = await preview(b);
  fs.rmSync(current); fs.symlinkSync(offFile, current);
  fs.rmSync(current); fs.symlinkSync(onFile, current);
  const r2 = await run(b, q.body.sha);
  assert.equal(r2.status, 409, JSON.stringify(r2.body));
  assert.equal(r2.body.code, 'stale_preview');
  // Read, not changed: a preview through the links still runs.
  const ok = await run(b, (await preview(b)).body.sha);
  assert.equal(ok.status, 202, JSON.stringify(ok.body));
  await settled(b, ok.body.runId);
});

test('the state directory reached through a directory link, its config.json a relative link that climbs out with "..": the policy file written in place (off, then on) after a preview makes that preview stale (409)', { skip: !LINKS && 'symbolic links need a privilege (or Developer Mode) on Windows' }, async (t) => {
  // ~/.centaur is a link to <data>/centaur, whose config.json is ../dotfiles/centaur.json. The system finds that from the
  // link's real directory (<data>), not from the name it was reached by: read as text from ~, it would name a file
  // beside ~ instead (here one is there, a decoy that never changes).
  const base = tmpDir('centaur-linked-');
  const real = path.join(base, 'data', 'centaur');
  const policy = path.join(base, 'data', 'dotfiles', 'centaur.json');
  fs.mkdirSync(real, { recursive: true });
  fs.mkdirSync(path.dirname(policy), { recursive: true });
  fs.mkdirSync(path.join(base, 'home', 'dotfiles'), { recursive: true });
  fs.writeFileSync(path.join(base, 'home', 'dotfiles', 'centaur.json'), JSON.stringify({ assist: { enabled: true } }));
  let at = Math.floor(T0 / 1000);
  const write = (p) => { fs.writeFileSync(policy, JSON.stringify(p)); at += 5; fs.utimesSync(policy, at, at); };
  write({ assist: { enabled: true }, gate: { timeoutSec: 30 } });
  fs.symlinkSync(path.join('..', 'dotfiles', 'centaur.json'), path.join(real, 'config.json'));
  const home = path.join(base, 'home', '.centaur');
  fs.symlinkSync(real, home, 'dir');
  const b = await boot(t, { home });
  if (b.state.config().gate.timeoutSec !== 30) { t.skip('this system resolves a relative link from the name it was reached by, not from its real directory'); return; }
  const p = await preview(b);
  assert.equal(p.status, 200, JSON.stringify(p.body));
  write({ assist: { enabled: false }, gate: { timeoutSec: 30 } });
  assert.equal(b.state.config().assist.enabled, false, 'off in between');
  write({ assist: { enabled: true }, gate: { timeoutSec: 30 } });
  const r = await run(b, p.body.sha);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.code, 'stale_preview');
  // Read, not changed: a preview through the links still runs.
  const ok = await run(b, (await preview(b)).body.sha);
  assert.equal(ok.status, 202, JSON.stringify(ok.body));
  await settled(b, ok.body.runId);
});

test('a directory link on the way to the policy file (profiles/current → on/ or off/), or the state directory\'s own link, pointed elsewhere after a preview and back: that preview is stale (409)', { skip: !LINKS && 'symbolic links need a privilege (or Developer Mode) on Windows' }, async (t) => {
  // A dotfile manager switches profiles by pointing one directory link: config.json → profiles/current/config.json. Pointed
  // back, the file read is the very one read at the preview; only the directory link was made again.
  const home = tmpDir('centaur-home-');
  const prof = tmpDir('centaur-profiles-');
  for (const [name, enabled] of [['on', true], ['off', false]]) {
    fs.mkdirSync(path.join(prof, name));
    fs.writeFileSync(path.join(prof, name, 'config.json'), JSON.stringify({ assist: { enabled } }));
  }
  const relink = (link, to) => { fs.rmSync(link, { force: true }); fs.symlinkSync(to, link, 'dir'); };
  const current = path.join(prof, 'current');
  relink(current, path.join(prof, 'on'));
  fs.symlinkSync(path.join(current, 'config.json'), path.join(home, 'config.json'));
  const b = await boot(t, { home });
  const p = await preview(b);
  assert.equal(p.status, 200, JSON.stringify(p.body));
  relink(current, path.join(prof, 'off'));
  assert.equal(b.state.config().assist.enabled, false, 'off in between');
  relink(current, path.join(prof, 'on'));
  const r = await run(b, p.body.sha);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.code, 'stale_preview');
  // A link above the name: the state directory itself, a link pointed at another state directory and back.
  const states = tmpDir('centaur-states-');
  for (const [name, enabled] of [['a', true], ['b', false]]) {
    fs.mkdirSync(path.join(states, name));
    fs.writeFileSync(path.join(states, name, 'config.json'), JSON.stringify({ assist: { enabled } }));
  }
  const linked = path.join(states, 'home');
  relink(linked, path.join(states, 'a'));
  const c = await boot(t, { home: linked });
  const q = await preview(c);
  assert.equal(q.status, 200, JSON.stringify(q.body));
  relink(linked, path.join(states, 'b'));
  relink(linked, path.join(states, 'a'));
  const r2 = await run(c, q.body.sha);
  assert.equal(r2.status, 409, JSON.stringify(r2.body));
  assert.equal(r2.body.code, 'stale_preview');
  // Read, not changed: a preview through the links still runs.
  const ok = await run(b, (await preview(b)).body.sha);
  assert.equal(ok.status, 202, JSON.stringify(ok.body));
  await settled(b, ok.body.runId);
});

// chmod on Windows only flips the read-only flag; what it does to the change time there is not what this pins.
test('the policy file\'s permissions changed after a preview, its bytes untouched: that preview is stale (409), and the refusal says the file changed, not that it was written', { skip: process.platform === 'win32' && 'POSIX permissions' }, async (t) => {
  const home = tmpDir('centaur-home-');
  const file = path.join(home, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ assist: { enabled: true } }));
  const b = await boot(t, { home });
  // Read, not changed: the preview still runs.
  const read = await preview(b);
  fs.readFileSync(file);
  const ok = await run(b, read.body.sha);
  assert.equal(ok.status, 202, JSON.stringify(ok.body));
  await settled(b, ok.body.runId);
  // Only the permissions change. The stamp cannot tell that from a write that put the modification time back (cp -p), so
  // it is stale all the same; what it says must not claim a write that did not happen.
  const p = await preview(b);
  fs.chmodSync(file, 0o600);
  const r = await run(b, p.body.sha);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.code, 'stale_preview');
  assert.match(r.body.error, /policy file changed after this preview/);
  assert.match(r.body.error, /permissions/);
  assert.doesNotMatch(r.body.error, /was written/);
});

// ── one run at a time per state directory, across processes ────────────────────────────────────────────────

const ASSISTLOG = pathToFileURL(path.join(HERE, '..', '..', 'src', 'store', 'assistlog.js')).href;
/** Another process that takes the run lock of `home` and holds it until it is told to let go (or is killed). */
async function holder(home) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    const { AssistLog } = await import(${JSON.stringify(ASSISTLOG)});
    const lock = new AssistLog(${JSON.stringify(home)}).lock(Date.now());
    process.stdout.write('held\\n');
    process.stdin.on('data', () => { lock.release(); process.exit(0); });
  `], { stdio: ['pipe', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('exit', (c) => reject(new Error(`holder exited ${c}`))); });
  return child;
}

test('one run at a time per state directory: a lock another process holds is 409 assist_busy; when that process is gone, the lock is stale', async (t) => {
  const b = await boot(t, { policy: on() });
  const child = await holder(b.home);
  t.after(() => child.kill('SIGKILL'));
  const busy = await run(b, (await preview(b)).body.sha);
  assert.equal(busy.status, 409);
  assert.equal(busy.body.code, 'assist_busy');
  assert.equal(new AssistLog(b.home).runsSince(T0 + 10 * 60_000).length, 0, 'nothing was counted');
  // Killed, it never let go: the lock names a pid that is gone.
  child.kill('SIGKILL');
  await new Promise((resolve) => child.once('exit', resolve));
  const ok = await run(b, (await preview(b)).body.sha);
  assert.equal(ok.status, 202, JSON.stringify(ok.body));
  await settled(b, ok.body.runId);
  assert.equal(fs.existsSync(path.join(b.home, 'assist', 'run.lock')), false, 'let go after the record');
});

test('a run lock taken in another pid namespace is held: 409 assist_lock_elsewhere — its own code, whose words name the file, the container or host, and doctor, where assist_busy\'s say to try again in a moment — nothing counted, the lock left where it is', async (t) => {
  const b = await boot(t, { policy: on() });
  const file = path.join(b.home, 'assist', 'run.lock');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Its pid is gone from here, which says nothing about a process in another namespace.
  fs.writeFileSync(file, JSON.stringify({ pid: spawnSync(process.execPath, ['-e', '0']).pid, token: 'x', at: T0, procStart: '1', pidNamespace: 'pid:[1]' }));
  const busy = await run(b, (await preview(b)).body.sha);
  assert.equal(busy.status, 409);
  assert.equal(busy.body.code, 'assist_lock_elsewhere');
  assert.ok(busy.body.error.includes(file), busy.body.error);
  const fleetPreview = await b.call('/api/assist/fleet/preview').then(json);
  const fleet = await b.call('/api/assist/fleet', { method: 'POST', body: JSON.stringify({ sha: fleetPreview.body.sha }) }).then(json);
  assert.deepEqual([fleet.status, fleet.body.code], [409, 'assist_lock_elsewhere'], 'the fleet\'s run too');
  assert.ok(fs.existsSync(file));
  assert.equal(new AssistLog(b.home).runsSince(T0 + 10 * 60_000).length, 0, 'nothing was counted');
  assert.equal(liveRuns(), 0);
  // What a page shows for that refusal (explain(): the err.code text when there is one), in both languages.
  const was = getLang();
  try {
    for (const [lang, table, words] of [['ko', assistKo, /다른 컨테이너나 호스트/], ['en', assistEn, /another container or on the host/]]) {
      setLang(lang);
      const shown = tOr(`err.code.${busy.body.code}`, null);
      assert.equal(shown, table['err.code.assist_lock_elsewhere'], `${lang}: the code has its own words`);
      assert.notEqual(shown, table['err.code.assist_busy'], `${lang}: not "try again in a moment"`);
      assert.match(shown, words, lang);
      assert.ok(shown.includes('assist/run.lock') && shown.includes('centaur doctor'), `${lang}: ${shown}`);
    }
  } finally { setLang(was); }
});

test('AssistLog lock: one holder; let go, it can be taken again; a lock whose process is gone, or this process\'s pid it does not hold, is stale', () => {
  const home = tmpDir('centaur-home-');
  const log = new AssistLog(home);
  const a = log.lock(T0);
  assert.throws(() => log.lock(T0), (e) => e.code === 'assist_busy');
  a.release();
  a.release();
  const b = log.lock(T0);
  b.release();
  const file = path.join(home, 'assist', 'run.lock');
  // A lock left by a process that is gone, and one left by an earlier process that had this pid.
  for (const pid of [spawnSync(process.execPath, ['-e', '0']).pid, process.pid]) {
    fs.writeFileSync(file, JSON.stringify({ pid, token: 'x', at: T0 }));
    const c = log.lock(T0);
    c.release();
    assert.equal(fs.existsSync(file), false);
  }
  // A lock whose process lives is held.
  fs.writeFileSync(file, JSON.stringify({ pid: process.ppid, token: 'x', at: T0 }));
  assert.throws(() => log.lock(T0), (e) => e.code === 'assist_busy');
});

test('AssistLog lock: its holder is judged as the index judges a pid — a start that differs is a reuse; another pid namespace is never judged gone, and is refused with its own code (assist_lock_elsewhere)', () => {
  const home = tmpDir('centaur-home-');
  const file = path.join(home, 'assist', 'run.lock');
  const HERE_NS = 'pid:[4026531836]';
  // A machine with /proc, made up: every pid answers, and each started at the time `starts` gives it.
  const starts = new Map([[4242, '200']]);
  const log = new AssistLog(home, { isAlive: (pid) => starts.has(pid), procStartOf: (pid) => starts.get(pid) ?? null, pidNamespace: () => HERE_NS });
  // What it writes: the holder's pid, its start and its pid namespace beside the token.
  const mine = new AssistLog(home, { isAlive: () => true, procStartOf: () => '777', pidNamespace: () => HERE_NS }).lock(T0);
  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([written.pid, written.procStart, written.pidNamespace], [process.pid, '777', HERE_NS]);
  mine.release();
  const plant = (lock) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ token: 'x', at: T0, ...lock })); };
  const taken = (what) => { const l = log.lock(T0); l.release(); assert.equal(fs.existsSync(file), false, what); };
  const held = (what, check = (e) => e.code === 'assist_busy') => assert.throws(() => log.lock(T0), check, what);
  // The pid answers, but it started at another time: the holder is gone and its pid was reused.
  plant({ pid: 4242, procStart: '100', pidNamespace: HERE_NS });
  taken('a reused pid');
  // The same start: the holder lives.
  plant({ pid: 4242, procStart: '200', pidNamespace: HERE_NS });
  held('the holder itself');
  // Taken in another pid namespace (a container and the host): its pid means nothing here, alive or not.
  for (const pid of [4242, 99_999_999, process.pid]) {
    plant({ pid, procStart: '200', pidNamespace: 'pid:[4026532000]' });
    held(`pid ${pid} in another namespace`, (e) => e.code === 'assist_lock_elsewhere' && e.file === file && /another pid namespace/.test(e.message));
  }
  // …and taken where there is no /proc, seen from where there is (or the other way round): another namespace too.
  plant({ pid: 4242, procStart: null, pidNamespace: null });
  held('a lock from a machine without /proc', (e) => e.code === 'assist_lock_elsewhere');
  // Where the start cannot be read (no /proc here or there), the pid alone decides, as before.
  const bare = new AssistLog(home, { isAlive: (pid) => pid === 4242, procStartOf: () => null, pidNamespace: () => null });
  plant({ pid: 4242, procStart: null, pidNamespace: null });
  assert.throws(() => bare.lock(T0), (e) => e.code === 'assist_busy');
  plant({ pid: 4343, procStart: null, pidNamespace: null });
  const l = bare.lock(T0); l.release();
  // On this machine, with the real process table: a live process whose start is not the one recorded.
  if (fs.existsSync('/proc/self/stat')) {
    const real = new AssistLog(home);
    const lock = real.lock(T0);
    const recorded = JSON.parse(fs.readFileSync(file, 'utf8'));
    lock.release();
    assert.equal(typeof recorded.procStart, 'string');
    assert.equal(recorded.pidNamespace, fs.readlinkSync('/proc/self/ns/pid'));
    plant({ pid: process.ppid, procStart: '1', pidNamespace: recorded.pidNamespace });
    taken('the parent of this process, recorded with a start it does not have');
  }
});

test('doctor names a run lock whose holder is gone or cannot be judged from here, and the file the human may delete — in the language CENTAUR_LANG names, whatever the one running the tests has set, which is put back', async () => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('x').end('y')]);
  const had = 'CENTAUR_LANG' in process.env;
  const was = process.env.CENTAUR_LANG;
  /** doctor's lines about the lock, with CENTAUR_LANG = `lang` for that call (null: unset), then as it was — unset too. */
  const doctor = async (home, lang = 'en') => {
    const lines = [];
    const log = console.log;
    if (lang === null) delete process.env.CENTAUR_LANG; else process.env.CENTAUR_LANG = lang;
    console.log = (...a) => lines.push(a.join(' '));
    try { await runDoctor({ root: [root], home, json: true }); } finally {
      console.log = log;
      if (had) process.env.CENTAUR_LANG = was; else delete process.env.CENTAUR_LANG;
    }
    return JSON.parse(lines.join('\n')).checks.filter((c) => c.name === 'Assisting session');
  };
  const here = fs.existsSync('/proc/self/ns/pid') ? fs.readlinkSync('/proc/self/ns/pid') : null;
  const withLock = (lock) => {
    const home = tmpDir('centaur-home-');
    fs.mkdirSync(path.join(home, 'assist'), { recursive: true });
    fs.writeFileSync(path.join(home, 'assist', 'run.lock'), JSON.stringify({ token: 'x', at: T0, procStart: null, ...lock }));
    return { home, file: path.join(home, 'assist', 'run.lock') };
  };
  assert.deepEqual(await doctor(tmpDir('centaur-home-')), [], 'no lock, nothing to say');
  const dead = spawnSync(process.execPath, ['-e', '0']).pid;
  const gone = withLock({ pid: dead, pidNamespace: here });
  // English when CENTAUR_LANG says en, and when it says nothing (as the rest of doctor).
  for (const lang of ['en', null]) {
    const [g] = await doctor(gone.home, lang);
    assert.equal(g.level, 'warn');
    assert.ok(g.detail.includes(gone.file) && g.detail.includes(String(dead)), g.detail);
    assert.match(g.detail, /is gone/, String(lang));
    assert.match(g.detail, /delete/, String(lang));
  }
  const foreign = withLock({ pid: process.pid, pidNamespace: 'pid:[1]' });
  const [f] = await doctor(foreign.home);
  assert.equal(f.level, 'warn');
  assert.ok(f.detail.includes(foreign.file), f.detail);
  // "if none runs there" has a run to refer to: the clause before it says no run starts here.
  assert.match(f.detail, /\bno run\b[^;]*; if none runs there/, f.detail);
  assert.match(f.detail, /another pid namespace/);
  assert.match(f.detail, /delete/);
  // In Korean when CENTAUR_LANG says ko.
  const [k] = await doctor(foreign.home, 'ko');
  assert.ok(k.detail.includes(foreign.file), k.detail);
  assert.match(k.detail, /pid 네임스페이스/);
  assert.match((await doctor(gone.home, 'ko'))[0].detail, /지워도 됩니다/);
  // A run going now is said as such, and nothing is to be deleted.
  const live = tmpDir('centaur-home-');
  const lock = new AssistLog(live).lock(T0);
  try {
    const [l] = await doctor(live);
    assert.equal(l.level, 'ok');
    assert.doesNotMatch(l.detail, /delete/);
  } finally { lock.release(); }
  // The language of whoever runs the tests is as it was: set to what it was, or unset.
  assert.deepEqual(['CENTAUR_LANG' in process.env, process.env.CENTAUR_LANG], [had, was]);
});

// ── a preview is built one at a time ───────────────────────────────────────────────────────────────────────

test('at most one preview build at a time: the same request shares it, another one is 409 assist_busy', async (t) => {
  // A long session, so a build takes long enough for the second request to arrive while the first is being built.
  const s = fake();
  for (let i = 1; i <= 1500; i += 1) s.prompt(`step ${i} of the refactor`).tool('Bash', { command: 'npm test' }, { text: 'ok' }).end(`step ${i} done`);
  const b = await boot(t, { policy: on(), sessions: [s] });
  const same = await Promise.all([preview(b, '?ask=x'), preview(b, '?ask=x')]);
  assert.deepEqual(same.map((r) => r.status), [200, 200]);
  assert.equal(same[0].body.sha, same[1].body.sha, 'one build, shared');
  const other = await Promise.all([preview(b, '?ask=x'), preview(b, '?ask=y')]);
  assert.deepEqual(other.map((r) => r.status).sort(), [200, 409]);
  assert.equal(other.find((r) => r.status === 409).body.code, 'assist_busy');
  assert.equal((await preview(b, '?ask=y')).status, 200, 'once the build is done, the next one goes');
});

// ── the hourly cap fails closed ────────────────────────────────────────────────────────────────────────────

test('the hourly cap fails closed: runs.json that cannot be read, is not a file, or is garbled refuses with words that name it; a missing one counts zero', async (t) => {
  const b = await boot(t, { policy: on() });
  const file = path.join(b.home, 'assist', 'runs.json');
  const p = (await preview(b)).body.sha;
  assert.ok(p, 'a missing runs.json counts zero');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const cases = [['garbled', () => fs.writeFileSync(file, '{"runs": [1, 2')], ['emptied', () => fs.writeFileSync(file, '')], ['no list', () => fs.writeFileSync(file, '{"runs": 3}')],
    ['a directory', () => fs.mkdirSync(file)]];
  if (process.platform !== 'win32') cases.push(['a FIFO', () => spawnSync('mkfifo', [file])]);
  for (const [what, plant] of cases) {
    fs.rmSync(file, { recursive: true, force: true });
    plant();
    const r = await preview(b);
    assert.equal(r.status, 409, what);
    assert.equal(r.body.code, 'assist_unreadable', what);
    assert.match(r.body.error, /runs\.json/, what);
    assert.equal(new AssistLog(b.home).file(FLEET).endsWith('fleet.jsonl'), true);
    assert.throws(() => new AssistLog(b.home).runsSince(T0), (e) => e.code === 'assist_unreadable' && e.file === file, what);
    const sent = await run(b, p);
    assert.ok(sent.status === 409 && ['assist_unreadable', 'stale_preview'].includes(sent.body.code), `${what}: ${JSON.stringify(sent.body)}`);
  }
  assert.equal(liveRuns(), 0, 'nothing ran');
});

// ── sessions, the fleet and their previews do not share a name ─────────────────────────────────────────────

test('a session whose id is "fleet" keeps its own history and its own previews, apart from the fleet\'s', async (t) => {
  const s = fake({ id: 'fleet' }).prompt('hello').end('done');
  const b = await boot(t, { policy: on(), sessions: [s] });
  assert.equal(b.id, 'fleet');
  const fleetPreview = await b.call('/api/assist/fleet/preview').then(json);
  const sessionPreview = await preview(b);
  assert.equal((await run(b, fleetPreview.body.sha)).body.code, 'preview_unknown', 'a fleet preview does not send for the session "fleet"');
  const crossed = await b.call('/api/assist/fleet', { method: 'POST', body: JSON.stringify({ sha: sessionPreview.body.sha }) }).then(json);
  assert.equal(crossed.body.code, 'preview_unknown', 'nor the session\'s for the fleet');
  const r = await run(b, sessionPreview.body.sha);
  assert.equal(r.status, 202);
  await settled(b, r.body.runId);
  assert.deepEqual((await b.call('/api/assist/fleet').then(json)).body, [], 'the session\'s answer is not in the fleet\'s history');
  assert.equal((await list(b)).body.length, 1);
  assert.ok(fs.existsSync(path.join(b.home, 'assist', 'session-fleet.jsonl')));
  assert.equal(fs.existsSync(path.join(b.home, 'assist', 'fleet.jsonl')), false);
});

test('a session the tower shows under an id it does not use as a file name: its answers could not be kept, so a preview and a run for it are 400 unsafe_id, and nothing runs or is counted', async (t) => {
  const b = await boot(t, { policy: on(), sessions: [fake({ id: 'odd id' }).prompt('hello').end('done')] });
  assert.equal(b.id, 'odd id');
  const sid = encodeURIComponent(b.id);
  const p = await b.call(`/api/sessions/${sid}/assist/preview`).then(json);
  assert.deepEqual([p.status, p.body.code], [400, 'unsafe_id'], JSON.stringify(p.body));
  const r = await b.call(`/api/sessions/${sid}/assist`, { method: 'POST', body: JSON.stringify({ sha: p.body.sha ?? 'a'.repeat(64) }) }).then(json);
  assert.deepEqual([r.status, r.body.code], [400, 'unsafe_id'], JSON.stringify(r.body));
  assert.deepEqual(new AssistLog(b.home).runsSince(Date.now()), [], 'no run counted against the hour');
  assert.equal(liveRuns(), 0, 'nothing ran');
});

// ── a stop, and the home the assisting session is told ─────────────────────────────────────────────────────

test('a tower stop during a run: the run directory goes at once, the history says "stopped", and the lock is let go', async (t) => {
  const b = await boot(t, { policy: on() });
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  process.env.FAKE_CLAUDE_LOG = log;
  process.env.FAKE_CLAUDE_MODE = 'hang-hard';
  t.after(() => { delete process.env.FAKE_CLAUDE_LOG; process.env.FAKE_CLAUDE_MODE = 'ok'; });
  const r = await run(b, (await preview(b)).body.sha);
  assert.equal(r.status, 202);
  for (let i = 0; i < 500 && !fs.existsSync(log); i += 1) await new Promise((res) => setTimeout(res, 10));
  const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.equal(seen.centaurHome, path.resolve(b.home), 'the assisting session is told the tower\'s home');
  killAll();
  assert.equal(fs.existsSync(seen.cwd), false);
  assert.equal(fs.existsSync(path.join(b.home, 'assist', 'run.lock')), false);
  const rec = (await list(b)).body.find((x) => x.runId === r.body.runId);
  assert.equal(rec?.error, 'stopped');
  process.env.FAKE_CLAUDE_MODE = 'ok';
  for (let i = 0; i < 500 && liveRuns(); i += 1) await new Promise((res) => setTimeout(res, 10));
  const next = await run(b, (await preview(b)).body.sha);
  assert.equal(next.status, 202, JSON.stringify(next.body));
  await settled(b, next.body.runId);
});

// ── the page's client (web/js/api.js) ─────────────────────────────────────────────────────────────────────

test('the page\'s client hears a run start and end on the stream: assist { sessionId, runId, state }', async (t) => {
  const b = await boot(t, { policy: on() });
  const { api, subscribe } = await pageApi(t, b);
  const heard = [];
  let live;
  const opened = new Promise((resolve) => { live = resolve; });
  // News after the run, on the same stream: once the page hears it, it has heard everything sent before it.
  let marked;
  const marker = new Promise((resolve) => { marked = resolve; });
  const off = subscribe((ev) => {
    heard.push(ev);
    if (ev.type === 'change' && ev.ids?.[0] === 'after-the-run') marked();
  }, (link) => { if (link === 'live') live(); });
  t.after(off);
  await opened;
  const p = await api.assistPreview(b.id, 'brief', 'what next?');
  const { runId } = await api.assistRun(b.id, p.sha);
  await settled(b, runId);
  b.tower.broadcast('change', { ids: ['after-the-run'] });
  await marker;
  off();
  assert.deepEqual(heard.filter((ev) => ev.type === 'assist').map(({ type, sessionId, runId: r, state }) => ({ type, sessionId, runId: r, state })),
    [{ type: 'assist', sessionId: b.id, runId, state: 'running' }, { type: 'assist', sessionId: b.id, runId, state: 'done' }]);
});

test('the page\'s client asks for a preview in the page\'s language unless told another, and sends the memos only when asked', async (t) => {
  const b = await boot(t, { policy: on() });
  const { api, asked } = await pageApi(t, b);
  const was = getLang();
  t.after(() => setLang(was));
  setLang('en');
  await api.memo(b.id, 'MEMO-FOR-THE-HELPER');
  asked.length = 0;
  const plain = await api.assistPreview(b.id, 'brief', 'what next?');
  assert.equal(plain.lang, 'en', 'an English page gets the English digest');
  assert.match(plain.system, /^You are/, JSON.stringify(plain.system.slice(0, 40)));
  assert.ok(!plain.stdin.includes('MEMO-FOR-THE-HELPER'), 'no memo unless asked');
  const withMemos = await api.assistPreview(b.id, 'brief', 'what next?', { memos: true, lang: 'ko' });
  assert.equal(withMemos.lang, 'ko', 'a language given is the one sent');
  assert.ok(withMemos.stdin.includes('MEMO-FOR-THE-HELPER'), 'the memos go along when asked');
  const fleet = await api.fleetPreview('and the fleet?');
  assert.equal(fleet.lang, 'en');
  assert.equal((await api.fleetPreview('and the fleet?', { lang: 'ko' })).lang, 'ko');
  assert.deepEqual(asked, [
    `api/sessions/${b.id}/assist/preview?kind=brief&ask=what%20next%3F&lang=en`,
    `api/sessions/${b.id}/assist/preview?kind=brief&ask=what%20next%3F&lang=ko&memos=1`,
    'api/assist/fleet/preview?ask=and%20the%20fleet%3F&lang=en',
    'api/assist/fleet/preview?ask=and%20the%20fleet%3F&lang=ko',
  ]);
});

test('the page\'s client reads the fleet\'s answers, and a refusal keeps the tower\'s code and why for the page to word', async (t) => {
  const b = await boot(t, { policy: on() });
  const { api, ApiError, asked } = await pageApi(t, b);
  assert.deepEqual(await api.fleetList(), [], 'no fleet answer yet: an empty list, from GET /api/assist/fleet');
  assert.deepEqual(asked, ['api/assist/fleet']);
  const off = await boot(t);
  const { api: offApi } = await pageApi(t, off);
  const err = await offApi.assistPreview(off.id, 'brief', 'x').then(() => null, (e) => e);
  assert.ok(err instanceof ApiError);
  assert.deepEqual([err.status, err.code, err.why], [403, 'assist_off', null], 'no why sent: null');
  const refused = new ApiError(403, 'this path is not opened (secret)', { code: 'path_refused', why: 'secret' });
  assert.deepEqual([refused.code, refused.why], ['path_refused', 'secret'], 'a why the tower sent is kept, as the workspace refusals send it');
  assert.equal(new ApiError(403, 'x', { why: 42 }).why, null, 'only a word');
});

/**
 * Sets an environment variable of this process for the rest of the test, and puts it back after: the assisting session
 * runs with the tower's environment, so its config folder (CLAUDE_CONFIG_DIR) and credential variables are this process's.
 */
function withEnv(t, name, value) {
  const had = Object.hasOwn(process.env, name);
  const was = process.env[name];
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
  t.after(() => { if (had) process.env[name] = was; else delete process.env[name]; });
}
/** What a preview body held before it said where a run reaches: a tower over its one config folder still says just this. */
const PREVIEW_KEYS = ['basis', 'chars', 'claude', 'kind', 'lang', 'masked', 'maxRunsPerHour', 'maxUsd', 'model', 'runsLeft', 'settingSources', 'sha', 'stdin', 'system', 'timeoutSec'];

/**
 * A tower over two config folders, as `--root A --root B` makes one: a session in each, the tower's own config folder
 * (its environment's CLAUDE_CONFIG_DIR) the first, the autopilot's desk opened as the tower opens it, the second account
 * declared by a person with a name.
 */
async function bootTwo(t) {
  const own = tmpDir('centaur-claude-own-');
  const work = tmpDir('centaur-claude-work-');
  const mine = fake({ cwd: '/work/home-notes' }).prompt('메모 정리해줘').end('정리했습니다');
  const theirs = fake({ cwd: '/work/payroll' }).prompt('급여 계산 모듈 고쳐줘').end('고쳤습니다');
  writeTree(own, [mine]);
  writeTree(work, [theirs]);
  withEnv(t, 'CLAUDE_CONFIG_DIR', own);
  for (const name of ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_PROFILE', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS']) withEnv(t, name, undefined);
  const now = () => T0 + 10 * 60_000;
  const state = new State(tmpDir('centaur-home-'), now);
  const real = state.config.bind(state);
  state.config = () => ({ ...real(), ...on() });
  const desk = new Desk({ state, clock: now });
  const roots = [own, work];
  const opened = openPilot({ state, roots, clock: now });
  const win = process.platform === 'win32';
  const ids = { own: partitionId(own, { win }), work: partitionId(work, { win }) };
  opened.desk.declare(ids.work, { name: '회사 계정', kind: 'work', rev: 1 });
  const index = new Index({ roots, state, desk, now, isAlive: () => true, pilot: opened.desk });
  await index.scan();
  const auth = createAuth();
  const tower = createTower({ index, state, desk, webDir: WEB, auth, log: () => {}, pilot: { desk: opened.desk, journals: opened.journals } });
  await tower.ready;
  await new Promise((resolve) => tower.server.listen(0, '127.0.0.1', resolve));
  t.after(() => tower.close());
  const base = `http://127.0.0.1:${tower.server.address().port}`;
  const call = (p) => fetch(base + p, { headers: { 'x-centaur-token': auth.token } }).then(json);
  return { call, own, work, ids, mine: mine.id, theirs: theirs.id };
}

test('two config folders: a preview of a session in the other account names that account (the desk\'s name, its id, its folder) and the tower\'s config folder whose login the run goes under; the bytes sent are the same digest (D43)', async (t) => {
  const b = await bootTwo(t);
  const p = await b.call(`/api/sessions/${b.theirs}/assist/preview`);
  assert.equal(p.status, 200);
  assert.deepEqual(p.body.reach, {
    from: [{ id: b.ids.work, name: '회사 계정', root: b.work }],
    run: { id: b.ids.own, name: null, root: b.own },
    credentials: [],
    mixed: false,
  });
  for (const label of [b.ids.work, b.work, b.ids.own, b.own, '회사 계정']) assert.ok(!p.body.stdin.includes(label), `the digest sent holds no label of where it goes: ${label}`);
  // A session in the tower's own config folder goes through its own login: nothing more to say.
  const same = await b.call(`/api/sessions/${b.mine}/assist/preview`);
  assert.equal(same.status, 200);
  assert.ok(!Object.hasOwn(same.body, 'reach'), JSON.stringify(same.body.reach));
});

test('two config folders: the fleet briefing bundles the sessions of both accounts in one digest, and its preview says so, the accounts in the tower\'s order (D43)', async (t) => {
  const b = await bootTwo(t);
  const p = await b.call('/api/assist/fleet/preview');
  assert.equal(p.status, 200);
  assert.equal(p.body.reach.mixed, true);
  assert.deepEqual(p.body.reach.from, [{ id: b.ids.own, name: null, root: b.own }, { id: b.ids.work, name: '회사 계정', root: b.work }]);
  assert.deepEqual(p.body.reach.run, { id: b.ids.own, name: null, root: b.own });
});

test('two config folders: a credential variable in the tower\'s environment is named — never its value — for Claude Code takes it before the folder\'s login (GROUND-TRUTH §8)', async (t) => {
  const b = await bootTwo(t);
  withEnv(t, 'ANTHROPIC_API_KEY', 'sk-ant-api03-notarealkey-0123456789');
  const p = await b.call(`/api/sessions/${b.theirs}/assist/preview`);
  assert.deepEqual(p.body.reach.credentials, ['ANTHROPIC_API_KEY']);
  assert.ok(!JSON.stringify(p.body).includes('notarealkey'), 'no value of a credential variable is read into the preview');
});

test('one config folder, the default install (no --root: the tower reads its own CLAUDE_CONFIG_DIR): the session and fleet previews say just what they said before (D43)', async (t) => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('결제 모듈을 리팩터링해줘').end('끝났습니다 T1')]);
  withEnv(t, 'CLAUDE_CONFIG_DIR', root);
  withEnv(t, 'ANTHROPIC_API_KEY', 'sk-ant-api03-notarealkey-0123456789');
  const b = await boot(t, { policy: on(), root });
  const p = await preview(b);
  assert.equal(p.status, 200);
  assert.deepEqual(Object.keys(p.body).sort(), PREVIEW_KEYS);
  const f = await b.call('/api/assist/fleet/preview').then(json);
  assert.equal(f.status, 200);
  assert.deepEqual(Object.keys(f.body).sort(), PREVIEW_KEYS);
});

test('one config folder given with --root that is not the tower\'s own: its sessions go through the tower\'s login, and the preview says the run\'s folder is one the tower does not read (D43)', async (t) => {
  const own = tmpDir('centaur-claude-own-');
  withEnv(t, 'CLAUDE_CONFIG_DIR', own);
  const b = await boot(t, { policy: on() });
  const p = await preview(b);
  assert.equal(p.status, 200);
  assert.deepEqual(p.body.reach.run, { id: null, name: null, root: own });
  assert.deepEqual(p.body.reach.from.map((f) => f.root), [b.root]);
  assert.equal(p.body.reach.mixed, false);
});
