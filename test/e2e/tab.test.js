// End-to-end: the page's tab (D82). Its title counts the sessions that wait on the human, `(n) Centaur Tower`, and by the
// same count its icon is the tower's own with the ⚑ badge (web/js/favicon.js) — the core's count of rows in needs_you, on
// the demo and over every coherence fixture (D46: the tab names no session, so it says none of a session's facts, as
// test/fixtures/surfaces.js OMISSIONS lists). With nobody waiting the icon is the one index.html links; a request at the
// gate makes the badge and its end takes it away. A locked page counts nobody, as its title does not. A snapshot keeps the
// icon it was written with. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { buildSnapshot, renderSnapshot } from '../../src/snapshot/snapshot.js';
import { FIXTURES, OMISSIONS, sessionOf, writeStateOf, factsOf, truthOf, compare } from '../fixtures/surfaces.js';
import { faviconHref } from '../../web/js/favicon.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser } from './browser.js';

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

async function open(t, url, { ignore = null } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page, { ignore });
  await page.goto(url);
  await waitOrTell(page, '.strip', seen);
  return { page, problems: seen.problems };
}

/** What the tab says: its title and the href of its icon, as the document has them. */
const tabOf = (page) => page.evaluate(() => ({ title: document.title, icon: document.querySelector('link[rel="icon"]')?.getAttribute('href') ?? null }));
/** The tab for this many sessions waiting on the human. */
const tabFor = (n) => ({ title: n ? `(${n}) Centaur Tower` : 'Centaur Tower', icon: faviconHref(n) });
/** The core's count: the overview's rows whose state is needs_you. */
const needing = (app) => app.index.overview().sessions.filter((s) => s.status.state === 'needs_you').length;
/** Waits until the tab says `want` (the page reads the board on its own time), then returns what it says. */
async function tabSays(page, want) {
  await page.waitForFunction(({ title, icon }) => document.title === title && document.querySelector('link[rel="icon"]')?.getAttribute('href') === icon, want).catch(() => {});
  return tabOf(page);
}

test('the demo has sessions waiting on the human: the title counts them and the icon carries the ⚑ badge, by the core\'s count', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const { page, problems } = await open(t, app.url);
  const n = needing(app);
  assert.ok(n > 0, `the demo has sessions waiting on the human (${n})`);
  assert.deepEqual(await tabSays(page, tabFor(n)), tabFor(n));
  assert.notEqual(tabFor(n).icon, faviconHref(0), 'the badge');
  assert.deepEqual(problems, []);
});

test('nobody waiting: the icon index.html links; a request at the gate makes the badge with the title\'s (1), and its end takes both away', async (t) => {
  const root = tmpDir('centaur-claude-');
  const id = 'fa000001-de00-4000-8000-000000000001';
  writeTree(root, [new FakeSession({ id, cwd: '/work/tab', start: Date.now() - 20_000, branch: 'tab' }).prompt('탭 아이콘을 시험하는 세션입니다').say('작업합니다.')]);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  const { page, problems } = await open(t, app.url);
  const linked = /<link rel="icon" href="([^"]+)">/.exec(fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'web', 'index.html'), 'utf8'))[1];
  assert.equal(needing(app), 0);
  assert.deepEqual(await tabSays(page, tabFor(0)), { title: 'Centaur Tower', icon: linked }, 'the plain icon, as index.html links it');

  const a = app.desk.requestApproval({ sessionId: id, tool: 'Bash', command: 'git push --force origin main', segment: 'git push --force origin main', rule: 'force-push', why: '' });
  app.tower.broadcast('approval', { id: a.id, sessionId: id });
  app.tower.broadcast('change', { ids: [id] });
  await page.locator(`.approval[data-approval="${a.id}"]`).waitFor();
  assert.equal(needing(app), 1);
  assert.deepEqual(await tabSays(page, tabFor(1)), tabFor(1), 'a session waits at the gate: (1) and the badge');

  app.desk.withdrawApproval(a.id, 'test');
  app.tower.broadcast('change', { ids: [id] });
  assert.deepEqual(await tabSays(page, tabFor(0)), tabFor(0), 'nobody waits again: neither');
  assert.deepEqual(problems, []);
});

