// An actual tower in a touch browser. No Claude, Codex or personal state.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers.js';
import { runSnapshot } from '../../src/snapshot/snapshot.js';
import { runTower } from '../../src/cli/tower.js';
import { launchBrowser, passEdited } from './browser.js';
import { watchPage, waitOrTell } from './page-watch.js';

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

async function open(t, { locale = 'ko-KR', width = 1707, height = 480, prepare } = {}) {
  const app = await runTower({ demo: true, touch: true, port: 0, quiet: true });
  const context = await browser.newContext({ viewport: { width, height }, locale, hasTouch: true });
  t.after(async () => { await context.close(); await app.stop(); });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const seen = watchPage(page);
  const writes = [];
  page.on('request', r => {
    if (r.method() !== 'GET') writes.push(new URL(r.url()).pathname);
  });
  if (prepare) await prepare(page);
  await page.goto(app.url);
  await waitOrTell(page, '.touch-card', seen);
  return { page, seen, writes, app };
}

test('touch is an observer, not a person at the approval desk; fixed targets survive a filter, pin and a return from a session', async t => {
  const { page, seen, writes, app } = await open(t);
  assert.equal(await page.locator('.touch-card').count(), 8);
  const card = page.locator('.touch-card').filter({ hasText: 'refund-api' });
  await card.tap();
  assert.match(await card.innerText(), /부분 환불/);
  assert.match(await card.innerText(), /원장/);
  await page.locator('[data-pad="pin"]').tap();
  await page.locator('[data-lane="pins"]').tap();
  assert.equal(await page.locator('.touch-card').count(), 1);
  await page.locator('[data-pad="detail"]').tap();
  await page.locator('[role="dialog"]').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[role="dialog"]').count(), 0);
  assert.equal(await page.locator('.approval').count(), 0);
  assert.deepEqual(writes, ['/api/claim']);
  assert.equal(app.desk.watching(), false);
  const arrival = page.waitForResponse('**/api/presence', { timeout: 3000 });
  await page.locator('[data-pad="commands"]').tap();
  assert.equal((await arrival).status(), 200);
  assert.equal(app.desk.watching(), true, 'an ordinary session is watched immediately, before the next periodic beat');
  await page.waitForSelector('.deck .tab[aria-selected="true"]');
  assert.match(await page.locator('.deck .tab[aria-selected="true"]').innerText(), /명령/);
  await page.locator('.touch-back').tap();
  assert.equal(await card.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.touch-card').count(), 1);
  assert.deepEqual(seen.problems, []);
});

test('a prompt key appends to this session only, never posts a directive, even with a Korean keyboard', async t => {
  const { page, seen, writes } = await open(t);
  await page.locator('.touch-card').filter({ hasText: 'ci-flake' }).tap();
  await page.locator('[data-bank="prompt"]').tap();
  await page.locator('[data-pad="verify"]').tap();
  await page.locator('.touch-draft').fill('한글로 근거를 적어 주세요.');
  await page.dispatchEvent('.touch-draft', 'keydown', { key: 'Escape', code: 'Escape', isComposing: true, keyCode: 229 });
  assert.equal(await page.locator('.touch-draft').count(), 1, 'Escape while composing belongs to the IME');
  await page.keyboard.press('1');
  await page.locator('.touch-stage').tap();
  const field = page.locator('.compose-write textarea');
  await field.waitFor();
  assert.equal(await field.inputValue(), '한글로 근거를 적어 주세요.1');
  await page.locator('.touch-back').tap();
  await page.locator('[data-pad="verify"]').tap();
  await page.locator('.touch-stage').tap();
  await field.waitFor();
  assert.match(await field.inputValue(), /^한글로 근거를 적어 주세요\.1\n\n.+/);
  assert.equal(writes.some(w => /directives|approval|answer/.test(w)), false);
  assert.deepEqual(seen.problems, []);
});

test('an offline touch file opens without a server and contains no live-stage control', async t => {
  const out = path.join(tmpDir('centaur-touch-'), 'deck.html');
  await runSnapshot({ out, demo: true, touch: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 360 }, hasTouch: true, locale: 'ko-KR' });
  t.after(() => context.close());
  const page = await context.newPage();
  const requests = [];
  page.on('request', r => { if (r.url().startsWith('http')) requests.push(new URL(r.url()).pathname); });
  const seen = watchPage(page);
  await page.goto(pathToFileURL(out).href);
  await waitOrTell(page, '.touch-card', seen, { timeout: 8000 });
  await page.locator('[data-bank="prompt"]').tap();
  await page.keyboard.press('2');
  await page.locator('.touch-draft').waitFor();
  assert.equal(await page.locator('.touch-stage').count(), 0);
  await page.keyboard.press('Escape');
  await page.locator('.touch-pair').tap();
  assert.equal(await page.locator('.touch-code,.touch-primary').count(), 0);
  await page.keyboard.press('Escape');
  await page.locator('[data-bank="work"]').tap();
  await page.locator('[data-pad="reports"]').tap();
  await waitOrTell(page, '.deck .tab[aria-selected="true"]', seen);
  await page.locator('.touch-back').tap();
  await waitOrTell(page, '.touch-card', seen);
  assert.deepEqual(requests, []);
  assert.deepEqual(seen.problems, []);
});

