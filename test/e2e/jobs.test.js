// End-to-end: the jobs monitor (D37). The deck's Agents & jobs tab shows each workflow run with its phases and agents,
// the status of each with the basis it rests on (a killed run by its record, a run a restart named as lost, by the restart's notice), the
// background shells with their exit codes and, when asked, the tail of their output (colours dropped, other controls
// marked); and `#/jobs` lists every session's running and recently ended jobs. Every job the API lists is on screen
// with its basis. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { buildSnapshot, renderSnapshot } from '../../src/snapshot/snapshot.js';
import { ko as jobWords } from '../../web/js/strings/jobs.js';
import { ko as panelWords } from '../../web/js/strings/panels.js';
import { jobBasisWord } from '../../web/js/words.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { bodyOf, launchBrowser, passOn } from './browser.js';

const MIN = 60_000;
/** The id of the n-th demo session (see src/demo/scenarios.js); 10 is the long day with its runs, shells and monitor. */
const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;
// The run head says a run's status as the agents' words do (i18n.js agent.*, strings/jobs.js agent.killed/lost/unknown).
const RUN_WORD = { running: '실행 중', completed: '완료', failed: '실패', killed: jobWords['agent.killed'], lost: jobWords['agent.lost'], unknown: jobWords['agent.unknown'] };
const word = (key) => jobWords[key];
/**
 * A status's basis as the page says it, in the one word every surface says it with (words.js jobBasisWord): an inference
 * "(추정)", an observed source by its name (a notice — a task notice or the session's own TaskStop — as the transcript),
 * another source with "(추정)" beside it. (The test runs in Korean: i18n.js starts in it.)
 */
const basisWord = (b) => jobBasisWord(b);

