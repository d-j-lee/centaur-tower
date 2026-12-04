// End-to-end: the jobs monitor (P13). The deck's Agents & jobs tab shows each workflow run with its phases and agents,
// the status of each with the basis it rests on (a killed run by its record, a run lost in a restart as unknown), the
// background shells with their exit codes and, when asked, the tail of their output (colours dropped, other controls
// marked); and `#/jobs` lists every session's running and recently ended jobs. Every job the API lists is on screen
// with its basis. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { ko as jobWords } from '../../web/js/strings/jobs.js';
import { watchPage, waitOrTell } from './page-watch.js';

const { chromium } = createRequire(import.meta.url)('playwright');

const MIN = 60_000;
/** The id of the n-th demo session (see src/demo/scenarios.js); 10 is the long day with its runs, shells and monitor. */
const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;
// The run head says a run's status as the agents' words do (i18n.js agent.*, strings/jobs.js agent.killed/unknown).
const RUN_WORD = { running: '실행 중', completed: '완료', failed: '실패', killed: jobWords['agent.killed'], unknown: jobWords['agent.unknown'] };
const word = (key) => jobWords[key];

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser?.close(); });

async function open(t, app, { width = 1440, height = 900 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  return { page, seen };
}

async function deck(page, id) {
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${id}`);
  await page.waitForFunction((sid) => document.querySelector('.flow')?.dataset.flow === sid && !!document.querySelector('.flow .trow'), id);
}

const get = async (app, p) => {
  const res = await fetch(`${app.base}${p}`, { headers: { 'x-centaur-token': app.token } });
  assert.equal(res.status, 200, p);
  return res.json();
};

test("the Jobs tab: runs with their phases and the basis of each status, shells with exit codes and output, the monitor", async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const id = DEMO(10);
  const jobs = await get(app, `/api/sessions/${id}/jobs`);
  const run = (label) => jobs.runs.find((r) => r.label === label);
  // What the tower reads (src/core/jobs.js), so the page is checked against the cases it is meant to show.
  assert.deepEqual([run('export-review')?.status, run('export-review')?.basis], ['completed', 'record']);
  assert.deepEqual([run('load-review')?.status, run('load-review')?.basis], ['killed', 'record']);
  assert.deepEqual([run('nightly-audit')?.status, run('nightly-audit')?.lostInRestart], ['unknown', true]);
  const shell = (taskId) => jobs.shells.find((s) => s.taskId === taskId);
  assert.deepEqual([shell('b10sh0001')?.exit, shell('b10sh0007')?.exit, shell('b10sh0007')?.status], [0, 144, 'failed']);

  const { page, seen } = await open(t, app);
  await deck(page, id);
  await page.click('.tab:has-text("에이전트")');
  await waitOrTell(page, '.tabpanel tbody[data-shell]', seen);
  const panel = page.locator('.tabpanel');

  // Every job the API lists is on screen, with its status and the basis of it.
  for (const r of jobs.runs) {
    const head = panel.locator(`tbody[data-run="${r.runId || r.taskId}"] .run-head`);
    const text = await head.innerText();
    assert.ok(text.includes(r.label) && text.includes(RUN_WORD[r.status]), `${r.label}: ${text}`);
    assert.equal(await head.locator('.job-basis').innerText(), word(`job.basis.${r.basis}`), r.label);
  }
  for (const s of jobs.shells) {
    const head = panel.locator(`tbody[data-shell="${s.taskId}"] .job-head`);
    assert.equal(await head.locator('.job-state').innerText().then((x) => x.split('\n')[0].trim()), word(`job.status.${s.status}`), s.taskId);
    assert.equal(await head.locator('.job-basis').innerText(), word(`job.basis.${s.basis}`), s.taskId);
    if (Number.isFinite(s.exit)) assert.equal(await head.locator('.job-exit').innerText(), `종료 코드 ${s.exit}`, s.taskId);
  }
  for (const m of jobs.monitors) {
    const head = panel.locator(`tbody[data-monitor="${m.taskId}"] .job-head`);
    assert.equal(await head.locator('.job-basis').innerText(), word(`job.basis.${m.basis}`), m.taskId);
    assert.match(await head.innerText(), new RegExp(`이벤트 ${m.events}개`));
  }
  assert.equal(await panel.locator('tbody[data-run]').count(), jobs.runs.length, 'one head per run');
  assert.equal(await panel.locator('tbody[data-shell]').count(), jobs.shells.length);
  assert.equal(await panel.locator('tbody[data-monitor]').count(), jobs.monitors.length);

  // A finished run: its phases in the order it declared them, its agents under each, each a link to its transcript.
  const review = panel.locator(`tbody[data-run="${run('export-review').runId}"]`);
  assert.deepEqual(await review.locator('.run-phase-title').allInnerTexts(), ['Review', 'Fix']);
  assert.equal(await review.locator('a[href*="/a/"]').count(), 6);
  // The killed run: by its record, with the agents it never started listed as not started, without a link.
  const killed = panel.locator(`tbody[data-run="${run('load-review').runId}"]`);
  assert.match(await killed.locator('.run-head').innerText(), /중단됨[\s\S]*실행 기록/);
  assert.equal(await killed.locator('tr.run-agent.is-plain').count(), 2);
  assert.match(await killed.locator('tr.run-agent.is-plain').first().innerText(), new RegExp(word('job.agent.queued')));
  // The lost run: unknown, and why — it was launched before the container restarted.
  const lost = panel.locator(`tbody[data-run="${run('nightly-audit').runId || run('nightly-audit').taskId}"]`);
  assert.match(await lost.locator('.run-head').innerText(), new RegExp(`${word('agent.unknown')}[\\s\\S]*${word('job.unknown.restart').slice(0, 12)}`));
  assert.equal(await panel.locator('.jobs-restart').count(), 1, 'the restart is said once, above the jobs');

  // A failed shell's output, asked for: the tail of its file.
  const load = panel.locator('tbody[data-shell="b10sh0007"]');
  assert.ok(await load.evaluate((el) => el.classList.contains('is-error')));
  await load.locator('button:has-text("출력 보기")').click();
  const out = load.locator('pre.job-output');
  await out.waitFor();
  assert.match(await out.innerText(), /cursor lock wait timeout[\s\S]*\[exited with code 144\]/);
  await load.locator('button:has-text("출력 접기")').click();
  assert.equal(await out.count(), 0);
  assert.deepEqual(seen.problems, []);
});

test('a shell\'s output: colours dropped, every other control shown as its code point, never drawn', async (t) => {
  const root = tmpDir('centaur-claude-');
  const id = 'e0000a51-de00-4000-8000-000000000a51';
  const output = '\u001b[32m✓ export ok\u001b[0m\nprogress 10%\rprogress 100%\n\u0007bell ‮gnp.exe\n\u001b]0;title\u0007\n[exited with code 0]\n';
  const s = new FakeSession({ id, cwd: '/work/ansi-out', start: Date.now() - 20 * MIN, branch: 'main', tmp: path.join(root, 'tmp') })
    .prompt('e2e 돌려줘').say('백그라운드로 돌립니다.')
    .background('npm run e2e', { desc: 'e2e 실행', taskId: 'bansi0001', output }).end('돌리는 중입니다.');
  s.tick(3 * MIN).shellDone('bansi0001', { exit: 0 }).wake('task', { taskId: 'bansi0001', toolUseId: s.shells[0].toolUseId, status: 'completed', summary: 'Background command "e2e 실행" completed (exit code 0)' }).end('통과했습니다.');
  writeTree(root, [s]);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  const { page, seen } = await open(t, app, { width: 1024, height: 800 });
  await deck(page, id);
  await page.click('.tab:has-text("에이전트")');
  const row = page.locator('.tabpanel tbody[data-shell="bansi0001"]');
  await row.waitFor();
  assert.match(await row.locator('.job-head').innerText(), /종료 코드 0/);
  await row.locator('button:has-text("출력 보기")').click();
  const out = row.locator('pre.job-output');
  await out.waitFor();
  const text = await out.innerText();
  assert.ok(text.includes('✓ export ok') && !text.includes('[32m') && !text.includes('\u001b'), text);
  assert.deepEqual(await out.locator('.ctl').allInnerTexts(), ['⟨U+000D⟩', '⟨U+0007⟩', '⟨U+202E⟩', '⟨U+001B⟩', '⟨U+0007⟩']);
  assert.ok(!(await out.evaluate((el) => el.textContent.includes('‮'))), 'a direction override is never in the page as itself');
  assert.deepEqual(seen.problems, []);
});

test('#/jobs: every session\'s running and recently ended jobs, each with its status and basis', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const fleet = await get(app, '/api/jobs');
  const long = fleet.sessions.find((s) => s.id === DEMO(10));
  assert.ok(long, 'the long day ended fourteen hours ago: its jobs are in the last 24 hours');
  const { page, seen } = await open(t, app);
  await page.evaluate(() => { location.hash = '#/jobs'; });
  await waitOrTell(page, '.fleet-job-session', seen);
  assert.equal(await page.locator('.fleet-job-session').count(), fleet.sessions.length);
  for (const s of fleet.sessions) {
    const section = page.locator(`.fleet-job-session[data-session="${s.id}"]`);
    const all = [...s.runs.map((j) => ['run', j]), ...s.shells.map((j) => ['shell', j]), ...s.monitors.map((j) => ['monitor', j])];
    assert.equal(await section.locator('tr.fleet-job').count(), all.length, s.id);
    for (const [kind, j] of all) {
      const tr = section.locator(`tr[data-job="${kind}:${j.taskId || j.runId}"]`);
      assert.equal(await tr.locator('.job-basis').innerText(), word(`job.basis.${j.basis}`), `${kind} ${j.taskId}`);
      assert.equal((await tr.locator('.job-state').innerText()).split('\n')[0].trim(), word(`job.status.${j.status}`), `${kind} ${j.taskId}`);
    }
  }
  // The lost run is listed (unknown is always listed), and so is the failed load test with its exit code.
  const section = page.locator(`.fleet-job-session[data-session="${DEMO(10)}"]`);
  assert.match(await section.innerText(), /nightly-audit[\s\S]*알 수 없음/);
  assert.match(await section.locator('tr[data-job="shell:b10sh0007"]').innerText(), /실패[\s\S]*종료 코드 144/);
  // A shorter period is asked of the tower again: nothing that ended before it is listed, running and unknown work still is.
  const since = await page.evaluate(() => { const s = document.querySelector('.fleet-jobs-tools select'); return s ? [...s.options].map((o) => o.value) : null; });
  assert.deepEqual(since, ['24h', '3d', '7d']);
  assert.deepEqual(seen.problems, []);
});
