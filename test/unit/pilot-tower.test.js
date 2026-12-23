// The tower and the autopilot: the desk and journals it opens once (src/store/pilotdesk.js openPilot), what health says
// of them, the alarm of a journal whose chain broke, what the start line tells, and the watch that counts decision
// points (src/pilot/loop.js) — all of it only while pilot.enabled is on (D112, D113).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { runTower, WEB_DIR } from '../../src/cli/tower.js';
import { createTower } from '../../src/server/http.js';
import { Index } from '../../src/store/index.js';
import { Desk } from '../../src/store/desk.js';
import { State } from '../../src/store/state.js';
import { PilotDesk, STATE_MAX_BYTES } from '../../src/store/pilotdesk.js';
import { PilotJournal, utf16Hash, JOURNAL_MAX_BYTES, LINE_MAX } from '../../src/store/pilotjournal.js';
import { partitionId } from '../../src/core/partition.js';
import { GENESIS, lineBody, sealLine } from '../../src/core/pilot/record.js';

const WIN = process.platform === 'win32';
const ON = { pilot: { enabled: true } };
async function tower(t, { policy = null, before = () => {}, heartbeatMs, glanceMs, loopMs, more = [] } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('결제 모듈을 고쳐줘').end('끝')]);
  const home = tmpDir('centaur-home-');
  if (policy) fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(policy));
  const id = partitionId(path.resolve(root), { win: WIN });
  before({ home, root, id });
  const logged = [];
  const app = await runTower({ root: [root, ...more], home, port: 0, quiet: true, log: (...a) => logged.push(a.join(' ')), ...(heartbeatMs ? { heartbeatMs } : {}), ...(glanceMs ? { glanceMs } : {}), ...(loopMs ? { loopMs } : {}) });
  t.after(() => app.stop());
  const get = async (p) => (await fetch(`${app.base}${p}`, { headers: { 'x-centaur-token': app.token } })).json();
  const health = () => get('/api/health');
  return { app, home, root, id, logged, health, get };
}

const line = (id, action) => lineBody({ kind: 'human', partition: id, actor: { kind: 'human', label: 'page', runtime: null }, trigger: { kind: 'approval', sessionId: 's1', ref: 'a' },
  situation: { refs: [], facts: {}, gauge: { level: 0, cls: 'irreversible' } }, choice: { action, params: {} }, impact: { reversible: false, sessions: ['s1'], spend: null } });
/** Two lines in an account's journal, the second changed afterwards in the file: the chain breaks at line 2 (its hash). */
function breakJournal({ home, id }) {
  const state = new State(home);
  const j = new PilotJournal({ state, partition: id, clock: () => T0 });
  j.append(line(id, 'deny')); j.append(line(id, 'allow'));
  const file = path.join(state.pilotDir(id), 'journal.jsonl');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"action":"allow"', '"action":"deny"'));
}
/** An account's journal that cannot be read: a folder where its file goes. */
function unreadableJournal({ home, id }) {
  fs.mkdirSync(path.join(new State(home).pilotDir(id), 'journal.jsonl'), { recursive: true });
}
const until = async (ok) => { for (let i = 0; i < 40 && !ok(); i += 1) await new Promise((r) => setTimeout(r, 50)); };

/**
 * Two config folders whose account ids meet, found by trying names: 8 hex digits meet within some tens of thousands of
 * names (the birthday bound). Neither has to exist. Found once for the file.
 */
let met = null;
function meetingFolders() {
  if (met) return met;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'centaur-meet-'));
  fs.rmSync(base, { recursive: true, force: true });
  const seen = new Map();
  for (let i = 0; ; i += 1) {
    const folder = path.join(base, `r${i}`);
    const id = partitionId(folder, { win: WIN, hash: utf16Hash });
    if (seen.has(id)) { met = [seen.get(id), folder]; return met; }
    seen.set(id, folder);
  }
}
/** A root the desk cannot take as one folder: a path longer than any it reads. */
const tooLong = () => path.join(tmpDir('centaur-long-'), 'x'.repeat(1100));

test('tower: with pilot.enabled off, health says off and nothing more, and no pilot folder is made (D112)', async (t) => {
  const b = await tower(t);
  const h = await b.health();
  assert.deepEqual([h.pilot.enabled, h.pilot.parts, h.pilot.levels], [false, [], []]);
  assert.equal(fs.existsSync(path.join(b.home, 'pilot')), false);
});

test('tower: on, every account is at AP 0 by the tower whatever state.json said, its declaration shown from disk, and state.json written once the tower owns the directory (D6, D112)', async (t) => {
  const b = await tower(t, { policy: ON, before: ({ home, root, id }) => new State(home).writePilot(id, 'state', { v: 1, root, name: '개인', declared: 'personal', gauge: { level: 3, lower: {}, sessions: {}, rest: null, by: 'human', at: 1, why: 'set' }, rev: 9 }) });
  const h = await b.health();
  assert.deepEqual(h.pilot.levels, [0]);
  assert.deepEqual([h.pilot.parts[0].id, h.pilot.parts[0].why, h.pilot.parts[0].fromDisk, h.pilot.parts[0].kind], [b.id, 'restart', true, 'work']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(b.home, 'pilot', b.id, 'state.json'), 'utf8')).gauge.level, 0);
  assert.ok(b.app.pilot.desk instanceof PilotDesk);
});

test('tower: a journal whose chain broke raises journal_chain with the account, the line and why, in the console and the door\'s alarms, and that account is AP 0 by the tower (D113)', async (t) => {
  const b = await tower(t, { policy: ON, before: breakJournal });
  assert.ok(b.app.auth.alarms().some((a) => a.what === 'journal_chain' && a.partition === b.id && a.line === 2 && a.why === 'hash'), JSON.stringify(b.app.auth.alarms()));
  assert.ok(b.logged.some((l) => l.includes(`the decision journal of account ${b.id} breaks at line 2`)), b.logged.join('\n'));
  const part = (await b.health()).pilot.parts[0];
  assert.deepEqual([part.why, part.by, part.brokenAt, part.brokenWhy], ['chain', 'tower', 2, 'hash']);
});

test('tower: a journal that cannot be read is a break too (before its first line, 0) — the alarm, the console and health say it could not be read, not a line it broke at (D113)', async (t) => {
  const b = await tower(t, { policy: ON, before: unreadableJournal });
  const chain = b.app.auth.alarms().filter((a) => a.what === 'journal_chain');
  assert.deepEqual(chain.map((a) => [a.partition, a.line, a.why]), [[b.id, 0, 'unreadable']]);
  const said = b.logged.filter((l) => l.includes('decision journal'));
  assert.equal(said.length, 1, b.logged.join('\n'));
  assert.ok(said[0].includes(`the decision journal of account ${b.id} could not be read`), said[0]);
  assert.ok(!said[0].includes('line 0'), said[0]);
  const part = (await b.health()).pilot.parts[0];
  assert.deepEqual([part.level, part.why, part.by, part.brokenAt, part.brokenWhy], [0, 'chain', 'tower', 0, 'unreadable']);
});

test('tower: a journal that could not be read names its real cause — in the console, on the alarm (cause, not file) and in health: its current file, or its account folder that could not be listed (D113)', async (t) => {
  const file = await tower(t, { policy: ON, before: unreadableJournal });
  const fileSaid = file.logged.filter((l) => l.includes('decision journal'));
  assert.ok(fileSaid.length === 1 && fileSaid[0].includes(`pilot/${file.id}/journal.jsonl in the state directory: not a file the tower can read, or larger than any it writes`), fileSaid.join('\n'));
  const fileAlarm = file.app.auth.alarms().find((a) => a.what === 'journal_chain');
  assert.deepEqual([fileAlarm.cause, fileAlarm.file, (await file.health()).pilot.parts[0].brokenCause], ['file', null, 'file']);
  const folder = await tower(t, { policy: ON, before: ({ home, id }) => { const dir = new State(home).pilotDir(id); fs.mkdirSync(path.dirname(dir), { recursive: true }); fs.writeFileSync(dir, 'no folder'); } });
  const folderSaid = folder.logged.filter((l) => l.includes('decision journal'));
  assert.equal(folderSaid.length, 1, folder.logged.join('\n'));
  assert.ok(folderSaid[0].includes(`could not be read (pilot/${folder.id}/ in the state directory, the account's folder, could not be listed)`), folderSaid[0]);
  assert.ok(!folderSaid[0].includes('journal.jsonl'), 'not the file: it is not there');
  const folderAlarm = folder.app.auth.alarms().find((a) => a.what === 'journal_chain');
  assert.deepEqual([folderAlarm.cause, folderAlarm.file, (await folder.health()).pilot.parts[0].brokenCause], ['folder', null, 'folder']);
});