let browser;
test.before(async () => { browser = await launchBrowser(); });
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
  assert.deepEqual([run('nightly-audit')?.status, run('nightly-audit')?.basis], ['lost', 'restart']);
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
    assert.equal(await head.locator('.job-basis').innerText(), basisWord(r.basis), r.label);
  }
  for (const s of jobs.shells) {
    const head = panel.locator(`tbody[data-shell="${s.taskId}"] .job-head`);
    assert.equal(await head.locator('.job-state').innerText().then((x) => x.split('\n')[0].trim()), word(`job.status.${s.status}`), s.taskId);
    assert.equal(await head.locator('.job-basis').innerText(), basisWord(s.basis), s.taskId);
    if (Number.isFinite(s.exit)) assert.equal(await head.locator('.job-exit').innerText(), `종료 코드 ${s.exit}`, s.taskId);
  }
  for (const m of jobs.monitors) {
    const head = panel.locator(`tbody[data-monitor="${m.taskId}"] .job-head`);
    assert.equal(await head.locator('.job-basis').innerText(), basisWord(m.basis), m.taskId);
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
  // The lost run: lost, by the restart's notice, and why — the restart named it, and no result will come.
  const lost = panel.locator(`tbody[data-run="${run('nightly-audit').runId || run('nightly-audit').taskId}"]`);
  const lostHead = await lost.locator('.run-head').innerText();
  assert.match(lostHead, new RegExp(`${word('agent.lost')}[\\s\\S]*${word('job.basis.restart')}[\\s\\S]*${word('job.lost').slice(0, 12)}`));
  assert.ok(!lostHead.includes(word('agent.unknown')), lostHead);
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
  const RANK = { running: 0, failed: 1, unknown: 2, lost: 3, killed: 4, stopped: 4 };
  for (const s of fleet.sessions) {
    const section = page.locator(`.fleet-job-session[data-session="${s.id}"]`);
    const all = [...s.runs.map((j) => ['run', j]), ...s.shells.map((j) => ['shell', j]), ...s.monitors.map((j) => ['monitor', j])];
    // What wants a look comes first, each on its own row, in the order running, failed, unknown, lost, stopped (UI-12);
    // the finished ones are one line until it is opened.
    const open = all.filter(([, j]) => j.status !== 'completed');
    const done = all.length - open.length;
    const shown = await section.locator('tr.fleet-job').evaluateAll((trs) => trs.map((tr) => tr.dataset.job));
    assert.deepEqual(new Set(shown), new Set(open.map(([kind, j]) => `${kind}:${j.taskId || j.runId}`)), `${s.id}: only the jobs that want a look`);
    const ranks = shown.map((key) => RANK[all.find(([kind, j]) => `${kind}:${j.taskId || j.runId}` === key)[1].status] ?? 5);
    assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), `${s.id}: in the order of what they want: ${shown}`);
    assert.equal(await section.locator('tr.fleet-done').count(), done ? 1 : 0, s.id);
    if (done) {
      assert.match(await section.locator('tr.fleet-done').innerText(), new RegExp(`끝남 ${done}: `), s.id);
      await section.locator('tr.fleet-done button').click();
    }
    assert.equal(await section.locator('tr.fleet-job').count(), all.length, s.id);
    for (const [kind, j] of all) {
      const tr = section.locator(`tr[data-job="${kind}:${j.taskId || j.runId}"]`);
      assert.equal(await tr.locator('.job-basis').innerText(), basisWord(j.basis), `${kind} ${j.taskId}`);
      assert.equal((await tr.locator('.job-state').innerText()).split('\n')[0].trim(), word(`job.status.${j.status}`), `${kind} ${j.taskId}`);
    }
  }
  // The lost run is listed (it ended within the day) as lost, with why, and so is the failed load test with its exit code.
  const section = page.locator(`.fleet-job-session[data-session="${DEMO(10)}"]`);
  const lostRow = await section.locator('tr.fleet-job', { hasText: 'nightly-audit' }).innerText();
  assert.match(lostRow, new RegExp(`nightly-audit[\\s\\S]*${word('job.status.lost')}[\\s\\S]*${word('job.lost').slice(0, 12)}`));
  assert.match(await section.locator('tr[data-job="shell:b10sh0007"]').innerText(), /실패[\s\S]*종료 코드 144/);
  // Another period is asked of the tower again: the request it sends says the new start.
  const periods = await page.evaluate(() => { const s = document.querySelector('.fleet-jobs-tools select'); return s ? [...s.options].map((o) => o.value) : null; });
  assert.deepEqual(periods, ['24h', '3d', '7d']);
  const asked = await sinceAsked(page, async () => { await page.selectOption('.fleet-jobs-tools select', '7d'); });
  assert.ok(Math.abs(asked - (Date.now() - 7 * 24 * 3600_000)) < 5 * MIN, `since=${asked} is seven days back`);
  const back = await sinceAsked(page, async () => { await page.selectOption('.fleet-jobs-tools select', '24h'); });
  assert.ok(Math.abs(back - (Date.now() - 24 * 3600_000)) < 5 * MIN, `since=${back} is a day back`);
  assert.deepEqual(seen.problems, []);
});

test('#/jobs: the sessions the cap leaves out are said by kind, open work and ended work only (A2-1)', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const { page, seen } = await open(t, app);
  // The tower's own answer, with what a fleet past the cap would leave out: 31 sessions of open work, none of ended work.
  await page.route((u) => u.pathname === '/api/jobs', async (route) => {
    const res = await passOn(route);
    if (!res) return;
    const body = await bodyOf(res, route);
    if (!body) return;
    await route.fulfill({ response: res, json: { ...body, more: 31, moreOf: { open: 31, ended: 0 } } });
  });
  await page.evaluate(() => { location.hash = '#/jobs'; });
  await waitOrTell(page, '.fleet-job-session', seen);
  await page.waitForFunction(() => !!document.querySelector('.fleet-jobs-more'));
  assert.deepEqual(await page.locator('.fleet-jobs-more').allInnerTexts(), [panelWords['jb.fleet.more.open'].replace('{n}', '31')]);
  assert.deepEqual(seen.problems, []);
});