test('the entire deck stays on the extended display, rotated and scaled, with full lines of Korean and English', async t => {
  for (const locale of ['ko-KR', 'en-US']) {
    const { page, seen } = await open(t, { locale });
    for (const compact of [true, false]) {
      if (!compact) await page.locator('[data-layout]').tap();
      const sizes = compact ?
        [[2560, 720, 10], [2048, 576, 10], [1707, 480, 8], [1280, 360, 6], [1280, 265, 4], [1040, 344, 3], [2048, 576, 10]] :
        [[2560, 720, 8], [2048, 576, 6], [1707, 480, 6], [1280, 360, 4], [1280, 265, 2], [720, 2560, 10], [480, 1707, 5], [390, 844, 2], [320, 640, 1]];
      for (const [width, height, n] of sizes) {
        await page.setViewportSize({ width, height });
        await page.waitForFunction(n => document.querySelectorAll('.touch-card').length === n, n);
        const issues = await page.evaluate(async () => {
          await document.fonts.ready;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const out = [];
          if (document.body.scrollWidth > innerWidth || document.body.scrollHeight > innerHeight) out.push('page');
          for (const e of document.querySelectorAll('.touch button,.touch a')) {
            const { width, height } = e.getBoundingClientRect();
            if (width < 44 || height < 44) out.push([e.className, width, height]);
          }
          for (const e of document.querySelectorAll('.touch-card,.touch-controls,.touch-bar,.touch-keys,.touch-grid')) {
            if (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1) out.push(e.className);
          }
          const home = document.querySelector('.touch-home').getBoundingClientRect();
          const sort = document.querySelector('.touch-tools button').getBoundingClientRect();
          if (sort.left < home.right && sort.top < home.bottom) out.push('overlapping navigation');
          for (const e of document.querySelectorAll('.touch-key b')) {
            if (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1) out.push(e.textContent);
          }
          for (const e of document.querySelectorAll('.touch-goal,.touch-message')) {
            const line = e.clientHeight / parseFloat(getComputedStyle(e).lineHeight);
            if (line < .91 || Math.abs(Math.round(line) - line) > .09) out.push([e.className, line]);
          }
          return out;
        });
        assert.deepEqual(issues, [], `${locale} ${width}×${height}`);
        if (width === 2560 && !compact) assert.ok(await page.locator('.touch-clue:visible').count() > 0);
        if (compact && height >= 360) assert.ok(await page.locator('.touch-brief').isVisible());
      }
    }
    assert.deepEqual(seen.problems, []);
  }
});