test('tower: with pilot.enabled off at the start and turned on later, a journal that could not be read names its real cause, once — its account folder a file, or a folder where its current file goes: one console line, one alarm, health, and the page\'s banner and the cockpit\'s line in the words of that cause (D113)', async (t) => {
  const { heardAlarm, alarmWords } = await pageAlarms();
  const { alarmText } = await import('../../src/cli/cockpit/app.js');
  const { t: words } = await import('../../web/js/i18n.js');
  const asFile = ({ home, id }) => { const dir = new State(home).pilotDir(id); fs.mkdirSync(path.dirname(dir), { recursive: true }); fs.writeFileSync(dir, 'no folder'); };
  for (const [cause, before, phrase] of [
    ['folder', asFile, (id) => `could not be read (pilot/${id}/ in the state directory, the account's folder, could not be listed)`],
    ['file', unreadableJournal, (id) => `could not be read (pilot/${id}/journal.jsonl in the state directory: not a file the tower can read, or larger than any it writes)`],
  ]) {
    const b = await tower(t, { before, heartbeatMs: 40 });
    assert.equal((await b.health()).pilot.enabled, false);
    fs.writeFileSync(path.join(b.home, 'config.json'), JSON.stringify(ON));
    const part = (await b.health()).pilot.parts[0];
    await soon(() => b.logged.some((l) => l.includes('decision journal')));
    // A few beats more: whatever else would be told has been.
    await new Promise((r) => setTimeout(r, 300));
    const said = b.logged.filter((l) => l.includes('decision journal'));
    assert.equal(said.length, 1, `${cause}: ${said.join('\n')}`);
    assert.ok(said[0].includes(phrase(b.id)), said[0]);
    const alarms = b.app.auth.alarms().filter((a) => a.what === 'journal_chain');
    assert.deepEqual(alarms.map((a) => [a.line, a.why, a.cause ?? null]), [[0, 'unreadable', cause]], cause);
    assert.deepEqual([part.brokenAt, part.brokenWhy, part.brokenCause, (await b.health()).pilot.parts[0].brokenCause], [0, 'unreadable', cause, cause]);
    let banners = [];
    for (const [i, a] of alarms.entries()) banners = heardAlarm(banners, a, T0 + i);
    const meant = words(`auth.alarm.journal_unreadable_${cause}`, { partition: b.id });
    assert.deepEqual([banners.map((a) => alarmWords(a, null)), alarmText(alarms.at(-1), null)], [[meant], meant], cause);
  }
});

/** Waits for `ok`, up to ten seconds: long enough for a loaded machine, and it returns as soon as `ok` holds. */
const soon = async (ok) => { for (let i = 0; i < 400 && !ok(); i += 1) await new Promise((r) => setTimeout(r, 25)); };