/** The `since=` of the next /api/jobs request the page sends after `act`, observed on the wire. */
async function sinceAsked(page, act) {
  const req = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/jobs');
  await act();
  const got = new URL((await req).url()).searchParams.get('since');
  assert.match(got ?? '', /^\d+$/, `since=${got}`);
  return Number(got);
}

/** How far the panes that scroll scroll sideways: the deck pane, and the layout that scrolls it below 980. */
const sideways = (page) => page.evaluate(() => Object.fromEntries(['.deck-pane', '.layout'].map((sel) => {
  const el = document.querySelector(sel);
  return [sel, el ? el.scrollWidth - el.clientWidth : null];
})));

for (const width of [1024, 900]) {
  test(`#/jobs at ${width}: no column runs past its table, and the pane does not scroll sideways`, async (t) => {
    const app = await runTower({ demo: true, port: 0, quiet: true });
    t.after(() => app.stop());
    const { page, seen } = await open(t, app, { width, height: 900 });
    await page.evaluate(() => { location.hash = '#/jobs'; });
    await waitOrTell(page, '.fleet-job-session tr.fleet-job', seen);
    const past = await page.evaluate(() => {
      const out = [];
      for (const table of document.querySelectorAll('.fleet-job-session table')) {
        const right = table.getBoundingClientRect().right;
        for (const el of table.querySelectorAll('td, td .job-time')) { const r = el.getBoundingClientRect(); if (r.right > right + 1) out.push(`${Math.round(r.right - right)}px ${el.textContent}`); }
      }
      return out;
    });
    assert.deepEqual(past, []);
    const over = await sideways(page);
    assert.ok(over['.deck-pane'] <= 0 && over['.layout'] <= 0, JSON.stringify(over));
    assert.deepEqual(seen.problems, []);
  });
}

test('a run launched twice with the same id (resumed): two heads with their own keys, each listing only its own agents', async (t) => {
  const root = tmpDir('centaur-claude-');
  const id = 'e0000a52-de00-4000-8000-000000000a52';
  const s = new FakeSession({ id, cwd: '/work/resumed', start: Date.now() - 50 * MIN, branch: 'main' }).prompt('설계 워크플로를 돌려줘').say('돌립니다.');
  s.workflow({ name: 'phase2-design', agents: [{ label: 'first:a', phase: 'Design', build: (a) => a.say('첫 실행 a') }, { label: 'first:b', phase: 'Design', build: (a) => a.say('첫 실행 b') }] });
  const runId = s.workflows[0].runId;
  s.end('돌리는 중입니다.').tick(10 * MIN).prompt('이어서 돌려줘');
  s.workflow({ name: 'phase2-design', resume: runId, record: 'completed', done: true,
    agents: [{ label: 'second:a', phase: 'Design', build: (a) => a.say('둘째 실행 a') }, { label: 'second:b', phase: 'Design', build: (a) => a.say('둘째 실행 b') }, { label: 'second:c', phase: 'Review', build: (a) => a.say('둘째 실행 c') }] });
  s.end('끝났습니다.');
  writeTree(root, [s]);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  const jobs = await get(app, `/api/sessions/${id}/jobs`);
  assert.deepEqual(jobs.runs.map((r) => r.runId), [runId, runId], 'the tower reads two launches of one run');
  const { page, seen } = await open(t, app);
  await deck(page, id);
  await page.click('.tab:has-text("에이전트")');
  await waitOrTell(page, `.tabpanel tbody[data-run="${runId}"]`, seen);
  const heads = await page.locator(`.tabpanel tbody[data-run="${runId}"]`).evaluateAll((els) => els.map((el) => ({
    task: el.dataset.task, links: [...el.querySelectorAll('a[href*="/a/"]')].map((a) => a.textContent.trim()).sort(),
    rows: [...el.querySelectorAll('tr:not(.run-head):not(.run-phase):not(.run-foot)')].map((tr) => tr.textContent.match(/(?:first|second):[a-c]/)?.[0]).sort(),
  })));
  assert.deepEqual(heads.map((h) => h.task), jobs.runs.map((r) => r.taskId), 'one head per launch, by its task id');
  assert.deepEqual(heads.map((h) => h.links), [['first:a', 'first:b'], ['second:a', 'second:b', 'second:c']]);
  assert.deepEqual(heads.map((h) => h.rows), [['first:a', 'first:b'], ['second:a', 'second:b', 'second:c']], 'no agent of the other launch, as a plain row either');
  assert.deepEqual(seen.problems, []);
});