test('a checkpoint is private to this tab; uncertain changes, a marker and an AI hint stay distinct from an action', async t => {
  const { page, seen, writes } = await open(t);
  await page.locator('[data-pad="detail"]').tap();
  const detail = page.locator('.touch-details');
  assert.match(await detail.innerText(), /셸 명령만/);
  assert.doesNotMatch(await detail.innerText(), /파일 0|[+]0\s*\/\s*−0/);
  await page.keyboard.press('Escape');
  await page.locator('.touch-mark').tap();
  assert.match(await page.locator('[data-lane="changed"]').innerText(), /0/);
  await page.locator('[data-lane="changed"]').tap();
  assert.equal(await page.locator('.touch-card').count(), 0);
  await page.locator('[data-lane="all"]').tap();
  await page.locator('.touch-card').filter({ hasText: 'ci-flake' }).tap();
  await page.locator('[data-bank="prompt"]').tap();
  assert.equal(await page.locator('[data-pad="repro"]').getAttribute('data-hint'), 'true');
  assert.equal(await page.locator('[role="dialog"]').count(), 0);
  await page.locator('[data-bank="mine"]').tap();
  await page.locator('.touch-bank .touch-tool').tap();
  await page.locator('.touch-assign select').first().selectOption('term');
  await page.locator('.touch-primary').tap();
  assert.equal(await page.locator('[data-pad="term"]').isDisabled(), true, 'Weave only');
  assert.deepEqual(writes, ['/api/claim']);
  await page.reload();
  await page.locator('.touch-mark').waitFor();
  assert.equal(await page.locator('[data-lane="changed"]').count(), 0);
  await page.locator('[data-bank="mine"]').tap();
  await page.locator('[data-pad="term"]').waitFor();
  assert.deepEqual(seen.problems, []);
});

test('a page that lost its one-use code can still see an outstanding invitation and revoke it', async t => {
  const home = tmpDir('centaur-link-');
  const app = await runTower({ touch: true, home, root: [path.join(home, 'empty')], port: 0, quiet: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 360 }, hasTouch: true, locale: 'ko-KR' });
  t.after(async () => { await ctx.close(); await app.stop(); });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const seen = watchPage(page);
  await page.goto(app.url);
  const pair = page.locator('.touch-pair');
  await pair.tap();
  await page.getByRole('button', { name: '일회용 코드 만들기' }).tap();
  await page.locator('.touch-code').waitFor();
  await page.reload();
  await pair.tap();
  await page.getByRole('button', { name: '코드 취소' }).tap();
  assert.equal(await page.locator('.touch-code').count(), 0);
  await page.getByRole('button', { name: '일회용 코드 만들기' }).waitFor();
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes('CT1.')), false);
  assert.deepEqual(seen.problems, []);
});

test('pool shortcuts identify the author and disk state, reject a changed draft and never store its text', async t => {
  const { page, seen } = await open(t);
  let p = { id: 'snippet-1', rev: 1, snippet: true, origin: 'assistant', fromDisk: true, text: '진단 기록을 비교합니다' };
  await page.route('**/api/pool', route => route.fulfill({ json: { pool: [p] } }));
  await page.locator('[data-bank=mine]').tap();
  await page.locator('.touch-bank .touch-tool').tap();
  await page.waitForSelector('.touch-assign optgroup', { state: 'attached' });
  await page.locator('.touch-assign select').first().selectOption('@0');
  await page.locator('.touch-primary').tap();
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes('진단 기록')), false);
  await page.locator('[data-pad=pool]').tap();
  const panel = page.locator('.touch-sheet');
  assert.match(await panel.innerText(), /보좌 세션에서/);
  assert.match(await panel.innerText(), /디스크에서 읽음/);
  p = { ...p, text: '별개의 문구' };
  await page.locator('.touch-stage').tap();
  await page.locator('.touch-sheet [role=alert]').filter({ hasText: '다시 지정' }).waitFor();
  assert.equal(await page.locator('.compose-write').count(), 0);
  assert.deepEqual(seen.problems, []);
});