/** The most a tower can have written to an account's current journal file: the journal's rollover size and one longest line. */
const MOST = JOURNAL_MAX_BYTES + LINE_MAX;
/** An account's current journal file made larger than the most the tower can have written (sparse where the system makes it so). */
function oversized({ home, id }) {
  const state = new State(home);
  new PilotJournal({ state, partition: id, clock: () => T0 }).append(line(id, 'deny'));
  fs.truncateSync(path.join(state.pilotDir(id), 'journal.jsonl'), MOST + 1);
}
/** An answer's status and its body, with the tower's token. */
const call = async (b, method, p, body) => {
  const res = await fetch(`${b.app.base}${p}`, { method, headers: { 'x-centaur-token': b.app.token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
};

test('tower: a current journal file larger than the tower can have written does not stop the start — it is a journal that could not be read: the alarm and the console name the account and the file, the account is at AP 0, and health and [결정] answer (D113)', async (t) => {
  const b = await tower(t, { policy: ON, before: oversized });
  const chain = b.app.auth.alarms().filter((a) => a.what === 'journal_chain');
  assert.deepEqual(chain.map((a) => [a.partition, a.line, a.why]), [[b.id, 0, 'unreadable']]);
  const said = b.logged.filter((l) => l.includes('decision journal'));
  assert.equal(said.length, 1, b.logged.join('\n'));
  assert.ok(said[0].includes(`account ${b.id}`) && said[0].includes(`pilot/${b.id}/journal.jsonl`), said[0]);
  const h = await call(b, 'GET', '/api/health');
  assert.deepEqual([h.status, h.body.pilot.parts[0].level, h.body.pilot.parts[0].brokenAt, h.body.pilot.parts[0].brokenWhy], [200, 0, 0, 'unreadable']);
  const page = await call(b, 'GET', `/api/autopilot/journal?partition=${b.id}`);
  assert.deepEqual([page.status, page.body.lines], [200, []]);
  assert.equal((await call(b, 'POST', '/api/autopilot/off', {})).status, 200, 'a decision stands');
  assert.equal(fs.statSync(path.join(b.home, 'pilot', b.id, 'journal.jsonl')).size, MOST + 1, 'and the file is left as it is');
});

test('tower: with pilot.enabled off at the start and turned on later, a current journal file larger than the tower can have written makes no health answer fail — the first read checks it: a journal that could not be read, its alarm (D113)', async (t) => {
  const b = await tower(t, { before: oversized });
  assert.equal((await call(b, 'GET', '/api/health')).body.pilot.enabled, false);
  fs.writeFileSync(path.join(b.home, 'config.json'), JSON.stringify(ON));
  for (let i = 0; i < 2; i += 1) {
    const h = await call(b, 'GET', '/api/health');
    assert.deepEqual([h.status, h.body.pilot.parts[0].brokenAt, h.body.pilot.parts[0].brokenWhy], [200, 0, 'unreadable']);
  }
  assert.deepEqual(b.app.auth.alarms().filter((a) => a.what === 'journal_chain').map((a) => [a.partition, a.line, a.why]), [[b.id, 0, 'unreadable']]);
});

test('tower: a current journal file made larger than the tower can have written while it runs is caught at a beat — journal_chain why outside, AP 0 — and health, [결정] and a decision still answer (D113)', async (t) => {
  const b = await tower(t, { policy: ON, heartbeatMs: 40 });
  const journal = b.app.pilot.journals.get(b.id);
  journal.append(line(b.id, 'deny'));
  fs.truncateSync(path.join(b.home, 'pilot', b.id, 'journal.jsonl'), MOST + 1);
  const chain = () => b.app.auth.alarms().filter((a) => a.what === 'journal_chain');
  await soon(() => chain().length > 0);
  assert.deepEqual(chain().map((a) => [a.partition, a.line, a.why]), [[b.id, 1, 'outside']]);
  const h = await call(b, 'GET', '/api/health');
  assert.deepEqual([h.status, h.body.pilot.parts[0].level, h.body.pilot.parts[0].brokenWhy], [200, 0, 'outside']);
  assert.equal((await call(b, 'GET', `/api/autopilot/journal?partition=${b.id}`)).status, 200);
  assert.equal((await call(b, 'POST', '/api/autopilot/off', {})).status, 200);
});

test('tower: a last journal line cut short that does not read is cut off at the start — one console line and health name the account, the file, the length and the hash; no alarm, no break (D113)', async (t) => {
  const torn = '{"v":1,"seq":2,"partition":"';
  const b = await tower(t, { policy: ON, before: ({ home, id }) => {
    const state = new State(home);
    new PilotJournal({ state, partition: id, clock: () => T0 }).append(line(id, 'deny'));
    fs.appendFileSync(path.join(state.pilotDir(id), 'journal.jsonl'), torn);
  } });
  const sha256 = crypto.createHash('sha256').update(torn).digest('hex');
  assert.deepEqual(b.app.auth.alarms().filter((a) => a.what === 'journal_chain'), []);
  const said = b.logged.filter((l) => l.includes('decision journal'));
  assert.equal(said.length, 1, b.logged.join('\n'));
  for (const part of [`account ${b.id}`, `pilot/${b.id}/journal.jsonl`, `${torn.length} bytes`, sha256]) assert.ok(said[0].includes(part), `${part} in ${said[0]}`);
  const p = (await b.health()).pilot.parts[0];
  assert.deepEqual([p.brokenAt, p.torn], [null, { file: `pilot/${b.id}/journal.jsonl`, bytes: torn.length, sha256 }]);
  assert.equal((await call(b, 'POST', '/api/autopilot/off', {})).status, 200);
  assert.deepEqual(fs.readFileSync(path.join(b.home, 'pilot', b.id, 'journal.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x).seq), [1, 2], 'the next line follows the last whole one');
});

test('tower: an account\'s journal is started afresh after a real break by moving its folder <state>/pilot/<id>/ aside while no tower runs — the next start finds no break and the chain begins again at 1 from 64 zeros; the folder\'s state.json goes with it, so no declaration is shown from disk (D113)', async (t) => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('결제 모듈을 고쳐줘').end('끝')]);
  const home = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(ON));
  const id = partitionId(path.resolve(root), { win: WIN });
  breakJournal({ home, id });
  new State(home).writePilot(id, 'state', { v: 1, root, name: '개인', declared: 'personal', rev: 1 });
  const start = async () => {
    const logged = [];
    const app = await runTower({ root: [root], home, port: 0, quiet: true, log: (...a) => logged.push(a.join(' ')) });
    const b = { app, logged };
    return { ...b, chain: () => app.auth.alarms().filter((a) => a.what === 'journal_chain'), part: async () => (await call(b, 'GET', '/api/health')).body.pilot.parts[0] };
  };
  const broken = await start();
  const was = await broken.part();
  assert.deepEqual([broken.chain().length, was.brokenAt, was.fromDisk, was.diskCheck], [1, 2, true, { kind: 'unrecorded', name: 'unrecorded' }]);
  await broken.app.stop();
  const aside = path.join(home, `pilot-${id}-broken`);
  fs.renameSync(path.join(home, 'pilot', id), aside);
  const fresh = await start();
  t.after(() => fresh.app.stop());
  const now = await fresh.part();
  assert.deepEqual([fresh.chain(), now.brokenAt, now.fromDisk, now.declared, fresh.logged.filter((l) => l.includes('decision journal'))], [[], null, false, null, []]);
  assert.equal((await call(fresh, 'POST', '/api/autopilot/off', {})).status, 200);
  const file = path.join(home, 'pilot', id, 'journal.jsonl');
  const first = JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n')[0]);
  assert.deepEqual([first.seq, first.prev], [1, GENESIS]);
  assert.ok(fs.readdirSync(aside).includes('journal.jsonl'), 'the old journal is kept where it was put');
  await fresh.app.stop();
  const again = await start();
  t.after(() => again.app.stop());
  assert.deepEqual([again.chain(), (await again.part()).brokenAt], [[], null]);
});

test('tower: a line appended from outside while the tower runs is caught at a beat — journal_chain why outside, at that line, in the console and the door\'s alarms; the account is AP 0 by the tower, and a person\'s decision after it writes no line (D113)', async (t) => {
  const b = await tower(t, { policy: ON, heartbeatMs: 40 });
  const journal = b.app.pilot.journals.get(b.id);
  const last = journal.append(line(b.id, 'deny'));
  const file = path.join(b.home, 'pilot', b.id, 'journal.jsonl');
  fs.appendFileSync(file, `${JSON.stringify(sealLine(line(b.id, 'allow'), { seq: 2, prev: last.h, at: T0, hash: utf16Hash }))}\n`);
  const chain = () => b.app.auth.alarms().filter((a) => a.what === 'journal_chain');
  await soon(() => chain().length > 0);
  assert.deepEqual(chain().map((a) => [a.partition, a.line, a.why]), [[b.id, 2, 'outside']]);
  const said = b.logged.filter((l) => l.includes('decision journal'));
  assert.equal(said.length, 1, b.logged.join('\n'));
  assert.ok(said[0].includes(`account ${b.id}`) && said[0].includes('line 2') && said[0].includes('was changed outside the tower') && said[0].includes('until the tower starts again'), said[0]);
  const part = (await b.health()).pilot.parts[0];
  assert.deepEqual([part.level, part.why, part.by, part.brokenAt, part.brokenWhy], [0, 'chain', 'tower', 2, 'outside']);
  const off = await fetch(`${b.app.base}/api/autopilot/off`, { method: 'POST', headers: { 'x-centaur-token': b.app.token, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(off.status, 200, 'the decision stands');
  assert.deepEqual(fs.readFileSync(file, 'utf8').trim().split('\n').map((x) => JSON.parse(x).seq), [1, 2], 'and no line follows one the tower did not write');
});

test('tower: the files moved aside are checked after the tower listens — a break in one raises journal_chain naming that file then, the console names it, and the account goes to AP 0 (D113)', async (t) => {
  const b = await tower(t, { policy: ON, before: ({ home, id }) => {
    const j = new PilotJournal({ state: new State(home), partition: id, clock: () => T0, maxBytes: 1500 });
    for (let i = 0; i < 6; i += 1) j.append(line(id, 'deny'));
    fs.rmSync(path.join(new State(home).pilotDir(id), 'journal-1.jsonl'));
  } });
  const chain = () => b.app.auth.alarms().filter((a) => a.what === 'journal_chain');
  await soon(() => chain().length > 0);
  assert.deepEqual(chain().map((a) => [a.partition, a.line, a.why, a.file]), [[b.id, 1, 'missing', 'journal-3.jsonl']]);
  const said = b.logged.filter((l) => l.includes('decision journal'));
  assert.ok(said.length === 1 && said[0].includes('journal-3.jsonl') && said[0].includes('line 1'), b.logged.join('\n'));
  const part = (await b.health()).pilot.parts[0];
  assert.deepEqual([part.level, part.why, part.by, part.brokenAt, part.brokenWhy, part.brokenFile], [0, 'chain', 'tower', 1, 'missing', 'journal-3.jsonl']);
});

test('tower: with pilot.enabled off a broken journal raises nothing — no alarm beside a health that says off; turned on, the next beat raises it once (D113)', async (t) => {
  const b = await tower(t, { before: breakJournal, heartbeatMs: 50 });
  const chain = () => b.app.auth.alarms().filter((a) => a.what === 'journal_chain');
  assert.deepEqual([chain(), (await b.health()).pilot.enabled], [[], false]);
  assert.ok(!b.logged.some((l) => l.includes('decision journal')), b.logged.join('\n'));
  fs.writeFileSync(path.join(b.home, 'config.json'), JSON.stringify(ON));
  await until(() => chain().length > 0);
  assert.deepEqual(chain().map((a) => [a.partition, a.line]), [[b.id, 2]]);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(chain().length, 1, 'raised once, not at every beat');
});

test('tower: the desk and journals are opened once — what health reads is the journal the tower writes through (D113)', async (t) => {
  const b = await tower(t, { policy: ON });
  assert.deepEqual([...b.app.pilot.journals.keys()], [b.id]);
  assert.equal((await b.health()).pilot.parts[0].head8, null);
  const written = b.app.pilot.journals.get(b.id).append(line(b.id, 'deny'));
  assert.ok(written, 'a line was written');
  assert.equal((await b.health()).pilot.parts[0].head8, written.h.slice(0, 8), 'health heard the line written through app.pilot');
});

test('tower: the start line says, one line each, an account whose state.json was too big to read, one whose file is no JSON, one whose direction was not taken, and one whose fields this version does not know were dropped — off, nothing; turned on, the next beat says it once (D112)', async (t) => {
  const other = tmpDir('centaur-claude-');
  const otherId = partitionId(path.resolve(other), { win: WIN });
  const cut = tmpDir('centaur-claude-');
  const cutId = partitionId(path.resolve(cut), { win: WIN });
  const part = tmpDir('centaur-claude-');
  const partId = partitionId(path.resolve(part), { win: WIN });
  const b = await tower(t, { more: [other, cut, part], heartbeatMs: 40, glanceMs: 600_000, before: ({ home, root, id }) => {
    const state = new State(home);
    state.writePilot(id, 'state', { v: 1, root, name: '개인', declared: 'personal', pad: 'a'.repeat(5000) });
    fs.mkdirSync(state.pilotDir(otherId), { recursive: true });
    fs.writeFileSync(path.join(state.pilotDir(otherId), 'state.json'), JSON.stringify({ v: 1, declared: 'personal', pad: 'a'.repeat(STATE_MAX_BYTES + 40_000) }));
    fs.mkdirSync(state.pilotDir(cutId), { recursive: true });
    fs.writeFileSync(path.join(state.pilotDir(cutId), 'state.json'), '{"v":1,"declared":"pers');
    state.writePilot(partId, 'state', { v: 1, declared: 'personal', directions: { all: { text: '결제를 먼저.' }, projects: {} } });
  } });
  const told = () => b.logged.filter((l) => l.includes('state.json'));
  const beats = count(t, b.app.state, 'writeTower');
  await beats.reach(3);
  assert.deepEqual(told(), [], 'off: nothing');
  fs.writeFileSync(path.join(b.home, 'config.json'), JSON.stringify(ON));
  await beats.reach(beats.n + 3);
  const lines = told();
  assert.equal(lines.length, 4, lines.join('\n'));
  assert.ok(lines.some((l) => l.includes(`pilot/${b.id}/state.json`) && l.includes('dropped')), lines.join('\n'));
  assert.ok(lines.some((l) => l.includes(`pilot/${partId}/state.json`) && l.includes('holds a direction the tower could not take whole') && l.includes('state.json.kept-')), lines.join('\n'));
  assert.ok(lines.some((l) => l.includes(`pilot/${otherId}/state.json`) && l.includes(`${STATE_MAX_BYTES / 1024} KiB`) && l.includes('state.json.kept-')), lines.join('\n'));
  assert.ok(lines.some((l) => l.includes(`pilot/${cutId}/state.json`) && l.includes('could not be read, or is no JSON object') && l.includes('state.json.kept-')), lines.join('\n'));
});

test('tower: the start line names two config folders whose ids met and a root that is no folder, one line each, next to each other (D112)', async (t) => {
  const [a, c] = meetingFolders();
  const long = tooLong();
  const b = await tower(t, { policy: ON, more: [a, c, long] });
  const at = b.logged.findIndex((l) => l.includes('two config folders share an account id'));
  assert.ok(at >= 0, b.logged.join('\n'));
  assert.ok(b.logged[at].includes(a) && b.logged[at].includes(c), b.logged[at]);
  assert.ok(b.logged[at + 1]?.includes(long) && b.logged[at + 1].includes('cannot be an autopilot account'), b.logged.join('\n'));
  assert.deepEqual((await b.health()).pilot.parts.map((p) => p.id), [b.id], 'neither folder of the pair is an account');
});

test('tower: with pilot.enabled off the start line says nothing of accounts; turned on, the next beat says it once (D112)', async (t) => {
  const [a, c] = meetingFolders();
  const long = tooLong();
  const b = await tower(t, { more: [a, c, long], heartbeatMs: 50 });
  const told = () => b.logged.filter((l) => l.includes('two config folders share an account id') || l.includes('cannot be an autopilot account'));
  assert.deepEqual(told(), []);
  fs.writeFileSync(path.join(b.home, 'config.json'), JSON.stringify(ON));
  await until(() => told().length > 0);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(told().length, 2, b.logged.join('\n'));
});

/**
 * Counts what is called on `obj[name]` from now on; the method does what it did. reach(n) resolves once it has been
 * called n times, after the call that made it n has returned and the code that made it (a whole beat) has run: what a
 * test reads then is what n calls left, however long they took to come.
 */
function count(t, obj, name) {
  const waits = [];
  const calls = { n: 0, reach: (n) => (calls.n >= n ? Promise.resolve() : new Promise((resolve) => waits.push({ n, resolve }))) };
  const was = obj[name];
  obj[name] = function counted(...args) {
    calls.n += 1;
    try { return was.apply(this, args); } finally {
      for (const w of waits.filter((x) => x.n <= calls.n)) { waits.splice(waits.indexOf(w), 1); w.resolve(); }
    }
  };
  t.after(() => { obj[name] = was; });
  return calls;
}

test('tower: the autopilot adds no read of the policy to a beat — with no journal, and with a broken journal left unread while it is off, a beat reads it once, as answering already did (D112)', async (t) => {
  for (const before of [() => {}, breakJournal]) {
    const b = await tower(t, { before, heartbeatMs: 40, glanceMs: 600_000 });
    const reads = count(t, b.app.state, 'config');
    const beats = count(t, b.app.state, 'writeTower');
    await beats.reach(3);          // three whole beats, however long a busy machine takes to bring them
    assert.ok(reads.n <= beats.n, `${before.name || 'no journal'}: ${reads.n} reads of the policy in ${beats.n} beats`);
  }
});

test('tower: health reads the policy once a request — off and on: the autopilot\'s status takes the policy health read', async (t) => {
  for (const policy of [null, ON]) {
    const b = await tower(t, { policy, heartbeatMs: 600_000, glanceMs: 600_000 });
    await b.health();              // a first request: what a run reads once is read
    const reads = count(t, b.app.state, 'config');
    for (let i = 0; i < 3; i += 1) assert.equal((await b.health()).pilot.enabled, policy !== null);
    assert.equal(reads.n, 3, `${policy ? 'on' : 'off'}: ${reads.n} reads of the policy in 3 requests`);
  }
});

test('tower: with pilot.enabled off at the start no journal is read or checked, at the start or at a beat; the first beat that finds it on checks them — the alarm then, the account at AP 0, its declaration set beside the journal (D113)', async (t) => {
  const checks = count(t, PilotJournal.prototype, 'check');
  const b = await tower(t, { heartbeatMs: 40, glanceMs: 600_000, before: (o) => {
    breakJournal(o);
    new State(o.home).writePilot(o.id, 'state', { v: 1, root: o.root, name: '개인', declared: 'personal', rev: 1 });
    checks.n = 0;
  } });
  const beats = count(t, b.app.state, 'writeTower');
  await beats.reach(3);
  assert.equal(checks.n, 0, 'off: no journal is checked');
  assert.equal((await b.health()).pilot.enabled, false);
  const chain = () => b.app.auth.alarms().filter((a) => a.what === 'journal_chain');
  fs.writeFileSync(path.join(b.home, 'config.json'), JSON.stringify(ON));
  const at = beats.n;
  await beats.reach(at + 1);
  assert.deepEqual(chain().map((a) => [a.partition, a.line, a.why]), [[b.id, 2, 'hash']], 'the first beat that finds it on raises it');
  assert.equal(checks.n, 1);
  const part = (await b.health()).pilot.parts[0];
  assert.deepEqual([part.level, part.why, part.by, part.brokenAt, part.brokenWhy, part.fromDisk, part.diskCheck], [0, 'chain', 'tower', 2, 'hash', true, { kind: 'unrecorded', name: 'unrecorded' }]);
  await beats.reach(beats.n + 3);
  assert.deepEqual([chain().length, checks.n], [1, 1], 'raised and checked once');
});

test('tower: the beat tells open pages when the autopilot is turned on and off — one pilot event naming the accounts each time it turns, none while it stays as it was', async (t) => {
  const b = await tower(t, { heartbeatMs: 40, glanceMs: 600_000 });
  const ctl = new AbortController();
  t.after(() => ctl.abort());
  const stream = await fetch(`${b.app.base}/api/stream`, { headers: { 'x-centaur-token': b.app.token }, signal: ctl.signal });
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  (async () => { for (;;) { const { done, value } = await reader.read(); if (done) return; text += decoder.decode(value, { stream: true }); } })().catch(() => {});
  const beats = count(t, b.app.state, 'writeTower');
  const frame = `event: pilot\ndata: ${JSON.stringify({ ids: [b.id] })}\n\n`;
  const told = () => text.split(frame).length - 1;
  /** Waits for the stream to hold `n` pilot events, or for twenty beats: beats counted, not a window of time. */
  const toldBy = async (n) => { const last = beats.n + 20; while (told() < n && beats.n < last) await new Promise((r) => setTimeout(r, 10)); };
  /** Five more beats, and a frame of the test's own after them: whatever those beats told is in the text by then. */
  const settle = async (mark) => {
    await beats.reach(beats.n + 5);
    b.app.tower.broadcast('mark', { mark });
    while (!text.includes(`"mark":${mark}`)) await new Promise((r) => setTimeout(r, 10));
  };
  await settle(1);
  assert.equal(told(), 0, 'off from the start: nothing is told');
  fs.writeFileSync(path.join(b.home, 'config.json'), JSON.stringify(ON));
  await toldBy(1);
  await settle(2);
  assert.equal(told(), 1, 'turned on: told once');
  fs.writeFileSync(path.join(b.home, 'config.json'), JSON.stringify({ pilot: { enabled: false } }));
  await toldBy(2);
  await settle(3);
  assert.equal(told(), 2, 'turned off: told once more');
});

test('tower: a raised journal_chain is not reported while the autopilot is off — the door\'s list and the connection list leave it out beside a health that says off — and is reported again, not raised again, once it is on (D112, D113)', async (t) => {
  const b = await tower(t, { policy: ON, before: breakJournal });
  const chain = (list) => list.filter((a) => a.what === 'journal_chain');
  assert.equal(chain(b.app.auth.alarms()).length, 1);
  assert.equal(chain((await b.get('/api/clients')).alarms).length, 1);
  fs.writeFileSync(path.join(b.home, 'config.json'), JSON.stringify({ pilot: { enabled: false } }));
  assert.equal((await b.health()).pilot.enabled, false);
  assert.deepEqual([chain(b.app.auth.alarms()), chain((await b.get('/api/clients')).alarms)], [[], []]);
  fs.writeFileSync(path.join(b.home, 'config.json'), JSON.stringify(ON));
  assert.deepEqual(chain(b.app.auth.alarms()).map((a) => [a.partition, a.line, a.why]), [[b.id, 2, 'hash']]);
  assert.equal(chain((await b.get('/api/clients')).alarms).length, 1);
  assert.equal(b.logged.filter((l) => l.includes('decision journal')).length, 1, 'said once');
});

test('tower: a tower built without the autopilot\'s desk says it is off in health, whatever the policy says (D112)', async (t) => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('결제 모듈을 고쳐줘').end('끝')]);
  const state = new State(tmpDir('centaur-home-'));
  fs.writeFileSync(state.configFile(), JSON.stringify(ON));
  const desk = new Desk({ state, clock: () => T0 });
  const index = new Index({ roots: [root], state, desk, now: () => T0, isAlive: () => true });
  await index.scan();
  const srv = createTower({ index, state, desk, webDir: WEB_DIR, token: 'tok', clock: () => T0 + 7, log: () => {} });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  t.after(() => srv.close());
  const h = await (await fetch(`http://127.0.0.1:${srv.server.address().port}/api/health`, { headers: { 'x-centaur-token': 'tok' } })).json();
  assert.deepEqual(h.pilot, { enabled: false, at: T0 + 7, parts: [], levels: [] });
});

// ── the page's banners ────────────────────────────────────────────────────────────────────────────
// The browser globals the page's modules bind to at import are stubbed; nothing here renders.
async function pageAlarms() {
  const noop = () => {};
  globalThis.window ??= { preact: { h: noop, render: noop }, htm: { bind: () => noop }, preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop } };
  globalThis.window.addEventListener ??= noop;
  globalThis.localStorage ??= { getItem: () => null, setItem: noop };
  globalThis.location ??= { hash: '' };
  globalThis.document ??= { addEventListener: noop };
  return import('../../web/js/clients.js');
}

test('page: every broken account keeps a banner of its own — a journal_chain is one per account, the door\'s alarms one per kind as before, and the broken journals are not pushed out by others (D113)', async () => {
  const { heardAlarm } = await pageAlarms();
  const chain = (partition, line) => ({ type: 'alarm', what: 'journal_chain', partition, line, why: 'hash' });
  let list = [];
  for (const [i, a] of [chain('0a1b2c3d', 2), chain('9f8e7d6c', 5), chain('11223344', 1), chain('55667788', 3)].entries()) list = heardAlarm(list, a, T0 + i);
  assert.deepEqual(list.map((a) => a.partition), ['0a1b2c3d', '9f8e7d6c', '11223344', '55667788'], 'four broken accounts, four banners');
  list = heardAlarm(list, chain('9f8e7d6c', 6), T0 + 9);
  assert.deepEqual(list.map((a) => [a.partition, a.line]), [['0a1b2c3d', 2], ['11223344', 1], ['55667788', 3], ['9f8e7d6c', 6]], 'the same account again takes its own place');
  assert.equal(new Set(list.map((a) => a.key)).size, list.length, 'each its own key');
  for (const [i, kind] of ['page', 'terminal', 'page', 'page', 'terminal'].entries()) list = heardAlarm(list, { type: 'alarm', what: 'ticket_used', kind }, T0 + 20 + i);
  assert.deepEqual(list.filter((a) => a.what === 'ticket_used').map((a) => a.kind), ['page', 'terminal'], 'one per what and kind, as before');
  list = heardAlarm(list, { type: 'alarm', what: 'rotated', by: 'page' }, T0 + 30);
  list = heardAlarm(list, { type: 'alarm', what: 'throttled', fails: 20 }, T0 + 31);
  assert.deepEqual(list.filter((a) => a.what !== 'journal_chain').map((a) => a.what), ['ticket_used', 'rotated', 'throttled'], 'the others: the last three');
  assert.equal(list.filter((a) => a.what === 'journal_chain').length, 4, 'no broken account pushed out');
});

test('page: a broken journal\'s banner shows only while health says the autopilot is on — put away while it is off, back once on again (D112)', async () => {
  const { heardAlarm, alarmsShown } = await pageAlarms();
  let list = heardAlarm([], { type: 'alarm', what: 'journal_chain', partition: '0a1b2c3d', line: 2, why: 'hash' }, T0);
  list = heardAlarm(list, { type: 'alarm', what: 'rotated', by: 'page' }, T0 + 1);
  const shown = (health) => alarmsShown(list, health).map((a) => a.what);
  assert.deepEqual(shown({ pilot: { enabled: true } }), ['journal_chain', 'rotated']);
  for (const off of [{ pilot: { enabled: false } }, {}, null]) assert.deepEqual(shown(off), ['rotated'], JSON.stringify(off));
});

test('page and cockpit: a journal changed from outside while the tower ran, and a break in a file moved aside, each have words of their own in both languages, the same in the banner and the cockpit (D46)', async () => {
  const { alarmWords } = await pageAlarms();
  const { alarmText } = await import('../../src/cli/cockpit/app.js');
  const { setLang, t } = await import('../../web/js/i18n.js');
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const outside = { what: 'journal_chain', partition: '0a1b2c3d', line: 7, why: 'outside', file: null };
    const moved = { what: 'journal_chain', partition: '0a1b2c3d', line: 5, why: 'missing', file: 'journal-7.jsonl' };
    const chain = { what: 'journal_chain', partition: '0a1b2c3d', line: 7, why: 'hash', file: null };
    assert.equal(alarmWords(outside), t('auth.alarm.journal_outside', { partition: '0a1b2c3d', line: '7' }), lang);
    assert.equal(alarmWords(moved), t('auth.alarm.journal_moved', { partition: '0a1b2c3d', line: '5', file: 'journal-7.jsonl' }), lang);
    assert.ok(alarmWords(moved).includes('journal-7.jsonl') && alarmWords(outside).includes('7'), lang);
    assert.equal(new Set([outside, moved, chain].map(alarmWords)).size, 3, `${lang}: three different things, three different sentences`);
    for (const a of [outside, moved, chain]) {
      assert.equal(alarmText(a), alarmWords(a), `${lang} ${a.why}: the cockpit says what the page says`);
      assert.ok(!/{\w+}/.test(alarmWords(a)), alarmWords(a));
    }
  }
  setLang('ko');
});

