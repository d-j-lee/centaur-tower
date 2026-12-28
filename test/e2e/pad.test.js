import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runSnapshot } from '../../src/snapshot/snapshot.js';
import { runTower } from '../../src/cli/tower.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { endWithNoText, fake, tmpDir } from '../helpers.js';
import { launchBrowser } from './browser.js';

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

async function pad(t, locale = 'ko-KR') {
  const app = await runTower({ demo: true, port: 0, quiet: true, pad: true });
  t.after(() => app.stop());
  const page = await browser.newPage({ hasTouch: true, locale, viewport: { width: 1024, height: 640 } });
  t.after(() => page.close());
  page.setDefaultTimeout(6000);
  const errors = [], writes = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('request', (r) => { if (r.method() === 'POST') writes.push(new URL(r.url()).pathname); });
  await page.goto(app.url);
  await page.waitForSelector('.pad-console .pad-row[aria-pressed=true]');
  await page.waitForSelector('.pad-overview');
  return { app, page, errors, writes };
}

test('pad starts watching only on request, a Korean draft stays with its target on another visit', async (t) => {
  const { page, errors, writes } = await pad(t);
  const active = '.pad-row[aria-pressed=true]';
  const id = await page.locator(active).getAttribute('data-id');
  assert.equal(await page.locator('.pad-row').count(), 10);
  assert.equal(writes.includes('/api/presence'), false);
  await page.tap('[data-pad=write]');
  await page.fill('.pad-console .compose textarea', '대기 중인 지시');
  await page.locator('.pad-template').first().tap();
  const draft = await page.inputValue('.pad-console .compose textarea');
  assert.ok(draft.startsWith('대기 중인 지시') && draft.length > 10);
  await page.locator('.compose textarea').dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true });
  await page.tap('.pad-row[aria-pressed=false]');
  await page.waitForSelector('.pad-overview');
  await page.tap('[data-pad=write]');
  assert.equal(await page.inputValue('.pad-console .compose textarea'), '');
  await page.tap(`.pad-row[data-id="${id}"]`);
  await page.waitForSelector('.pad-overview');
  await page.tap('[data-pad=write]');
  assert.equal(await page.inputValue('.pad-console .compose textarea'), draft);
  assert.deepEqual(writes, ['/api/claim']);
  await Promise.all([page.waitForRequest((r) => r.url().endsWith('/api/presence')), page.tap('.pad-watch')]);
  await page.tap('.pad-watch');
  await page.reload();
  await page.waitForSelector('.pad-watch[aria-pressed=false]');
  assert.equal(writes.filter((p) => p === '/api/presence').length, 1);
  assert.deepEqual(errors, []);
});

test('read the rule before entering a decision, pin it on withdrawal, and show a new request as a change', async (t) => {
  const { app, page, errors, writes } = await pad(t);
  const [a] = app.desk.pendingApprovals();
  assert.ok(await page.locator('.pad-request .pad-why').innerText());
  assert.equal(await page.locator('.pad-row .pad-evidence').count(), 10);
  assert.equal(await page.locator('.pad-overview').getByText(/git push --force/).count(), 1);
  await page.tap('.pad-request');
  await page.waitForSelector('.approval .cmd');
  await page.fill('.approval input', '이 요청에서만');
  app.desk.withdrawApproval(a.id, 'test');
  const b = app.desk.requestApproval({ sessionId: a.sessionId, tool: 'Bash', command: 'git push --force origin review',
    segment: 'git push --force origin review', rule: 'force-push', why: '', cwd: '/work/demo' });
  app.tower.broadcast('approval', { id: b.id, sessionId: b.sessionId });
  app.tower.broadcast('change', { ids: [a.sessionId] });
  await page.waitForSelector('.pad-choice .pad-warning');
  assert.equal(await page.locator('.approval').count(), 0);
  assert.equal(app.desk.getApproval(b.id).decision, null);
  await page.tap('.pad-delta');
  assert.ok((await page.locator('.pad-differences').innerText()).includes('1'));
  await page.tap('.pad-diff-row');
  await page.waitForSelector('.pad-overview');
  await page.tap('[data-pad=review]');
  await page.waitForSelector('.approval .cmd');
  assert.equal(await page.inputValue('.approval input'), '');
  await page.fill('.approval input', '두 번째만 거절');
  await page.tap('.approval .btn.is-deny');
  await page.waitForFunction(() => document.querySelector('.pad-choice .pad-warning')?.innerText.includes('기록'));
  const decision = app.desk.getApproval(b.id);
  assert.deepEqual([decision.decision, decision.note], ['deny', '두 번째만 거절']);
  assert.equal(writes.filter((s) => s.includes('/api/approvals')).length, 1);
  await page.tap('.pad-delta');
  await page.tap('.pad-reset');
  await page.tap('.pad-delta');
  assert.equal(await page.locator('.pad-diff-row').count(), 0);
  assert.deepEqual(errors, []);
});