test('a run record split across two launches: each head counts its own agents, and the record\'s totals are shown once, as the whole record\'s', async (t) => {
  const root = tmpDir('centaur-claude-');
  const id = 'e0000a5b-de00-4000-8000-000000000a5b';
  const s = new FakeSession({ id, cwd: '/work/split', start: Date.now() - 50 * MIN, branch: 'main' }).prompt('리뷰 워크플로를 돌려줘').say('돌립니다.');
  s.workflow({ name: 'review', agents: ['a', 'b', 'c'].map((x) => ({ label: `first:${x}`, phase: 'Review', build: (a) => a.say(`첫 실행 ${x}`) })) });
  const runId = s.workflows[0].runId;
  s.end('돌리는 중입니다.').tick(10 * MIN).prompt('이어서 돌려줘');
  s.workflow({ name: 'review', resume: runId, record: 'completed', done: true, agents: [{ label: 'second:synth', phase: 'Synthesize', build: (a) => a.say('종합') }] });
  s.end('끝났습니다.');
  // The record is the run's, not the launch's: Claude Code counts every agent of the run in it (the lead's transcript:
  // 15 agents in the record of a launch that ran one).
  Object.assign(s.workflows[1].record, { agentCount: 4, totalTokens: 594988, totalToolCalls: 70 });
  writeTree(root, [s]);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  const { page, seen } = await open(t, app);
  await deck(page, id);
  await page.click('.tab:has-text("에이전트")');
  await waitOrTell(page, `.tabpanel tbody[data-run="${runId}"]`, seen);
  await page.waitForFunction((r) => document.querySelectorAll(`.tabpanel tbody[data-run="${r}"] a[href*="/a/"]`).length === 4, runId);
  const heads = await page.locator(`.tabpanel tbody[data-run="${runId}"]`).evaluateAll((els) => els.map((el) => ({
    head: el.querySelector('.run-head').textContent.replace(/\s+/g, ' '),
    rows: el.querySelectorAll('tr:not(.run-head):not(.run-phase):not(.run-foot)').length,
  })));
  assert.equal(heads.length, 2, JSON.stringify(heads));
  for (const h of heads) {
    assert.match(h.head, new RegExp(`이 실행의 에이전트 ${h.rows}(?!\\d)`), JSON.stringify(h));
    assert.doesNotMatch(h.head.replace(/실행 기록 전체[^·]*(?:·[^·]*){2}/, ''), /에이전트 4 · 토큰/, 'the record\'s totals are not this launch\'s');
  }
  assert.deepEqual(heads.map((h) => h.rows), [3, 1]);
  const whole = heads.map((h) => h.head.match(/실행 기록 전체: 에이전트 4 · 토큰 594,988 · 도구 70/g)?.length ?? 0);
  assert.equal(whole.reduce((a, b) => a + b, 0), 1, `once: ${JSON.stringify(heads)}`);
  assert.deepEqual(seen.problems, []);
});

