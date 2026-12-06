// The tower's own stop (src/cli/tower.js runTower → stop) ends a run of the assisting session in flight, as
// `centaur brief`'s stop does (killAll): the child goes, its run directory goes, and a "stopped" record is kept. The
// tower is started in this process and stopped without the process exiting, so the 'exit' hook of src/assist/run.js
// cannot be what ends the run.
// The `claude` it finds is a fake that never answers, and PATH holds nothing else: the real one cannot be found (on
// Windows a claude.exe anywhere on PATH would come before a claude.cmd), so it is never run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { runTower } from '../../src/cli/tower.js';
import { killAll, liveRuns } from '../../src/assist/run.js';
import { AssistLog, sessionScope } from '../../src/store/assistlog.js';
import { running, leftovers } from '../procs.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, '..', 'fixtures', 'fake-claude.mjs');

/** Sets environment variables until the test ends, then puts back what was there (absent stays absent). */
function withEnv(t, vars) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
}

/** A directory holding a `claude` that is the fake (test/fixtures/fake-claude.mjs), run by this node. */
function fakeClaudeDir() {
  const dir = tmpDir('centaur-bin-');
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(dir, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "${FIXTURE}" %*\r\n`);
  } else {
    // Not exec: sh waits for the fake, which is then the run's grandchild, as under a wrapper that does not exec. A stop
    // that ended the run's own child alone would leave the fake running (on Windows cmd.exe does the same).
    fs.writeFileSync(path.join(dir, 'claude'), `#!/bin/sh\n"${process.execPath}" "${FIXTURE}" "$@"\nexit $?\n`, { mode: 0o755 });
  }
  return dir;
}

const until = async (check, what) => {
  for (let i = 0; i < 1500; i += 1) { if (check()) return; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error(`waited for ${what}`);
};

test('the tower\'s stop ends an assisting run in flight: the child goes, its directory goes, and the record says "stopped"', { timeout: 60_000 }, async (t) => {
  t.after(() => killAll());           // whatever this test left going does not outlive it
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  withEnv(t, {
    CENTAUR_CLAUDE: undefined,
    PATH: fakeClaudeDir(),
    FAKE_CLAUDE_MODE: 'hang',
    FAKE_CLAUDE_LOG: log,
  });
  const root = tmpDir('centaur-claude-');
  const session = fake().prompt('결제 모듈을 리팩터링해줘').tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('끝났습니다');
  writeTree(root, [session]);
  const home = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ assist: { enabled: true } }));

  const app = await runTower({ port: 0, root: [root], home, quiet: true, log: () => {} });
  let stopped = false;
  t.after(async () => { if (!stopped) await app.stop(); });
  const call = (p, init = {}) => fetch(app.base + p, { ...init, headers: { 'x-centaur-token': app.token, ...(init.body ? { 'content-type': 'application/json' } : {}) } });
  // What a page on the stream hears, up to the stream's end (the tower closes it as it stops).
  const stream = (await call('/api/stream')).body.getReader();
  const heard = (async () => {
    const decoder = new TextDecoder();
    let text = '';
    try { for (;;) { const { value, done } = await stream.read(); if (done) break; text += decoder.decode(value, { stream: true }); } } catch { /* cut off as the tower closed */ }
    return text;
  })();

  const preview = await call(`/api/sessions/${session.id}/assist/preview`);
  assert.equal(preview.status, 200, await preview.clone().text());
  const { sha, claude } = await preview.json();
  assert.equal(claude, true, 'the fake on PATH is the claude it found');
  const started = await call(`/api/sessions/${session.id}/assist`, { method: 'POST', body: JSON.stringify({ sha }) });
  assert.equal(started.status, 202, await started.clone().text());
  const { runId } = await started.json();
  await until(() => fs.existsSync(log), 'the fake claude to start');
  const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
  // If the stop under test leaves the fake running, the test fails; the fake must not also keep this file from ending.
  const left = leftovers(t);
  left.saw(seen.pid);
  assert.notEqual(seen.ppid, process.pid, 'the fake is the child of what the run started, not the run\'s own child');
  assert.equal(seen.centaurHome, path.resolve(home));
  assert.ok(fs.existsSync(seen.cwd), 'the run directory is there while it runs');
  assert.equal(liveRuns(), 1);

  stopped = true;
  await app.stop();

  assert.equal(fs.existsSync(seen.cwd), false, 'the run directory is gone once the stop is done');
  assert.equal(fs.existsSync(`${seen.cwd}.pid`), false, 'and its pid file');
  assert.equal(fs.existsSync(path.join(home, 'assist', 'run.lock')), false, 'the run lock is let go');
  const kept = new AssistLog(home).list(sessionScope(session.id));
  assert.deepEqual(kept.map((r) => [r.runId, r.error]), [[runId, 'stopped']], 'the record says the run was stopped');
  const events = [...(await heard).matchAll(/^event: assist\ndata: (.+)$/gm)].map((m) => JSON.parse(m[1]));
  assert.deepEqual(events.filter((e) => e.runId === runId).map((e) => e.state), ['running', 'failed'], 'a page on the stream hears that the run ended, before the stream closes');
  await until(() => liveRuns() === 0, 'the child to be reaped');
  await until(() => !running(seen.pid), 'the fake claude to be gone');
  left.ended(seen.pid);
});