test('a project that changed between press and release takes no action, by Space or pointer', async t => {
  const initial = { ref: 'p1', rev: 'r1', label: '검토 중인 프로젝트', provider: 'codex', phase: 'busy',
    signal: 'criteria', activity: 'criteria', lane: 'decide', until: null, changes: 2, more: 2,
    secondary: ['validation', 'testStale'], tasks: 4, workers: 3, reserved: 1 };
  const newer = { ...initial, rev: 'r2', phase: 'approval', activity: 'term', signal: 'approval', lane: 'decide', until: Date.now() + 60_000 };
  let project = initial;
  const requests = [];
  const { page, seen } = await open(t, { width: 2560, height: 720, prepare: async page => {
    await page.route('**/api/health', route => passEdited(route, (_, h) => ({ ...h, demo: false, weave: { available: true } })));
    await page.route('**/api/weave', route => route.fulfill({ json: {
      connected: true, at: Date.now(), projects: [project], pending: null, last: null,
    } }));
    await page.route('**/api/weave/open', route => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({ json: { id: 'one' } });
    });
  } });
  await page.locator('.touch-pair[data-live="true"]').waitFor();
  await page.locator('[aria-label="기한·중요도순으로 다시 정렬"]').tap();
  const card = page.locator('.touch-card').filter({ hasText: initial.label });
  assert.equal((await card.locator('.touch-goal').innerText()).trim(), initial.label);
  assert.match(await card.locator('.touch-label').innerText(), /Weave · Codex/);
  await card.tap();
  assert.match(await card.innerText(), /할 일 4/);
  assert.match(await page.locator('.touch-brief').innerText(), /테스트 실패/);
  const key = page.locator('[data-pad=attention]');
  const { x, y, width, height } = await key.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  project = newer;
  await card.filter({ hasText: '권한 확인' }).waitFor();
  await page.mouse.up();
  await key.focus();
  await page.keyboard.down('Space');
  project = initial;
  await card.filter({ hasText: '완료 기준' }).waitFor();
  await page.keyboard.up('Space');
  await page.locator('.touch-toast').waitFor();
  assert.deepEqual(requests, [], 'neither release sends an action for the changed revision');
  await key.tap();
  await page.locator('.touch-toast').filter({ hasText: /응답 대기|이동 여부/ }).waitFor();
  assert.deepEqual(requests, [{ ref: initial.ref, rev: initial.rev, view: 'attention' }]);
  assert.deepEqual(seen.problems, []);
});

test('a shortcut on a shallow display brings the chosen tab or composer into sight without typing', async t => {
  const { page } = await open(t, { width: 1280, height: 265 });
  const visible = async selector => page.waitForFunction(sel => {
    const box = document.querySelector(sel)?.getBoundingClientRect();
    return box && box.top >= 0 && box.bottom <= innerHeight;
  }, selector, { timeout: 4000 });
  await page.locator('[data-pad="commands"]').tap();
  await visible('.deck .tabs');
  await visible('.touch-back');
  await page.locator('.touch-back').tap();
  await page.locator('[data-bank="prompt"]').tap();
  await page.locator('[data-pad="verify"]').tap();
  await page.locator('.touch-stage').tap();
  await visible('.compose-write textarea');
  await visible('.touch-back');
  assert.equal(await page.locator('.compose-write textarea:focus').count(), 0);
});

test('offline status remains visible above the controls, even when there is also a tower alert', async t => {
  const { app, page } = await open(t, { width: 1280, height: 360, prepare: async page => {
    await page.route('**/api/health', route => passEdited(route, (_, data) => ({ ...data, policyChanged: true })));
  } });
  await page.locator('.touch-home b[aria-label]').waitFor();
  await app.stop();
  await page.waitForFunction(() => document.querySelector('[data-pad=commands]')?.disabled);
  assert.match(await page.locator('.touch-home').innerText(), /\d{2}:\d{2}/);
  assert.equal(await page.locator('.touch-toast').count(), 0);
  assert.ok(await page.locator('[data-pad=detail]').isEnabled());
});