test('a run\'s plain rows draw the agent\'s label, what it said and its phase\'s title with their hidden characters marked', async (t) => {
  const root = tmpDir('centaur-claude-');
  const id = 'e0000a5c-de00-4000-8000-000000000a5c';
  const s = new FakeSession({ id, cwd: '/work/plain', start: Date.now() - 30 * MIN, branch: 'main' }).prompt('리뷰를 돌려줘').say('돌립니다.');
  s.workflow({ name: 'review', record: 'completed', done: true,
    agents: [{ label: 'review:\u202Eeno', phase: 'Rev\u2066iew', build: (a) => a.say('검토 \u202Eenod') }] }).end('끝났습니다.');
  writeTree(root, [s]);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  const { page, seen } = await open(t, app);
  // The agents route does not list the run's agent (its transcript not read yet): the run's own row stands for it.
  await page.route('**/api/sessions/*/agents', async (route) => {
    const response = await passOn(route);
    if (!response) return;
    const body = await bodyOf(response, route);
    if (!body) return;
    await route.fulfill({ response, json: { ...body, agents: (body.agents ?? []).filter((a) => !a.workflow) } });
  });
  await deck(page, id);
  await page.click('.tab:has-text("에이전트")');
  const plain = page.locator('.tabpanel tr.run-agent.is-plain');
  await plain.first().waitFor();
  const cells = await plain.first().locator('td').allInnerTexts();
  assert.match(cells[1], /review:⟨U\+202E⟩eno/, JSON.stringify(cells));
  assert.match(cells[4], /검토 ⟨U\+202E⟩enod/, JSON.stringify(cells));
  assert.match(await page.locator('.tabpanel .run-phase-title').first().innerText(), /Rev⟨U\+2066⟩iew/);
  const raw = await page.locator('.tabpanel tbody[data-run]').first().evaluate((el) => /[\u202A-\u202E\u2066-\u2069]/.test(el.textContent));
  assert.equal(raw, false, 'no direction control in the page as itself');
  assert.deepEqual(seen.problems, []);
});

test('the Jobs tab reads a shell\'s output again when it grows, with nothing new in the transcript', async (t) => {
  const root = tmpDir('centaur-claude-');
  const id = 'e0000a54-de00-4000-8000-000000000a54';
  const s = new FakeSession({ id, cwd: '/work/served', start: Date.now() - 30 * MIN, branch: 'main', tmp: path.join(root, 'tmp') }).prompt('개발 서버를 띄워줘')
    .background('npm run dev', { desc: '개발 서버', taskId: 'bdev00001', output: 'listening on 3000\n' }).end('띄웠습니다.');
  writeTree(root, [s]);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  const { page, seen } = await open(t, app);
  await deck(page, id);
  await page.click('.tab:has-text("에이전트")');
  const shell = page.locator('.tabpanel tbody[data-shell="bdev00001"]');
  await shell.waitFor();
  await shell.locator('button[aria-expanded]').click();
  await page.waitForFunction(() => /listening on 3000/.test(document.querySelector('.tabpanel .job-output')?.textContent ?? ''));
  // The server writes on; the transcript says nothing. The page reads the lite detail again (on any news of the session,
  // and on the stream's slow beat), which now says the output is longer.
  fs.appendFileSync(s.shells[0].outputPath, 'GET / 200\n');
  app.tower.broadcast('change', { ids: [id] });
  await page.waitForFunction(() => /GET \/ 200/.test(document.querySelector('.tabpanel .job-output')?.textContent ?? ''));
  assert.deepEqual(seen.problems, []);
});