test('follow the proof into a contextual draft and retain edited handoff text on return', async (t) => {
  const { page, errors, writes } = await pad(t);
  await page.tap('.pad-row[data-id^="444"]');
  await page.waitForSelector('.pad-verdict[data-outcome="failing"]');
  await page.tap('.pad-suggest');
  const draft = await page.inputValue('.compose textarea');
  assert.match(draft, /실패/);
  assert.doesNotMatch(draft, /npm/);
  await page.tap('[data-pad=handoff]');
  await page.fill('.pad-handoff textarea', '내가 고친 내용');
  await page.tap('[data-pad=overview]');
  await page.tap('[data-pad=handoff]');
  assert.equal(await page.inputValue('.pad-handoff textarea'), '내가 고친 내용');
  await page.tap('.pad-detail');
  await page.tap('.pad-return');
  await page.waitForSelector('.pad-row[data-id^="444"][aria-pressed=true]');
  await page.tap('[data-pad=write]');
  assert.equal(await page.inputValue('.compose textarea'), draft);
  assert.ok(writes.every((p) => !/(?:approvals|directives)/.test(p)));
  assert.deepEqual(errors, []);
});

test('a request without a transcript remains visible and reviewable, with no invented session actions', async (t) => {
  const { app, page, writes } = await pad(t);
  const sid = '00000000-1111-2222-3333-444444444444';
  const command = 'echo before log';
  const a = app.desk.requestApproval({ sessionId: sid, tool: 'Bash', command, segment: command,
    rule: 'custom', why: '기록 도착 전', cwd: '/work/demo' });
  app.tower.broadcast('approval', { id: a.id, sessionId: sid });
  app.tower.broadcast('change', { ids: [sid] });
  await page.tap('.pad-row[data-id="' + sid + '"]');
  await page.waitForSelector('.pad-unknown');
  await page.waitForFunction(() => document.title === '(3) Centaur Tower');
  assert.equal(await page.isDisabled('[data-pad=write]'), true);
  assert.equal(await page.isDisabled('[data-pad=review]'), false);
  await page.tap('.pad-request');
  assert.equal((await page.locator('.approval .cmd').innerText()).trim(), command);
  await page.tap('.approval .btn.is-deny');
  await page.waitForSelector('.pad-choice .pad-warning');
  assert.equal(app.desk.getApproval(a.id).decision, 'deny');
  assert.equal(writes.filter((p) => p.includes('/api/approvals')).length, 1);
});

test('the proof and handoff include writes and agent edits and do not turn unknown file counts into zero', async (t) => {
  const { page } = await pad(t);
  await page.waitForSelector('.pad-proof');
  assert.match(await page.innerText('.pad-proof'), /파일 모름/);
  await page.tap('.pad-row[data-id^="888"]');
  await page.waitForSelector('.pad-proof .pad-file');
  const first = await page.innerText('.pad-proof');
  await page.tap('[data-pad=handoff]');
  const second = await page.inputValue('.pad-handoff textarea');
  for (const value of [first, second]) {
    assert.match(value, /tests\/test_weekly\.py/);
    assert.match(value, /migrations\/021_events_index\.sql/);
  }
});

test('a hidden pipeline result is not a zero, a missing exit is not one, and a silent turn never borrows an old report', async (t) => {
  const root = tmpDir();
  const f = endWithNoText(fake({ start: Date.now() - 100000 })
    .prompt('첫 작업').end('앞선 보고').tick(13000).prompt('다른 작업')
    .tool('Edit', { file_path: '/work/shop-api/app.js', old_string: 'x', new_string: 'y' })
    .tool('Bash', { command: 'npm test | tail -5' }, { text: 'success?' })
    .tool('Bash', { command: 'npm run lint' }, { error: '검사 실패' }));
  writeTree(root, [f]);
  const app = await runTower({ root: [root], home: tmpDir(), port: 0, quiet: true, pad: true });
  t.after(() => app.stop());
  const page = await browser.newPage({ hasTouch: true, locale: 'ko-KR' });
  t.after(() => page.close());
  page.setDefaultTimeout(6500);
  await page.goto(app.url);
  await page.waitForSelector('.pad-overview');
  assert.doesNotMatch(await page.innerText('.pad-signal'), /앞선 보고/);
  await page.tap('[data-pad=history]');
  const proof = await page.innerText('.pad-proof');
  assert.match(proof, /npm test \| tail -5/);
  assert.match(proof, /테스트 결과 가려짐/);
  assert.match(proof, /린트 실패/);
  assert.doesNotMatch(proof, /종료 [01]/);
  await page.tap('[data-pad=handoff]');
  assert.match(await page.inputValue('.pad-handoff textarea'), /린트 실패/);
});