test('the selected brief and key counts follow the same target when switching density', async t => {
  const { page, writes, seen } = await open(t, { width: 2560, height: 720 });
  const brief = page.locator('.touch-brief');
  assert.match(await brief.innerText(), /force-with-lease/);
  const card = page.locator('.touch-card').filter({ hasText: 'live-charts' });
  assert.match(await card.innerText(), /할 일 2\/5/);
  await card.tap();
  assert.match(await page.locator('[data-pad=tasks]').innerText(), /2\/5/);
  assert.match(await brief.innerText(), /키보드/);
  await page.locator('[data-layout]').tap();
  assert.equal(await card.getAttribute('aria-pressed'), 'true');
  await page.locator('[data-layout]').tap();
  assert.equal(await card.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(writes, ['/api/claim']);
  assert.deepEqual(seen.problems, []);
});

test('a narrow selection borrows the unused rows for evidence without fetching a session', async t => {
  const { page, writes, seen } = await open(t, { width: 2048, height: 576 });
  const requests = [];
  page.on('request', r => requests.push(new URL(r.url()).pathname));
  const first = page.locator('.touch-card').first();
  const initial = await first.boundingBox();
  await page.locator('[data-lane=decide]').tap();
  assert.equal(await page.locator('.touch-card').count(), 2);
  const expanded = await first.boundingBox();
  assert.ok(expanded.height > 3 * initial.height);
  assert.match(await first.locator('.touch-evidence').innerText(), /원격 이력/);
  await page.locator('[data-pad=pin]').tap();
  await page.locator('[data-lane=pins]').tap();
  assert.equal(await page.locator('.touch-card').count(), 1);
  assert.ok((await first.boundingBox()).width > 1.8 * initial.width);
  assert.ok(!(await first.innerText()).includes('undefined'));
  assert.ok(!requests.some(p => p.startsWith('/api/session')));
  assert.deepEqual(writes, ['/api/claim']);
  assert.deepEqual(seen.problems, []);
});

test('the first sort includes already paired work; a later refresh never steals the armed slot', async t => {
  const p = { ref: 'weave1', rev: 'one', label: '빠른 권한 기한', provider: 'codex', phase: 'approval',
    signal: 'approval', activity: 'term', lane: 'decide', until: Date.now() + 90_000, changes: 0, more: 0,
    workers: 0, tasks: 0, reserved: 0, secondary: [] };
  const { page } = await open(t, { prepare: async page => {
    await page.route('**/api/health', r => passEdited(r, (_, h) => ({ ...h, demo: false, weave: { available: true } })));
    await page.route('**/api/weave', async r => {
      await new Promise(resolve => setTimeout(resolve, 90));
      await r.fulfill({ json: { connected: true, at: Date.now(), projects: [p], pending: null, last: null } });
    });
  } });
  await page.locator('.touch-pair[data-live="true"]').waitFor();
  const first = page.locator('.touch-card').first();
  assert.match(await first.innerText(), /빠른 권한 기한/);
  assert.equal(await first.getAttribute('aria-pressed'), 'true');
  await page.locator('[data-lane="decide"]').tap();
  assert.match(await first.innerText(), /빠른 권한 기한/);
  await page.locator('.touch-home').tap();
  await page.locator('.view-btn').tap();
  await page.locator('.touch-entry').tap();
  await page.locator('.touch-pair[data-live="true"]').waitFor();
  assert.equal(await first.getAttribute('aria-pressed'), 'true');
  await page.locator('.touch-card').filter({ hasText: 'refund-api' }).tap();
  p.changes = 8;
  await first.getByText('새 기록 8').waitFor();
  assert.match(await page.locator('.touch-target').innerText(), /refund-api/);
});

test('the locked page recovers an edited instruction but never a template or dismissed text', async t => {
  for (const how of ['edited', 'untouched', 'dismissed']) {
    const { app, page } = await open(t);
    await page.locator('[data-bank="prompt"]').tap();
    await page.locator('[data-pad="verify"]').tap();
    const text = '직접 작성한 검증 지시';
    if (how !== 'untouched') await page.locator('.touch-draft').fill(text);
    if (how === 'dismissed') await page.keyboard.press('Escape');
    const reply = await fetch(app.base + '/api/rotate', {
      method: 'POST', headers: { 'x-centaur-token': app.token, 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(reply.status, 200);
    await page.locator('.locked').waitFor();
    const fields = await page.locator('.locked textarea').evaluateAll(list => list.map(e => e.value));
    assert.deepEqual(fields, how === 'edited' ? [text] : []);
    assert.ok(!await page.evaluate(text => JSON.stringify(localStorage).includes(text), text));
  }
});

test('a stop the session did not receive is visible at a glance, in the brief and on inspection', async t => {
  const { page } = await open(t, { prepare: async page => {
    await page.route('**/api/overview**', route => passEdited(route, (_, data) => ({ ...data,
      sessions: data.sessions.map(s => s.label === 'live-charts' ? { ...s, stop: 'armed', stopNote: 'unreached' } : s),
    })));
  } });
  await page.locator('[data-lane=check]').tap();
  const card = page.locator('.touch-card').filter({ hasText: 'live-charts' });
  await card.waitFor({ timeout: 2400 });
  if (await card.getAttribute('aria-pressed') !== 'true') await card.tap();
  for (const node of [card, page.locator('.touch-brief')]) assert.match(await node.innerText(), /터미널에서 Esc/);
  await card.tap();
  assert.match(await page.locator('.touch-details').innerText(), /멈춤이 세션에 닿지 않습니다/);
});

test('a portrait shortcut exposes the actual selected tab, not just the left edge of the tab strip', async t => {
  const { page, seen } = await open(t, { width: 360, height: 1280 });
  await page.locator('[data-pad="tasks"]').tap();
  const active = page.locator('.deck .tabs [aria-selected="true"]');
  await active.waitFor();
  assert.match(await active.innerText(), /할 일/);
  await page.waitForFunction(() => {
    const tabs = document.querySelector('.deck .tabs');
    const strip = tabs.getBoundingClientRect();
    const selected = tabs.querySelector('[aria-selected="true"]').getBoundingClientRect();
    return selected.left >= strip.left - 1 && selected.right <= strip.right + 1 && selected.bottom <= innerHeight;
  }, null, { timeout: 2500 });
  assert.deepEqual(seen.problems, []);
});

test('the touch summary agrees with the turn and the running agent and job count', async t => {
  const { page } = await open(t, { prepare: async page => {
    await page.route('**/api/overview**', route => passEdited(route, (_, data) => ({ ...data,
      sessions: [{ ...data.sessions.find(s => s.label === 'live-charts'),
        status: { state: 'your_turn', reason: 'turn_done', noReport: true }, unread: true,
        attention: [{ code: 'review', level: 1, text: '' }], evidence: 'passed',
        agents: { running: 1, failed: 0, total: 1 }, jobs: { running: 2, failed: 1, unknown: 0 } }],
      approvals: [],
    })));
  } });
  await page.locator('.touch-card').tap();
  const details = await page.locator('.touch-details').innerText();
  assert.match(details, /보고 없이 끝났습니다/);
  assert.doesNotMatch(details, /보고 도착/);
  assert.match(details, /작업.*실패 1/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-pad="jobs"] .touch-badge').innerText(), '3');
});

test('a live command keeps its own label when a previous check or an agent failed', async t => {
  const { page } = await open(t, { prepare: async page => {
    await page.route('**/api/overview**', route => passEdited(route, (_, data) => ({ ...data,
      sessions: [{ ...data.sessions.find(s => s.label === 'ci-flake'),
        activity: { tool: { name: 'Bash', cls: 'run', label: 'git status --short' } },
        attention: [], directivesPending: 0, evidence: 'failing', agents: { running: 0, failed: 1, total: 1 } }],
      approvals: [],
    })));
  } });
  for (const region of ['.touch-signal', '.touch-current']) {
    assert.match(await page.locator(region).innerText(), /실행\s*git status --short/);
  }
  for (const region of ['.touch-facts', '.touch-stats']) {
    const counts = await page.locator(region).innerText();
    assert.match(counts, /실패 중/);
    assert.match(counts, /에이전트 실패 1/);
  }
  await page.locator('.touch-card').tap();
  assert.match(await page.locator('.touch-details').innerText(), /실행\s*git status --short/);
});

test('holding a number through navigation cannot turn it into a second shortcut in a different layout', async t => {
  const { page, seen } = await open(t);
  const selected = page.locator('.deck .tabs [aria-selected="true"]');
  for (const [key, label] of [['2', '흐름'], ['3', '보고'], ['5', '작업 공간'], ['6', '에이전트·작업']]) {
    await page.locator('.touch-card').first().waitFor();
    await page.keyboard.down(key);
    await selected.waitFor();
    assert.ok((await selected.innerText()).includes(label));
    await page.keyboard.down(key);
    await page.keyboard.up(key);
    assert.ok((await selected.innerText()).includes(label), 'held ' + key);
    await page.keyboard.press('2');
    assert.match(await selected.innerText(), /보고/);
    await page.locator('.touch-back').tap();
  }
  assert.deepEqual(seen.problems, []);
});

test('Windows contrast themes keep the selected target and controls visible without colour or shadows', async t => {
  const { page, seen } = await open(t, { width: 1280, height: 360 });
  await page.locator('.touch-card').filter({ hasText: 'ci-flake' }).tap();
  await page.locator('[data-pad="pin"]').tap();
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ forcedColors: 'active', colorScheme });
    for (const bank of ['work', 'prompt']) {
      await page.locator(`[data-bank="${bank}"]`).tap();
      const result = await page.locator('.touch button[aria-pressed]').evaluateAll(buttons => buttons.map(el => {
        const frame = getComputedStyle(el, '::after');
        const visible = frame.content !== 'none' && parseFloat(frame.borderTopWidth) >= 2 &&
          frame.borderTopStyle === 'solid' && frame.borderTopColor !== getComputedStyle(el).backgroundColor &&
          frame.pointerEvents === 'none';
        return { selected: el.getAttribute('aria-pressed') === 'true', visible };
      }));
      assert.equal(result.filter(r => r.selected).length, bank === 'work' ? 4 : 3);
      assert.deepEqual(result.filter(r => r.visible !== r.selected), [], colorScheme + ' ' + bank);
      assert.match(await page.locator('.touch-card[aria-pressed="true"]').innerText(), /ci-flake/);
    }
  }
  assert.deepEqual(seen.problems, []);
});

for (const locale of ['ko-KR', 'en-US']) test('a crowded line preserves whole facts, goals and evidence in ' + locale, async t => {
  const { page } = await open(t, { locale, width: 1280, height: 360, prepare: async page => {
    await page.route('**/api/overview**', r => passEdited(r, (_, data) => {
      const live = data.sessions.find(s => s.label === 'live-charts');
      const full = { ...live, label: 'busy-example', evidence: 'stale', agents: { running: 24, failed: 15 },
        lastTs: Date.now() - 18 * 3600000, directivesPending: 3,
        counts: { ...live.counts, filesAtLeast: true, files: 201, added: 3080, removed: 424 },
        northStar: '결제 요청 정책과 환불 예외를 대조하고 거래 이력과 원장을 검사한다. 중복 청구와 한도 변경도 확인한다.',
        activity: { ...live.activity, task: '환불 전 한도와 실거래 금액을 대조하고 검증을 다시 실행해야 하는지 조사 중입니다.' },
        taskProgress: { done: 40, total: 110, active: '환불 시나리오별 회귀 검사' }, context: { pct: 100, exact: false } };
      return { ...data, sessions: [full, ...data.sessions.filter(s => s.id !== live.id)], approvals: [] };
    }));
  } });
  const card = page.locator('.touch-card').filter({ hasText: 'busy-example' });
  const facts = card.locator('.touch-facts');
  const reading = async () => facts.evaluate(el => {
    const context = el.querySelector('.touch-context');
    // A label hidden behind its parent's ellipsis can retain its whole layout box.
    const visible = node => {
      const b = node.getBoundingClientRect();
      const at = x => node.contains(document.elementFromPoint(x, b.top + b.height / 2));
      return node.scrollWidth <= node.clientWidth + 1 && b.width > 4 && at(b.left + 2) && at(b.right - 2);
    };
    const critical = [...el.querySelectorAll('.touch-values > :is([data-evidence], [title]):not(.touch-files)')];
    const topic = el.closest('.touch-card').querySelector('.touch-topic');
    const goal = topic.querySelector('.touch-goal');
    const lines = goal.getBoundingClientRect().height / parseFloat(getComputedStyle(goal).lineHeight);
    const wholeGoal = lines > .99 && Math.abs(lines - Math.round(lines)) < .02;
    const rows = [...topic.querySelectorAll('.touch-goal, .touch-evidence > span')];
    const fits = rows.every(row => !row.offsetHeight || row.getBoundingClientRect().bottom <= topic.getBoundingClientRect().bottom + 1);
    return { whole: critical.length === 3 && critical.every(visible), context: visible(context), wholeGoal, fits };
  });
  await card.waitFor();
  const ko = locale === 'ko-KR';
  assert.match(await facts.innerText(), ko ? /수정 후 미검증/ : /Unchecked edits/);
  assert.match(await facts.innerText(), ko ? /에이전트 실패 15/ : /Failed agents 15/);
  assert.match(await facts.innerText(), ko ? /대기 지시 3/ : /3 queued/);
  assert.match(await facts.innerText(), /≈100%/);
  // At 1920×1032 ten sessions have a spare row to share. At 480×1707 a long goal competes with the evidence below it.
  for (const [width, height] of [
    [1280, 360], [1536, 432], [1707, 480], [2560, 720], [1920, 1032],
    [480, 1707], [360, 1280], [576, 2048], [720, 2560],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(portrait => document.querySelector('.touch').dataset.stack === String(portrait), height > width);
    assert.deepEqual(await reading(), { whole: true, context: true, wholeGoal: true, fits: true }, width + '×' + height);
  }
  if (await card.getAttribute('aria-pressed') !== 'true') await card.tap();
  await card.tap();
  const details = page.locator('.touch-details .touch-facts');
  assert.match(await details.innerText(), /40\/110/);
  assert.match(await details.innerText(), ko ? /201개 이상/ : /at least 201/);
  assert.match(await details.innerText(), /\+3080 −424/);
  assert.equal(await details.evaluate(el => [...el.querySelectorAll('span')].every(s => s.scrollWidth <= s.clientWidth + 1)), true);
});

test('spare space previews the actual AI key after other requests, without sending or opening one', async t => {
  const { page, writes, seen } = await open(t, { prepare: async page => {
    await page.route('**/api/overview**', r => passEdited(r, (_, data) => {
      const gate = { ...data.approvals[0], head: 'mv אבג דהו' };
      const again = { ...gate, id: 'second-request', deadline: gate.deadline + 60000 };
      const later = { ...gate, id: 'third-request', head: 'review another target', deadline: gate.deadline + 120000 };
      return { ...data, approvals: [later, again, gate, ...data.approvals.slice(1)] };
    }));
  } });
  const card = page.locator('.touch-card').filter({ hasText: 'release-cleanup' });
  assert.equal(await page.locator('.touch-cue:visible').count(), 0);
  await page.locator('[data-lane=decide]').tap();
  assert.match(await card.locator('.touch-evidence').innerText(), /review another target/);
  const extra = card.locator('.touch-evidence > span:has([data-due])');
  assert.equal(await extra.count(), 2);
  assert.equal(await extra.first().locator('bdo[dir=ltr]').innerText(), 'mv אבג דהו');
  const cue = card.locator('.touch-cue');
  assert.match(await cue.innerText(), /AI 지시 → 5 위험 점검/);
  const preview = (await cue.innerText()).split('\n').slice(1).join('\n').trim();
  assert.match(preview, /복구 절차/);
  assert.equal(await page.locator('.touch-draft').count(), 0);
  await page.locator('[data-bank=prompt]').tap();
  await page.keyboard.press('5');
  await page.locator('.touch-draft').waitFor();
  assert.equal(await page.locator('.touch-draft').inputValue(), preview);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1280, height: 360 });
  await page.waitForFunction(() => !document.querySelector('.touch-cue span')?.offsetHeight);
  assert.match(await card.locator('.touch-evidence').innerText(), /review another target/);
  await page.setViewportSize({ width: 720, height: 2560 });
  await page.waitForSelector('.touch[data-stack="true"]');
  const deadlines = await extra.locator('b').evaluateAll(labels => labels.map(el => ({
    label: el.innerText, fits: el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1,
  })));
  assert.equal(deadlines.length, 2);
  assert.notEqual(deadlines[0].label, deadlines[1].label);
  assert.ok(deadlines.every(d => d.fits));
  assert.deepEqual(writes, ['/api/claim']);
  assert.deepEqual(seen.problems, []);
});
