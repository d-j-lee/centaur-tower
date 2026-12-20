// The tower and the autopilot: the desk and journals it opens once (src/store/pilotdesk.js openPilot), what health says
// of them, the alarm of a journal whose chain broke, and what the start line tells — all of it only while pilot.enabled
// is on (D112, D113).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { runTower } from '../../src/cli/tower.js';
import { State } from '../../src/store/state.js';
import { PilotDesk } from '../../src/store/pilotdesk.js';
import { PilotJournal, utf16Hash } from '../../src/store/pilotjournal.js';
import { partitionId } from '../../src/core/partition.js';
import { lineBody } from '../../src/core/pilot/record.js';

const WIN = process.platform === 'win32';
const ON = { pilot: { enabled: true } };
async function tower(t, { policy = null, before = () => {}, heartbeatMs, more = [] } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('결제 모듈을 고쳐줘').end('끝')]);
  const home = tmpDir('centaur-home-');
  if (policy) fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(policy));
  const id = partitionId(path.resolve(root), { win: WIN });
  before({ home, root, id });
  const logged = [];
  const app = await runTower({ root: [root, ...more], home, port: 0, quiet: true, log: (...a) => logged.push(a.join(' ')), ...(heartbeatMs ? { heartbeatMs } : {}) });
  t.after(() => app.stop());
  const health = async () => (await fetch(`${app.base}/api/health`, { headers: { 'x-centaur-token': app.token } })).json();
  return { app, home, root, id, logged, health };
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