test('the live view menu and touch keys stay reachable in landscape, portrait, split and short work areas', async (t) => {
  const { page, errors } = await pad(t, 'en-US');
  for (const [width, height] of [[1280, 720], [1024, 640], [980, 620], [800, 1280], [780, 510], [640, 1024], [424, 780], [360, 740]]) {
    await page.setViewportSize({ width, height });
    await page.tap('.pad-top .view-btn');
    await page.waitForSelector('.view-menu');
    const misplaced = await page.evaluate(() => [...document.querySelectorAll('.pad-top .view-choice')].filter((el) => {
      const { x, y, width: w, height: h, right, bottom } = el.getBoundingClientRect();
      return h < 44 || right > innerWidth + 1 || bottom > innerHeight + 1 ||
        !el.contains(document.elementFromPoint(x + w / 2, y + h / 2));
    }).map((el) => el.textContent));
    assert.deepEqual(misplaced, [], width + ' × ' + height);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.view-menu', { state: 'hidden' });
    const keys = await page.evaluate(() => [...document.querySelectorAll('.pad-keys button')].map((b) => {
      const r = b.getBoundingClientRect();
      return r.width >= 44 && r.height >= 44 && r.x >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1;
    }));
    assert.equal(keys.filter(Boolean).length, 7, 'work keys at ' + width);
  }
  assert.deepEqual(errors, []);
});

test('same-session concurrent decisions show their own text and stay bound to one request', async (t) => {
  const { app, page, writes, errors } = await pad(t);
  const [original] = app.desk.pendingApprovals();
  const { sessionId } = original;
  const add = (command) => app.desk.requestApproval({ sessionId, tool: 'Bash', command, segment: command,
    rule: 'custom', why: '', cwd: '/work/demo', timeoutSec: 240 });
  const b = add('echo 둘');
  const c = add('echo 셋');
  app.tower.broadcast('approval', { id: c.id, sessionId });
  app.tower.broadcast('change', { ids: [sessionId] });
  await page.waitForFunction(() => document.querySelectorAll('.pad-request').length === 3);
  await page.locator('.pad-request').first().tap();
  await page.waitForSelector('.approval .cmd');
  const choices = page.locator('.pad-choice .btn');
  const labels = await choices.allInnerTexts();
  assert.equal(labels.length, 3);
  for (const text of ['git push --force', 'echo 둘', 'echo 셋']) assert.equal(labels.filter((s) => s.includes(text)).length, 1);
  await page.fill('.approval input', '첫 요청의 근거');
  await choices.filter({ hasText: 'echo 셋' }).tap();
  await page.waitForSelector(`.approval[data-approval="${c.id}"] .cmd`);
  assert.equal(await page.inputValue('.approval input'), '');
  assert.match(await page.innerText('.approval .cmd'), /echo 셋/);
  assert.equal(app.desk.getApproval(b.id).decision, null);
  assert.deepEqual(writes, ['/api/claim']);
  assert.deepEqual(errors, []);
});

test('compare another recorded branch in the same folder without reading its detail or acting for it', async (t) => {
  const { page, errors, writes } = await pad(t);
  const opened = [];
  page.on('request', (r) => {
    if (/\/api\/sessions\/[^/]+\/lite/.test(r.url())) opened.push(new URL(r.url()).pathname);
  });
  assert.equal(await page.locator('.pad-peers').count(), 0);
  await page.tap('.pad-row[data-id^="9999"]');
  await page.tap('.pad-peers summary');
  assert.match(await page.innerText('.pad-peers'), /web-console/);
  const peer = page.locator('.pad-peer');
  assert.equal(await peer.count(), 1);
  assert.match(await peer.innerText(), /feat\/live-charts/);
  assert.equal(opened.some((p) => p.includes('2222')), false);
  await peer.tap();
  await page.waitForSelector('.pad-row[aria-pressed=true][data-id^="2222"]');
  await page.waitForSelector('.pad-overview');
  assert.equal(await page.locator('.pad-peers[open]').count(), 0);
  assert.ok(opened.some((p) => p.includes('2222')));
  assert.deepEqual(writes, ['/api/claim']);
  assert.deepEqual(errors, []);
});