test('page and cockpit: a broken journal\'s alarm names its account as every surface does — its name, else its kind\'s word, with its folder where two read the same (D46) —, never by the id no other words show; an account the health does not list, by its id', async () => {
  const { alarmWords } = await pageAlarms();
  const { alarmText } = await import('../../src/cli/cockpit/app.js');
  const { setLang, t } = await import('../../web/js/i18n.js');
  const parts = [
    { id: '11bd10af', name: '회사 계정', kind: 'work', root: '/home/u/.claude-work' },
    { id: '22cd20bf', name: null, kind: 'personal', root: '/home/u/.claude' },
    { id: '33de30cf', name: null, kind: 'work', root: '/home/u/.claude-a' },
    { id: '44ef40df', name: null, kind: 'work', root: '/home/u/.claude-b' },
  ];
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const said = (partition, why = 'hash', file = null) => ({ what: 'journal_chain', partition, line: 3, why, file });
    const cases = [
      [said('11bd10af'), '회사 계정'],
      [said('22cd20bf', 'unreadable'), t('ap.part.personal')],
      [said('33de30cf', 'outside'), t('ap.part.folder', { name: t('ap.part.work'), folder: '.claude-a' })],
      [said('44ef40df', 'missing', 'journal-7.jsonl'), t('ap.part.folder', { name: t('ap.part.work'), folder: '.claude-b' })],
    ];
    for (const [a, name] of cases) {
      const words = alarmWords(a, parts);
      assert.ok(words.includes(name), `${lang}: ${words}`);
      assert.ok(!words.includes(a.partition), `${lang}: no id in ${words}`);
      assert.equal(alarmText(a, parts), words, `${lang} ${a.why}: the cockpit says what the page says`);
    }
    // Not listed (the health not read yet, or another tower's): by its id, as before.
    assert.ok(alarmWords(said('55aa50ef'), parts).includes('55aa50ef'));
    assert.equal(alarmText(said('55aa50ef'), parts), alarmWords(said('55aa50ef'), parts));
  }
  setLang('ko');
});

