// --pad changes where the page starts. The same door, ticket lifetimes and read-only export still apply.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';
import { OPTIONS, parseArgs, UsageError } from '../../src/cli/args.js';
import { runTower } from '../../src/cli/tower.js';
import { LAUNCHER_TICKET_MS } from '../../src/server/auth.js';
import { renderSnapshot } from '../../src/snapshot/snapshot.js';

const BIN = fileURLToPath(new URL('../../bin/centaur.js', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', timeout: 30_000 });

test('--pad is a switch only for the tower, demo and snapshot', () => {
  for (const [command, spec] of Object.entries(OPTIONS)) {
    if (['tower', 'demo', 'snapshot'].includes(command)) {
      assert.deepEqual(parseArgs(['--pad'], spec), { _: [], pad: true }, command);
      assert.equal(parseArgs(['--pad', '--no-pad'], spec).pad, false, command);
    } else assert.throws(() => parseArgs(['--pad'], spec), UsageError, command);
  }
  const help = run('--help');
  assert.equal(help.status, 0);
  assert.ok(/Options \(tower, demo, snapshot\)\n  --pad +.*tablet/i.test(help.stdout));
});

/** Check a link without including it in any assertion's output. */
function pageTicket(url, app) {
  assert.ok(url?.startsWith(`${app.base}/#ticket=`));
  const ticket = /#ticket=([A-Za-z0-9_-]{32})&next=%2Fpad$/.exec(url)?.[1];
  assert.ok(ticket && ticket !== app.token);
  return ticket;
}

test('tower --pad prints one page link, and keeps the destination on fresh links', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  const input = new PassThrough();
  const app = await runTower({ port: 0, root: [tmpDir()], home: tmpDir(), pad: true, input });
  t.after(() => app.stop());
  assert.equal(app.host, '127.0.0.1');
  assert.equal((await fetch(`${app.base}/api/overview`)).status, 401);
  const links = () => lines.flatMap((line) => /^ +open +(\S+)/.exec(line)?.[1] ?? []);
  assert.equal(links().length, 1);
  input.write('t\n');
  const digit = /type (\d) for a page link/.exec(lines.at(-1))?.[1];
  assert.ok(digit);
  input.write(`${digit}\n`);
  assert.equal(links().length, 2);
  for (const url of [...links(), app.url]) {
    const ticket = pageTicket(url, app);
    assert.equal(app.auth.claim(ticket, { peer: 'pad' }).kind, 'page');
  }
  assert.equal(app.auth.waiting(), 0);
});

test('demo --pad --open gives only the launcher the short-lived ticket', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  const launched = [];
  const app = await runTower({ port: 0, demo: true, pad: true, open: true, input: null, launch: (url) => launched.push(url) });
  t.after(() => app.stop());
  assert.equal(launched.length, 1);
  pageTicket(launched[0], app);
  assert.ok(lines.every((line) => !line.includes('ticket=') && !line.includes(app.token)));
  assert.deepEqual(app.auth.waitingTickets().map((w) => [w.by, w.expiresAt - w.at]), [['launcher', LAUNCHER_TICKET_MS]]);
});

test('an explicit --no-auth with --pad opens and prints the local hash without minting a ticket', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  const launched = [];
  const app = await runTower({ port: 0, root: [tmpDir()], home: tmpDir(), auth: false, pad: true, open: true, input: null, launch: (url) => launched.push(url) });
  t.after(() => app.stop());
  const target = `${app.base}/#/pad`;
  assert.ok(app.url === target && launched.length === 1 && launched[0] === target);
  assert.ok(lines.some((line) => line.trim() === `open    ${target}`));
  assert.ok(lines.some((line) => line.includes('authentication is off')));
  assert.equal(app.auth.waiting(), 0);
});

const snapshot = (html) => JSON.parse(/window\.__CENTAUR_SNAPSHOT__ = (.*?);<\/script>/s.exec(html)[1]);

test('snapshot --demo --pad produces one masked file with the tablet console as its first view', () => {
  const out = path.join(tmpDir(), '태블릿 관제.html');
  const result = run('snapshot', '--demo', '--pad', '--out', out);
  assert.equal(result.status, 0, result.stderr);
  const html = fs.readFileSync(out, 'utf8');
  const data = snapshot(html);
  assert.equal(data.meta.pad, true);
  assert.equal(data.meta.redacted, true);
  assert.ok(data.overview.sessions.length > 0);
  assert.ok(html.includes('Content-Security-Policy'));
});

test('the tablet view works in a fragment too and leaves the default export of the same data alone', () => {
  const data = { meta: { redacted: true } };
  const fragment = renderSnapshot(data, undefined, { pad: true, fragment: true });
  assert.deepEqual(snapshot(fragment).meta, { redacted: true, pad: true });
  assert.deepEqual(snapshot(renderSnapshot(data)).meta, { redacted: true });
});