test('changes count the loss of a request-only row and do not infer a decision or leave it actionable', async (t) => {
  const { app, page, errors, writes } = await pad(t);
  const sid = '00000000-1111-2222-3333-999999999999';
  const a = app.desk.requestApproval({ sessionId: sid, tool: 'Bash', command: 'echo before',
    segment: 'echo before', rule: 'custom', why: '', cwd: '/work/demo' });
  const update = () => app.tower.broadcast('change', { ids: [sid] });
  update();
  const row = page.locator(`.pad-row[data-id="${sid}"]`);
  await row.waitFor();
  await page.tap('.pad-delta');
  await page.tap('.pad-reset');
  app.desk.withdrawApproval(a.id, 'test');
  update();
  await row.waitFor({ state: 'detached' });
  await page.tap('.pad-delta');
  assert.match(await page.innerText('.pad-departed'), /세션 1.*요청 1/);
  assert.equal(await page.locator('.pad-departed button').count(), 0);
  assert.doesNotMatch(await page.innerText('.pad-differences'), /달라진 세션이 없습니다/);
  assert.match(await page.textContent('.pad-delta'), /[1-9]/);
  await page.tap('.pad-reset');
  await page.tap('.pad-delta');
  assert.equal(await page.locator('.pad-departed').count(), 0);
  assert.deepEqual(writes, ['/api/claim']);
  assert.deepEqual(errors, []);
});

test('the tablet record stays a reader through reload and Back without opting into presence', async (t) => {
  const { page, errors, writes } = await pad(t);
  await page.tap('.pad-detail');
  await page.waitForSelector('.pad-return');
  const link = page.url();
  await page.reload();
  await page.waitForSelector('.pad-return, .approval');
  assert.deepEqual(writes, ['/api/claim']);
  assert.equal(await page.locator('.approval').count(), 0);
  assert.equal(await page.locator('.pad-return').count(), 1);
  await page.tap('.pad-return');
  await page.waitForSelector('.pad-overview');
  await page.goBack();
  await page.waitForSelector('.pad-return');
  assert.equal(page.url(), link);
  assert.deepEqual(writes, ['/api/claim']);
  assert.deepEqual(errors, []);
  // An explicit, ordinary visit to the same record keeps desktop behavior.
  await page.goto(new URL('/#/', link).href);
  await page.waitForSelector('.approval');
  await page.goto(link);
  await page.reload();
  await page.waitForSelector('.approval');
  assert.equal(await page.locator('.pad-return').count(), 0);
  assert.equal(writes.includes('/api/presence'), true);
  assert.deepEqual(errors, []);
});

test('a full record reached from the pad keeps decisions on the pad, without a second or late path', async (t) => {
  const { page, errors, writes } = await pad(t);
  await page.tap('.pad-detail');
  await page.waitForSelector('.pad-return');
  assert.equal(await page.locator('.approval').count(), 0);
  assert.match(await page.innerText('.pad-return'), /2/);
  await page.tap('.pad-return');
  await page.waitForSelector('.pad-request');
  await page.evaluate(() => { const at = Date.now(); Date.now = () => at + 2 * 86400000; });
  await page.waitForFunction(() => !document.querySelector('.pad-request'));
  await page.tap('.pad-detail');
  await page.waitForSelector('.pad-return');
  assert.equal(await page.locator('.approval').count(), 0);
  assert.deepEqual(writes, ['/api/claim']);
  assert.deepEqual(errors, []);
});

test('a press held through a hidden tablet never decides, even after the new settling period', async (t) => {
  const { page, app, errors, writes } = await pad(t);
  const [a] = app.desk.pendingApprovals();
  await page.tap('.pad-request');
  const ready = '.approval .is-deny:not([aria-disabled=true])';
  await page.waitForSelector(ready);
  const button = page.locator('.approval .is-deny');
  await button.scrollIntoViewIfNeeded();
  const r = await button.boundingBox();
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
  await page.mouse.down();
  await page.evaluate(() => {
    for (const hidden of [true, false]) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' });
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    }
  });
  const resting = await button.getAttribute('aria-disabled');
  await page.waitForSelector(ready);
  await page.mouse.up();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(app.desk.getApproval(a.id).decision, null);
  assert.equal(resting, 'true');
  assert.deepEqual(writes, ['/api/claim']);
  await button.tap();
  await page.waitForSelector('.pad-choice .pad-warning');
  assert.equal(app.desk.getApproval(a.id).decision, 'deny');
  assert.equal(writes.filter((s) => s.includes('/api/approvals')).length, 1);
  assert.deepEqual(errors, []);
});