test('page: an account whose journal holds lines the tower did not write says so in its popover row — why it is at AP 0, and its journal — in both languages', async () => {
  await pageAlarms();
  const { whyKey, journalKey } = await import('../../web/js/pilot.js');
  const { setLang, t } = await import('../../web/js/i18n.js');
  const part = { why: 'chain', by: 'tower', at: T0, brokenAt: 7, brokenWhy: 'outside', head8: 'abcdef01' };
  assert.deepEqual(whyKey(part), { key: 'ap.down.outside', vars: { line: 7 } });
  assert.deepEqual(journalKey(part), { key: 'ap.journal.outside', vars: { line: 7 } });
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const key of ['ap.down.outside', 'ap.journal.outside']) assert.ok(t(key, { line: 7 }).includes('7') && t(key, { line: 7 }) !== key, `${lang} ${key}`);
    assert.notEqual(t('ap.down.outside', { line: 7 }), t('ap.down.chain', { line: 7 }), lang);
  }
  setLang('ko');
});

test('page: in [결정] a line is marked by where it is in the journal — the tower marks one at or after the place its chain broke (after) or whose seq is below where its file starts (below), and a seq below 1 is marked too — never by its seq against the break\'s', async () => {
  await pageAlarms();
  const { unvouched } = await import('../../web/js/timeline.js');
  assert.deepEqual([unvouched({ seq: 3, after: true }), unvouched({ seq: 3, below: true }), unvouched({ seq: 0 }), unvouched({ seq: -5 })], [true, true, true, true]);
  assert.deepEqual([unvouched({ seq: 3 }), unvouched({ seq: 3, after: false, below: false }), unvouched({}), unvouched({ seq: 'x', after: true })], [false, false, false, false]);
  assert.deepEqual([unvouched({ seq: 9 }, { brokenAt: 5 }), unvouched({ seq: 1 }, { brokenAt: 0 })], [false, false], 'the seq a break is at marks nothing: a line after it is marked by its place');
});