test('a locked page counts nobody: neither the (n) in its title nor the badge on its icon, though its last board had sessions waiting', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  // Once locked, every request the page still makes is refused with 401, which the browser logs.
  const { page, problems } = await open(t, app.url, { ignore: /the server responded with a status of 401 / });
  const n = needing(app);
  assert.ok(n > 0, `the demo has sessions waiting on the human (${n})`);
  assert.deepEqual(await tabSays(page, tabFor(n)), tabFor(n), 'before: the count and the badge');
  // The token changes under the page (rotated from elsewhere): its next request is refused and it locks, its last board unread.
  const rotated = await fetch(`${app.base}/api/rotate`, { method: 'POST', headers: { 'x-centaur-token': app.token, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(rotated.status, 200);
  await page.waitForSelector('.locked', { timeout: 15_000 });
  assert.ok(needing(app) > 0, 'sessions still wait on the human');
  assert.deepEqual(await tabSays(page, tabFor(0)), { title: 'Centaur Tower', icon: faviconHref(0) }, 'locked: no count and no badge');
  assert.deepEqual(problems, []);
});

test('over every coherence fixture the tab says the core\'s count of sessions waiting on the human, and of each session nothing (D46)', async (t) => {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const now = Date.now();
  const sessions = FIXTURES.map((f) => sessionOf(f, now));
  writeTree(root, sessions);
  const state = new State(home, () => now);
  FIXTURES.forEach((f, i) => writeStateOf(f, sessions[i], state, now));
  const app = await runTower({ root: [root], home, port: 0, quiet: true });
  t.after(() => app.stop());
  FIXTURES.forEach((f, i) => { if (f.approval) app.desk.requestApproval({ sessionId: sessions[i].id, ...f.approval }); });
  await app.index.scan();
  const { page, problems } = await open(t, app.url);
  const n = needing(app);
  assert.ok(n >= 2, `several fixtures wait on the human (${n})`);
  const tab = await tabSays(page, tabFor(n));
  assert.deepEqual(tab, tabFor(n));
  // The tab names no session: every fact of every session is left out, for the reason OMISSIONS gives, and nothing else.
  const used = new Set();
  const defects = [];
  const rows = app.index.overview().sessions;
  for (const [i, fixture] of FIXTURES.entries()) {
    const row = rows.find((r) => r.id === sessions[i].id);
    // basis: false — the tab marks no basis at all, not an observed one by leaving "(추정)" out.
    const { defects: d, omitted } = compare(truthOf(row), { tab: factsOf(tab.title, { basis: false }) }, { fixture, row });
    defects.push(...d.map((x) => `${fixture.name}: ${x}`));
    for (const o of omitted) used.add(o.omission);
  }
  assert.deepEqual(defects, []);
  const stale = OMISSIONS.filter((o) => o.surface === 'tab' && !used.has(o));
  assert.deepEqual(stale.map((o) => o.fact), [], 'an omission no fixture makes is not one any more');
  assert.deepEqual(problems, []);
});

test('a snapshot keeps the icon it was written with: a record calls nobody, whatever its title counted', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const file = path.join(tmpDir('centaur-snap-'), 'snapshot.html');
  fs.writeFileSync(file, renderSnapshot(await buildSnapshot(app.index)));
  const { page, problems } = await open(t, pathToFileURL(file).href);
  await page.waitForTimeout(300);
  const tab = await tabOf(page);
  assert.equal(tab.icon, faviconHref(0), 'the icon index.html links, as the snapshot copied it');
  assert.ok(needing(app) > 0, 'though sessions were waiting when it was written');
  assert.deepEqual(problems, []);
});