test('an interrupted touch cannot start watching or send a draft; a new touch and keyboard input still work', async (t) => {
  const { app, page, errors, writes } = await pad(t);
  const cdp = await page.context().newCDPSession(page);
  const across = async (selector) => {
    const button = page.locator(selector);
    await button.scrollIntoViewIfNeeded();
    const r = await button.boundingBox();
    const x = Math.floor(r.x + r.width / 2), y = Math.floor(r.y + r.height / 2);
    assert.ok(await button.evaluate((b, pt) => b.contains(document.elementFromPoint(pt.x, pt.y)), { x, y }));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
    await page.evaluate(() => {
      for (const hidden of [true, false]) {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' });
        Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
        document.dispatchEvent(new Event('visibilitychange'));
      }
    });
    // A mouse is another primary pointer. It cannot resume the old touch.
    if (selector === '.send-now') await page.locator('.pad-heading h2').click();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  await across('.pad-watch');
  assert.equal(await page.getAttribute('.pad-watch', 'aria-pressed'), 'false');
  await page.locator('.pad-watch').press('Enter');
  await page.waitForSelector('.pad-watch[aria-pressed=true]');
  await page.tap('.pad-watch');
  const id = await page.getAttribute('.pad-row[aria-pressed=true]', 'data-id');
  await page.tap('[data-pad=write]');
  await page.fill('.compose textarea', '이 화면에서 새로 눌렀을 때만');
  const before = app.desk.listDirectives(id).length;
  for (const selector of ['.send-now', '.send-hold']) {
    await across(selector);
    assert.equal(await page.inputValue('.compose textarea'), '이 화면에서 새로 눌렀을 때만');
    assert.equal(app.desk.listDirectives(id).length, before);
  }
  assert.deepEqual(writes, ['/api/claim', '/api/presence']);
  await page.tap('.compose .send-hold');
  await page.waitForFunction(() => !document.querySelector('.compose textarea').value);
  assert.equal(app.desk.listDirectives(id).length, before + 1);
  assert.deepEqual(errors, []);
});

test('a press that outlives a dialog or a window switch cannot send the draft', async (t) => {
  const { app, page, errors, writes } = await pad(t);
  const id = await page.getAttribute('.pad-row[aria-pressed=true]', 'data-id');
  const before = app.desk.listDirectives(id).length;
  const cdp = await page.context().newCDPSession(page);
  await page.tap('[data-pad=write]');
  await page.fill('.compose textarea', '연결만 확인');
  const pair = async () => {
    await page.click('.pad-pair');
    await page.waitForSelector('.pad-invite');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.pad-invite', { state: 'detached' });
  };
  const blur = () => page.evaluate(() => window.dispatchEvent(new Event('blur')));
  for (const interrupt of [pair, blur]) {
    const button = page.locator('.compose .send-now');
    await button.scrollIntoViewIfNeeded();
    const r = await button.boundingBox();
    const at = { x: r.x + r.width / 2, y: r.y + r.height / 2, id: 1 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    await interrupt();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await button.focus();
    await page.keyboard.down('Space');
    await interrupt();
    await button.focus();
    await page.keyboard.up('Space');
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(writes, ['/api/claim']);
    assert.equal(app.desk.listDirectives(id).length, before);
    assert.equal(await page.inputValue('.compose textarea'), '연결만 확인');
  }
  await page.tap('.compose .send-hold');
  await page.waitForFunction(() => !document.querySelector('.compose textarea').value);
  assert.equal(app.desk.listDirectives(id).length, before + 1);
  assert.deepEqual(errors, []);
});

test('a touch started before the link dropped cannot send when the tower comes back', async (t) => {
  const { app, page, errors, writes } = await pad(t);
  const cdp = await page.context().newCDPSession(page);
  const live = page.locator('.pad-online');
  let stream;
  app.tower.server.on('request', (req, res) => { if (req.url === '/api/stream') stream = res; });
  await page.reload();
  await live.waitFor();
  await page.tap('[data-pad=write]');
  await page.fill('.compose textarea', '연결이 끊어지면 보류');
  const button = page.locator('.compose .send-now');
  await button.scrollIntoViewIfNeeded();
  const r = await button.boundingBox();
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart', touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2, id: 1 }],
  });
  stream.destroy();
  await live.waitFor({ state: 'hidden' });
  assert.ok(await button.isDisabled());
  await live.waitFor();
  await page.waitForSelector('.send-now:enabled');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(writes, ['/api/claim']);
  assert.equal(await page.inputValue('.compose textarea'), '연결이 끊어지면 보류');
  assert.deepEqual(errors, []);
});