test('page: [더 보기] goes on from the place the tower gave (next) — a page that brought no line still moves on — and the newest page read again keeps the cursor of the pages below it', async () => {
  await pageAlarms();
  const { olderOnto, newestOnto, nextBefore } = await import('../../web/js/timeline.js');
  const shown = { partition: 'a', lines: [{ seq: 10, place: 'c9:1' }, { seq: 9, place: 'c9:0' }], more: true, next: 'c9:0' };
  assert.equal(nextBefore(shown), 'c9:0');
  const empty = olderOnto(shown, { partition: 'a', lines: [], more: true, next: '5:0' }, 'c9:0');
  assert.deepEqual([empty.lines.map((l) => l.seq), empty.more, nextBefore(empty)], [[10, 9], true, '5:0'], 'nothing new, and on from below journal-5 next time');
  const end = olderOnto(empty, { partition: 'a', lines: [{ seq: 2, place: '1:1' }, { seq: 1, place: '1:0' }], more: false, next: null }, '5:0');
  assert.deepEqual([end.lines.map((l) => l.seq), end.more], [[10, 9, 2, 1], false]);
  assert.equal(olderOnto(empty, { partition: 'a', lines: [{ seq: 3, place: '3:0' }], more: false, next: null }, 'c9:0'), empty, 'an answer for a cursor no longer the one shown is not taken');
  assert.equal(nextBefore({ partition: 'a', lines: [{ seq: 5, place: '5:0' }], more: true }), '5:0', 'with no cursor given, the place of the oldest line shown');
  assert.equal(nextBefore({ partition: 'a', lines: [{ seq: 5 }], more: true, next: 4 }), null, 'a seq is no place');
  const merged = newestOnto(empty, { partition: 'a', lines: [{ seq: 11, place: 'c9:2' }, { seq: 10, place: 'c9:1' }], more: true, next: 'c9:1' });
  assert.deepEqual([merged.lines.map((l) => l.seq), merged.more, nextBefore(merged)], [[11, 10, 9], true, '5:0']);
});