test('the Jobs tab reads again when a monitor reports an event, and draws the labels of a run\'s plain rows with their hidden characters marked', async (t) => {
  const root = tmpDir('centaur-claude-');
  const id = 'e0000a53-de00-4000-8000-000000000a53';
  const s = new FakeSession({ id, cwd: '/work/watched', start: Date.now() - 30 * MIN, branch: 'main' }).prompt('배포를 지켜봐줘').say('모니터를 겁니다.')
    .monitor('배포 로그', { taskId: 'bmon00001' }).end('지켜보는 중입니다.');
  s.tick(MIN).monitorEvent('bmon00001', 'deploy started', { desc: '배포 로그' });
  s.tick(MIN).prompt('리뷰도 돌려줘').workflow({ name: 'review', record: 'killed', agents: [{ label: 'review:one', phase: 'Review', build: (a) => a.say('검토') }],
    queued: [{ label: 'queued \u202Edeueuq', phase: 'Review' }] }).end('돌립니다.');
  writeTree(root, [s]);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  const { page, seen } = await open(t, app);
  await deck(page, id);
  await page.click('.tab:has-text("에이전트")');
  const monitor = page.locator('.tabpanel tbody[data-monitor="bmon00001"]');
  await monitor.waitFor();
  assert.match(await monitor.innerText(), /이벤트 1개[\s\S]*deploy started/);
  // A plain row (an agent the run never started) draws its label with the override shown as its mark, not obeyed.
  const plain = page.locator('.tabpanel tr.run-agent.is-plain');
  assert.match(await plain.first().innerText(), /⟨U\+202E⟩/);
  assert.ok(!(await plain.first().evaluate((el) => el.textContent.includes('\u202E'))), 'no direction override in the page as itself');

  // The monitor reports again: the counts of the jobs do not move, the tab reads again all the same.
  s.tick(MIN).monitorEvent('bmon00001', 'deploy 50%', { desc: '배포 로그' });
  writeTree(root, [s]);
  await app.index.scan();
  app.tower.broadcast('change', { ids: [id] });
  await page.waitForFunction(() => /이벤트 2개/.test(document.querySelector('.tabpanel tbody[data-monitor="bmon00001"]')?.textContent ?? ''));
  assert.match(await monitor.innerText(), /deploy 50%/);
  assert.deepEqual(seen.problems, []);
});

test('#/jobs: a session\'s title and project drawn with their hidden characters marked, a long unbroken branch wraps at 900, and so in a snapshot\'s counts', async (t) => {
  const branch = `feature/${'x'.repeat(260)}`;
  const s = new FakeSession({ id: 'e0000b54-de00-4000-8000-000000000b54', cwd: '/work/re\u202Eport', start: Date.now() - 30 * MIN, branch })
    .title('정산 \u202Egnp.exe').prompt('돌려줘').background('npm run lint', { desc: 'lint', taskId: 'blint0b54' }).end('돌리는 중');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [s]);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  const { page, seen } = await open(t, app, { width: 900, height: 900 });
  await page.evaluate(() => { location.hash = '#/jobs'; });
  await waitOrTell(page, `.fleet-job-session[data-session="${s.id}"] tr.fleet-job`, seen);
  const over = await sideways(page);
  assert.ok(over['.deck-pane'] <= 0 && over['.layout'] <= 0, JSON.stringify(over));
  const head = await page.locator(`.fleet-job-session[data-session="${s.id}"] h2`).textContent();
  assert.ok(head.includes('⟨U+202E⟩gnp.exe') && head.includes('re⟨U+202E⟩port') && !head.includes('\u202E'), head);
  assert.deepEqual(seen.problems, []);
  // A snapshot has the board's counts by session only: the same title, marked the same way.
  const file = path.join(tmpDir('centaur-snap-'), 'snapshot.html');
  fs.writeFileSync(file, renderSnapshot(await buildSnapshot(app.index)));
  const snap = await open(t, { url: pathToFileURL(file).href }, { width: 900, height: 900 });
  await snap.page.evaluate(() => { location.hash = '#/jobs'; });
  await snap.page.waitForSelector('.fleet-jobs table');
  const row = await snap.page.locator('.fleet-jobs table tbody tr').first().textContent();
  assert.ok(row.includes('⟨U+202E⟩gnp.exe') && row.includes('re⟨U+202E⟩port') && !row.includes('\u202E'), row);
  const overSnap = await sideways(snap.page);
  assert.ok(overSnap['.deck-pane'] <= 0 && overSnap['.layout'] <= 0, JSON.stringify(overSnap));
  assert.deepEqual(snap.seen.problems, []);
});