test('a late lite response cannot put an old goal back into the selected session or its handoff', async (t) => {
  const { app, page, errors } = await pad(t);
  const row = page.locator('.pad-row[data-id^="444"]');
  const id = await row.getAttribute('data-id');
  await row.tap();
  await page.waitForSelector('.pad-verdict[data-outcome=failing]');
  await page.tap('[data-pad=write]');
  const first = Promise.withResolvers();
  const release = Promise.withResolvers();
  const url = '**/api/sessions/' + id + '/lite*';
  let held = false;
  await page.route(url, async (route) => {
    const response = await route.fetch();
    if (!held && (await response.json()).northStarFull?.text === '이전 목표') {
      held = true;
      first.resolve();
      await release.promise;
    }
    await route.fulfill({ response });
  });
  const goal = (text) => {
    app.desk.setNorthStar(id, text);
    app.tower.broadcast('change', { ids: [id] });
  };
  try {
    goal('이전 목표');
    await Promise.race([first.promise, page.waitForTimeout(4500)]);
    assert.ok(held);
    goal('최신 목표');
    await page.waitForFunction(() => document.querySelector('.pad-work').textContent.includes('최신 목표'));
    const late = page.waitForResponse(async (r) => r.url().includes('/lite') && (await r.json()).northStarFull?.text === '이전 목표');
    release.resolve();
    await (await late).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.match(await page.innerText('.pad-work'), /최신 목표/);
    await page.tap('[data-pad=handoff]');
    assert.match(await page.inputValue('.pad-handoff textarea'), /최신 목표/);
    assert.deepEqual(errors, []);
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('a Space held through hiding the tablet does not opt into presence or send words', async (t) => {
  const { page, errors, writes } = await pad(t);
  const press = async (selector) => {
    await page.focus(selector);
    await page.keyboard.down('Space');
    await page.evaluate(() => {
      for (const hidden of [true, false]) {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' });
        Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
        document.dispatchEvent(new Event('visibilitychange'));
      }
    });
    await page.keyboard.up('Space');
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator(selector).evaluate((b) => b.matches(':active')), false);
  };
  await press('.pad-watch');
  assert.equal(await page.getAttribute('.pad-watch', 'aria-pressed'), 'false');
  await page.tap('[data-pad=write]');
  await page.fill('.compose textarea', '남겨 둘 지시');
  for (const selector of ['.send-now', '.send-hold']) {
    await press(selector);
    assert.equal(await page.inputValue('.compose textarea'), '남겨 둘 지시');
  }
  assert.deepEqual(writes, ['/api/claim']);
  await page.locator('.pad-watch').press('Space');
  await page.waitForSelector('.pad-watch[aria-pressed=true]');
  assert.deepEqual(errors, []);
});

test('after interrupting Space, a fresh Enter works even before any page timer runs', async (t) => {
  const { page, errors, writes } = await pad(t);
  await page.clock.install();
  await page.focus('.pad-watch');
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000);
  await page.keyboard.down('Space');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.keyboard.up('Space');
  assert.equal(await page.getAttribute('.pad-watch', 'aria-pressed'), 'false');
  assert.deepEqual(writes, ['/api/claim']);
  const heartbeat = page.waitForResponse((r) => r.url().endsWith('/api/presence') && r.request().method() === 'POST');
  await page.keyboard.press('Enter');
  await page.clock.resume();
  assert.equal((await heartbeat).ok(), true);
  await page.waitForSelector('.pad-watch[aria-pressed=true]');
  assert.equal(writes.filter((p) => p === '/api/presence').length, 1);
  assert.deepEqual(errors, []);
});

test('a pinned goal stays distinct from the latest prompt while reviewing a command', async (t) => {
  const { app, page, errors } = await pad(t);
  const id = await page.getAttribute('.pad-row[aria-pressed=true]', 'data-id');
  const goal = '배포 금지. 문서 작성까지만.';
  app.desk.setNorthStar(id, goal);
  app.tower.broadcast('change', { ids: [id] });
  await page.tap('[data-pad=write]');
  await page.waitForFunction((text) => document.querySelector('.pad-work').textContent.includes(text), goal);
  await page.tap('[data-pad=overview]');
  const signal = page.locator('.pad-signal');
  assert.match(await signal.innerText(), /직접 고정한 목표/);
  assert.ok((await signal.innerText()).includes(goal));
  assert.match(await signal.innerText(), /최근 요청[\s\S]*release\/2.4/);
  await page.tap('[data-pad=handoff]');
  assert.ok((await page.inputValue('.pad-handoff textarea')).includes(goal));
  assert.deepEqual(errors, []);
});

test('a plan answered elsewhere keeps the words to copy, without offering a second decision', async (t) => {
  const { page, app, errors, writes } = await pad(t);
  const a = app.desk.pendingApprovals()[0];
  app.desk.withdrawApproval(a.id, 'test');
  const plan = app.desk.requestAnswer({ sessionId: a.sessionId, kind: 'plan', tool: 'ExitPlanMode',
    input: { plan: '실행 전에 이 범위부터 검토' }, toolUseId: 'plan-1', cwd: a.cwd, timeoutSec: 180 });
  const update = () => app.tower.broadcast('change', { ids: [a.sessionId] });
  update();
  await page.waitForFunction(() => document.querySelector('.pad-request')?.textContent.includes('실행 전에'));
  await page.tap('.pad-request');
  const note = page.locator('.approval .ans-note');
  await note.fill('두 번째 단계를 나눠 주세요.');
  app.desk.withdrawApproval(plan.id, 'elsewhere');
  update();
  await page.waitForSelector('.pad-choice .pad-warning');
  await page.waitForSelector('.approval-gone');
  assert.equal(await note.inputValue(), '두 번째 단계를 나눠 주세요.');
  assert.equal(await note.evaluate((e) => e.readOnly), true);
  assert.equal(await page.locator('.approval-act button').count(), 0);
  await page.tap('.approval-gone button');
  await page.waitForSelector('.approval-gone', { state: 'detached' });
  assert.deepEqual(writes, ['/api/claim']);
  assert.deepEqual(errors, []);
});

test('a live demo names its simulated data on the tablet', async (t) => {
  const { page } = await pad(t);
  await page.waitForFunction(() => document.querySelector('.pad-state').textContent.includes('데모'));
});

test('a missing first health check holds actions without claiming that a demo is live', async (t) => {
  const { page, errors, writes } = await pad(t);
  await page.route('**/api/health', (route) => route.fulfill({ status: 503, json: {} }));
  await page.reload();
  await page.waitForSelector('.pad-overview');
  assert.match(await page.innerText('.pad-state'), /미확인/);
  assert.ok(await page.isDisabled('.pad-watch'));
  await page.tap('[data-pad=write]');
  await page.fill('.compose textarea', '아직 기다린다');
  assert.ok(await page.isDisabled('.send-now'));
  assert.ok(await page.isDisabled('.send-hold'));
  assert.deepEqual(writes, ['/api/claim']);
  await page.unroute('**/api/health');
  await page.reload();
  await page.waitForSelector('.pad-watch:enabled');
  assert.match(await page.innerText('.pad-state'), /데모/);
  assert.deepEqual(errors, []);
});

test('the focused draft is in reach in a narrow companion window and after a keyboard resize', async (t) => {
  const { page, errors, writes } = await pad(t);
  const field = page.locator('.pad-write textarea');
  const visible = () => field.evaluate((node) => {
    const r = node.getBoundingClientRect();
    return document.activeElement === node && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === node;
  });
  for (const [width, height] of [[424, 485], [408, 474], [424, 330], [424, 570], [640, 600], [780, 510], [1024, 587]]) {
    await page.setViewportSize({ width, height });
    await page.tap('[data-pad=overview]');
    await page.tap('[data-pad=write]');
    await field.waitFor();
    assert.ok(await visible(), width + '×' + height);
  }
  await field.fill('한글 조합 시험');
  await field.evaluate((el) => el.setSelectionRange(2, 4));
  for (const [width, height] of [[424, 485], [424, 310], [424, 280], [390, 240], [1024, 587]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await visible(), 'keyboard resize ' + width + '×' + height);
    assert.deepEqual(await field.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return [el.selectionStart, el.selectionEnd, r.top >= 0, r.bottom <= innerHeight];
    }), [2, 4, true, true]);
  }
  assert.deepEqual(writes, ['/api/claim']);
  assert.deepEqual(errors, []);
});