test('page: for every kind of break the alarm the stream brings and the banner the health draws are the same break — line, why and file — so closing one closes the other and both say the same words (D113)', async (t) => {
  const { alarmWords } = await pageAlarms();
  const { journalBanners, journalBreak } = await import('../../web/js/pilot.js');
  const rolledJournal = (gone) => ({ home, id }) => {
    const j = new PilotJournal({ state: new State(home), partition: id, clock: () => T0, maxBytes: 1500 });
    for (let i = 0; i < 6; i += 1) j.append(line(id, 'deny'));
    fs.rmSync(path.join(new State(home).pilotDir(id), gone));
  };
  const outside = async (b) => {
    const last = b.app.pilot.journals.get(b.id).append(line(b.id, 'deny'));
    fs.appendFileSync(path.join(b.home, 'pilot', b.id, 'journal.jsonl'), `${JSON.stringify(sealLine(line(b.id, 'allow'), { seq: last.seq + 1, prev: last.h, at: T0, hash: utf16Hash }))}\n`);
  };
  const cases = [
    ['a line changed in the current file', { before: breakJournal }, ['hash', null]],
    ['a journal that cannot be read', { before: unreadableJournal }, ['unreadable', null]],
    ['the newest file moved aside gone', { before: rolledJournal('journal-3.jsonl') }, ['missing', null]],
    ['an older file moved aside gone', { before: rolledJournal('journal-1.jsonl') }, ['missing', 'journal-3.jsonl']],
    ['lines appended from outside while it runs', { after: outside, heartbeatMs: 40 }, ['outside', null]],
  ];
  for (const [what, { before = () => {}, after = null, heartbeatMs }, [why, file]] of cases) {
    const b = await tower(t, { policy: ON, before, ...(heartbeatMs ? { heartbeatMs } : {}) });
    if (after) await after(b);
    const chain = () => b.app.auth.alarms().filter((a) => a.what === 'journal_chain');
    await soon(() => chain().length > 0);
    const [alarm] = chain();
    const health = (await b.health()).pilot;
    const [banner] = journalBanners([], health, new Set());
    assert.deepEqual([alarm.why, alarm.file], [why, file], what);
    assert.deepEqual([banner.line, banner.why, banner.file ?? null], [alarm.line, alarm.why, alarm.file], `${what}: the health's break is the alarm's`);
    assert.equal(journalBreak(banner), journalBreak(alarm), `${what}: one key`);
    assert.deepEqual(journalBanners([], health, new Set([journalBreak(alarm)])), [], `${what}: the alarm closed, the health brings no banner back`);
    assert.equal(alarmWords(banner), alarmWords(alarm), `${what}: the same words`);
  }
});

/** A journal of an earlier run just under JOURNAL_MAX_BYTES, its chain whole: the next few lines move it aside. */
function nearlyFull({ home, id }) {
  const dir = new State(home).pilotDir(id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let prev = '0'.repeat(64);
  const chunks = [];
  let size = 0;
  for (let seq = 1; ; seq += 1) {
    const l = sealLine(line(id, 'deny'), { seq, prev, at: T0, hash: utf16Hash });
    const text = `${JSON.stringify(l)}\n`;
    if (size + Buffer.byteLength(text) > JOURNAL_MAX_BYTES - 300) break;
    chunks.push(text);
    size += Buffer.byteLength(text);
    prev = l.h;
  }
  fs.writeFileSync(path.join(dir, 'journal.jsonl'), chunks.join(''), { mode: 0o600 });
}

test('tower: the tower\'s own move aside before the files moved aside are checked is no break — the policy off at the start, turned on, and a decision moving the journal aside before the next beat (D113)', async (t) => {
  const b = await tower(t, { policy: { pilot: { enabled: false } }, before: nearlyFull, heartbeatMs: 200 });
  fs.writeFileSync(path.join(b.home, 'config.json'), JSON.stringify(ON));
  for (let i = 0; i < 3; i += 1) {
    const r = await fetch(`${b.app.base}/api/autopilot/off`, { method: 'POST', headers: { 'x-centaur-token': b.app.token, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 200);
  }
  assert.ok(fs.readdirSync(path.join(b.home, 'pilot', b.id)).includes('journal-1.jsonl'), 'it moved the journal aside');
  const journal = b.app.pilot.journals.get(b.id);
  await soon(() => journal.movedCheck !== null);
  await journal.movedCheck;
  const part = (await b.health()).pilot.parts[0];
  assert.deepEqual([b.app.auth.alarms().filter((a) => a.what === 'journal_chain'), part.brokenAt, part.why], [[], null, 'off']);
});

test('tower: a file moved aside planted while the tower runs is caught when [결정] reads the journal — journal_chain why outside naming that file, AP 0, and health says where (D113)', async (t) => {
  const b = await tower(t, { policy: ON, before: ({ home, id }) => {
    const j = new PilotJournal({ state: new State(home), partition: id, clock: () => T0, maxBytes: 1500 });
    for (let i = 0; i < 6; i += 1) j.append(line(id, 'deny'));
  } });
  const journal = b.app.pilot.journals.get(b.id);
  await soon(() => journal.movedCheck !== null);
  await journal.movedCheck;
  const planted = sealLine(line(b.id, 'allow'), { seq: 1, prev: '0'.repeat(64), at: T0, hash: utf16Hash });
  fs.writeFileSync(path.join(b.home, 'pilot', b.id, 'journal-999999.jsonl'), `${JSON.stringify(planted)}\n`);
  const page = await b.get(`/api/autopilot/journal?partition=${b.id}`);
  assert.ok(page.lines.some((l) => l.choice.action === 'allow'), 'still shown');
  const chain = b.app.auth.alarms().filter((a) => a.what === 'journal_chain');
  assert.deepEqual(chain.map((a) => [a.line, a.why, a.file]), [[1, 'outside', 'journal-999999.jsonl']]);
  const part = (await b.health()).pilot.parts[0];
  assert.deepEqual([part.level, part.why, part.brokenAt, part.brokenWhy, part.brokenFile], [0, 'chain', 1, 'outside', 'journal-999999.jsonl']);
});

test('page: the words for an outside change say the journal changed outside the tower — lines taken away or changed too, not only lines added — in both languages', async () => {
  await pageAlarms();
  const { setLang, t } = await import('../../web/js/i18n.js');
  for (const [lang, said, wrong] of [['ko', '관제탑 밖에서', '쓰지 않은'], ['en', 'outside the tower', 'did not write']]) {
    setLang(lang);
    for (const key of ['auth.alarm.journal_outside', 'ap.down.outside', 'ap.journal.outside']) {
      const words = t(key, { partition: '0a1b2c3d', line: 7 });
      assert.ok(words.includes(said) && !words.includes(wrong), `${lang} ${key}: ${words}`);
    }
  }
  setLang('ko');
});

test('page and console: an outside change of the current file says no line is written until the tower starts again; one of a file moved aside names that file, and the page says it too (ko and en)', async () => {
  const { alarmWords } = await pageAlarms();
  const { alarmText } = await import('../../src/cli/cockpit/app.js');
  const { setLang, t } = await import('../../web/js/i18n.js');
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const current = { what: 'journal_chain', partition: '0a1b2c3d', line: 7, why: 'outside', file: null };
    const moved = { what: 'journal_chain', partition: '0a1b2c3d', line: 1, why: 'outside', file: 'journal-999999.jsonl' };
    assert.equal(alarmWords(current), t('auth.alarm.journal_outside', { partition: '0a1b2c3d', line: '7' }), lang);
    assert.equal(alarmWords(moved), t('auth.alarm.journal_outside_moved', { partition: '0a1b2c3d', line: '1', file: 'journal-999999.jsonl' }), lang);
    assert.ok(alarmWords(moved).includes('journal-999999.jsonl'), lang);
    assert.ok(alarmWords(current).includes(lang === 'ko' ? '다시 시작할 때까지' : 'until the tower starts again'), `${lang}: ${alarmWords(current)}`);
    assert.ok(!alarmWords(moved).includes(lang === 'ko' ? '다시 시작할 때까지' : 'until the tower starts again'), `${lang}: lines go on after a file moved aside changed`);
    for (const a of [current, moved]) assert.equal(alarmText(a), alarmWords(a), lang);
  }
  setLang('ko');
});

test('page: two breaks told for one account — each its own banner key; the health\'s banner is the earliest\'s, so closing that alarm brings no banner back for it, and the other stays its own (D113)', async () => {
  await pageAlarms();
  const { journalBanners, journalBreak } = await import('../../web/js/pilot.js');
  const state = new State(tmpDir('centaur-home-'));
  const root = tmpDir('centaur-claude-');
  const id = partitionId(path.resolve(root), { win: WIN, hash: utf16Hash });
  const j = new PilotJournal({ state, partition: id, clock: () => T0, maxBytes: 1500 });
  for (let i = 0; i < 10; i += 1) j.append(line(id, 'deny'));
  const dir = state.pilotDir(id);
  const last = JSON.parse(fs.readFileSync(path.join(dir, 'journal.jsonl'), 'utf8').trim().split('\n').at(-1));
  let on = false;
  const told = [];
  const { openPilot } = await import('../../src/store/pilotdesk.js');
  const o = openPilot({ state, roots: [root], clock: () => T0, policy: () => (on ? ON : {}), onBroken: (b) => told.push({ what: 'journal_chain', ...b }) });
  o.desk.takeOwnership();
  const f = path.join(dir, 'journal-3.jsonl');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('"action":"deny"', '"action":"wait"'));
  const later = new Date(T0 + 86_400_000);
  fs.utimesSync(f, later, later);
  fs.appendFileSync(path.join(dir, 'journal.jsonl'), `${JSON.stringify(sealLine(line(id, 'allow'), { seq: last.seq + 1, prev: last.h, at: T0, hash: utf16Hash }))}\n`);
  on = true;
  o.verify();
  assert.equal(told.length, 2, JSON.stringify(told));
  const keys = told.map(journalBreak);
  assert.equal(new Set(keys).size, 2, 'two breaks, two keys');
  const status = o.desk.status({ journals: o.journals, now: T0, policy: ON });
  const [banner] = journalBanners([], status, new Set());
  assert.deepEqual([banner.line, banner.why, banner.file], [told[0].line, told[0].why, told[0].file], 'the health says the earliest break, as its alarm did');
  assert.equal(journalBreak(banner), keys[0]);
  assert.deepEqual(journalBanners([], status, new Set([keys[0]])), [], 'its alarm closed: no banner back from the health');
  assert.deepEqual(journalBanners([{ ...told[1], key: 'journal_chain:x:1' }], status, new Set([keys[0]])).map(journalBreak), [keys[1]], 'the other break keeps its own banner');
});

test('tower: with pilot.enabled off, each row still says its account and the overview carries no plan; turned on while it runs, the next overview carries it', async (t) => {
  const b = await tower(t);
  const o = await b.get('/api/overview');
  assert.equal(o.sessions[0].partition, b.id);
  assert.equal('plan' in o, false, JSON.stringify(o.plan));
  fs.writeFileSync(path.join(b.home, 'config.json'), JSON.stringify(ON));
  const later = await b.get('/api/overview');
  assert.ok(later.plan && Object.hasOwn(later.plan, b.id), JSON.stringify(later.plan));
});

test('tower: with pilot.enabled on, each row says its account and the overview carries the plan by account', async (t) => {
  const b = await tower(t, { policy: ON });
  const o = await b.get('/api/overview');
  assert.equal(o.sessions[0].partition, b.id);
  assert.ok(o.plan && Object.hasOwn(o.plan, b.id), JSON.stringify(o.plan));
});

test('tower: a journal something else writes while the tower opens it is told at once — the door\'s alarms have journal_chain why outside after the start, and the account is AP 0 by the tower (D113)', async (t) => {
  const lstat = fs.lstatSync;
  t.after(() => { fs.lstatSync = lstat; });
  let planted = false;
  const b = await tower(t, {
    policy: ON,
    before: ({ home, root, id }) => {
      // A declaration on disk: the opening check reads the journal again for its last record of one.
      new State(home).writePilot(id, 'state', { v: 1, root, name: '개인', declared: 'personal' });
      // Something other than the tower writes the journal between the check and that second read.
      fs.lstatSync = function (file, ...rest) {
        if (!planted && String(file).endsWith('journal.jsonl') && /lastWhere/.test(new Error().stack)) {
          planted = true;
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.appendFileSync(file, '{"seq":1,"planted":true}\n');
        }
        return lstat.call(this, file, ...rest);
      };
    },
  });
  fs.lstatSync = lstat;
  assert.equal(planted, true, 'the journal was written while the tower opened it');
  const chain = b.app.auth.alarms().filter((a) => a.what === 'journal_chain');
  assert.deepEqual(chain.map((a) => [a.partition, a.line, a.why]), [[b.id, 1, 'outside']], JSON.stringify(b.app.auth.alarms()));
  const part = (await b.health()).pilot.parts[0];
  assert.deepEqual([part.level, part.by, part.why], [0, 'tower', 'chain']);
});

/**
 * A tower with the autopilot on and one session at work, started ten seconds ago. turnBack() hands its turn back: the
 * session's end is appended to its transcript and the index scans it.
 */
async function working(t, more = {}) {
  const root = tmpDir('centaur-claude-');
  const f = fake({ start: Date.now() - 10_000 }).prompt('테스트 돌려줘');
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(ON));
  const app = await runTower({ root: [root], home, port: 0, quiet: true, ...more });
  t.after(() => app.stop());
  const turnBack = async () => {
    const n = f.records.length;
    f.end('테스트가 통과했습니다');
    fs.appendFileSync(app.index.entries.get(f.id).file, `${f.records.slice(n).map((r) => JSON.stringify(r)).join('\n')}\n`);
    await app.index.scan();
  };
  return { app, home, id: partitionId(path.resolve(root), { win: WIN }), sessionId: f.id, turnBack };
}