test('a refusal reason and a handoff stay in view while composing across a keyboard resize', async (t) => {
  const { page, errors, writes } = await pad(t);
  const cdp = await page.context().newCDPSession(page);
  for (const [key, selector] of [['.pad-request', '.approval input'], ['[data-pad=handoff]', '.pad-handoff textarea']]) {
    await page.setViewportSize({ width: 424, height: 485 });
    await page.tap(key);
    const field = page.locator(selector);
    await field.fill('조합 중 ');
    await cdp.send('Input.imeSetComposition', { text: '한', selectionStart: 1, selectionEnd: 1 });
    for (const [width, height] of [[424, 310], [424, 240], [780, 280], [1024, 640], [424, 485]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.deepEqual(await field.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return [el.value, document.activeElement === el, el === at, el.selectionStart, el.selectionEnd];
      }), ['조합 중 한', true, true, 6, 6], selector + ' ' + width + '×' + height);
    }
    await cdp.send('Input.insertText', { text: '한글' });
    assert.equal(await field.inputValue(), '조합 중 한글');
  }
  assert.deepEqual(writes, ['/api/claim']);
  assert.deepEqual(errors, []);
});

test('a tablet snapshot opens with no origin and no storage, with the history still in reach', async (t) => {
  const out = path.join(tmpDir(), 'tablet.html');
  await runSnapshot({ demo: true, pad: true, out });
  const page = await browser.newPage({ hasTouch: true, locale: 'ko-KR', offline: true });
  t.after(() => page.close());
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const blob = await page.evaluate((html) => URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' })), fs.readFileSync(out, 'utf8'));
  await page.goto(blob);
  assert.deepEqual(errors, []);
  await page.waitForSelector('.pad-overview');
  assert.equal(await page.locator('.pad-row').count(), 10);
  assert.equal(await page.locator('.pad-watch, [data-pad=write], [data-pad=review]').count(), 0);
  await page.tap('[data-pad=history]');
  await page.waitForSelector('.pad-history');
  assert.deepEqual(errors, []);
});

for (const tablet of [true, false]) {
  test('another pointer cannot make an early approval valid on the ' + (tablet ? 'tablet' : 'board'), async (t) => {
    const { page, app, errors, writes } = await pad(t);
    const [a] = app.desk.pendingApprovals();
    await page.setViewportSize({ width: 1280, height: 800 });
    if (tablet) await page.tap('.pad-request');
    else await page.tap('.pad-home');
    const allow = page.locator('.approval .is-primary').first();
    const deny = page.locator('.approval .is-deny').first();
    const cdp = await page.context().newCDPSession(page);
    await allow.scrollIntoViewIfNeeded();
    const ready = () => page.waitForSelector('.approval .is-primary:not([aria-disabled=true])');
    await ready();
    const center = (button) => button.evaluate((b) => {
      const r = b.getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      if (!b.contains(document.elementFromPoint(x, y))) throw Error('button is covered');
      return { x, y };
    });
    const start = (pt) => cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...pt, id: 1 }] });
    const end = () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const hold = () => page.evaluate(() => import('/js/approvals.js').then((m) => m.holdConfirms()));
    const empty = async () => {
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.equal(app.desk.getApproval(a.id).decision, null);
      assert.equal(writes.filter((s) => s.startsWith('/api/approvals')).length, 0);
    };
    const yes = await center(allow), no = await center(deny);
    await hold();
    await start(yes);
    assert.equal(await allow.getAttribute('aria-disabled'), 'true');
    await ready();
    await page.mouse.click(no.x, no.y, { button: 'right' });
    await end();
    await empty();
    await hold();
    await page.mouse.move(yes.x, yes.y);
    await page.mouse.down();
    assert.equal(await allow.getAttribute('aria-disabled'), 'true');
    await ready();
    await start(no);
    await page.mouse.up();
    await empty();
    // The touch that started on Deny after it settled belongs to Deny.
    await end();
    await page.waitForFunction(() => !document.querySelector('.approval .is-primary'));
    assert.equal(app.desk.getApproval(a.id).decision, 'deny');
    assert.equal(writes.filter((s) => s.startsWith('/api/approvals')).length, 1);
    assert.deepEqual(errors, []);
  });
}