test('tower: with the policy on the watch counts a session whose turn came back into points.json, by account, day and kind', async (t) => {
  const { app, home, id, turnBack } = await working(t, { loopMs: 3_600_000, loopRemakeMs: 0 });
  assert.equal(app.index.overview().sessions[0].status.state, 'working');
  app.pilot.loop.tick();
  await turnBack();
  assert.deepEqual(app.pilot.loop.tick().map((p) => [p.kind, p.partition]), [['turn_back', id]]);
  assert.ok(Object.values(app.pilot.desk.pointDays(id)).some((d) => d.turn_back === 1));
  assert.ok(fs.existsSync(path.join(home, 'pilot', id, 'points.json')));
});

test('tower: with pilot.enabled off the watch\'s beat is a look at the policy the index holds — the policy file unchanged, it is not read again, no overview is made and nothing is counted', async (t) => {
  const b = await tower(t, { policy: { pilot: { enabled: false } }, heartbeatMs: 600_000, glanceMs: 600_000, loopMs: 3_600_000 });
  b.app.pilot.loop.tick();          // a first beat: what a run reads once is read
  const reads = count(t, b.app.state, 'config');
  const made = count(t, b.app.index, 'overview');
  const counted = count(t, b.app.pilot.desk, 'countPoint');
  for (let i = 0; i < 3; i += 1) assert.deepEqual(b.app.pilot.loop.tick(), []);
  assert.deepEqual([reads.n, made.n, counted.n, b.app.pilot.loop.view()], [0, 0, 0, null]);
});

test('tower: once stopped, the watch looks no more — a turn that comes back after app.stop() is not counted', async (t) => {
  const w = await working(t, { loopMs: 20, loopRemakeMs: 0, heartbeatMs: 600_000, glanceMs: 600_000 });
  const looks = count(t, w.app.index, 'overview');
  await until(() => looks.n >= 2);
  assert.ok(looks.n >= 2, 'the watch\'s own timer looked, twice: it runs');
  await w.app.stop();
  const counted = count(t, w.app.pilot.desk, 'countPoint');
  const before = looks.n;
  await w.turnBack();               // what a watch still running would count at its next look
  w.app.index.emit('change', [w.sessionId]);
  await new Promise((done) => setTimeout(done, 200));
  assert.deepEqual([looks.n - before, counted.n], [0, 0]);
});

test('tower: a look of the watch that fails is said once in the tower\'s log, with the error\'s message', async (t) => {
  const b = await tower(t, { policy: ON, heartbeatMs: 600_000, glanceMs: 600_000, loopMs: 3_600_000 });
  b.app.index.overview = () => { throw new Error('the index is half read'); };
  assert.deepEqual([b.app.pilot.loop.tick(), b.app.pilot.loop.tick()], [[], []]);
  assert.equal(b.logged.filter((l) => l.includes('the index is half read')).length, 1, b.logged.join('\n'));
});
