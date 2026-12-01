#!/usr/bin/env node
// product-12 — read-only and timeline views must not offer controls that cannot work, nor label data wrongly.
//
//   node product-12.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3), five symptoms:
//   snapshot (the single HTML file, opened from disk)
//     1. every report, tool item and command row has a "Raw" button that only opens
//        "Snapshots do not include raw records";
//     2. the timeline's 1h/6h/24h/72h buttons each light up and all show the identical 6-hour chart;
//     3. the briefing heads that 6-hour axis "Last 3 hours".
//   live tower
//     4. the 72h axis reads 22:09 | 16:09 | 10:09 | 04:09 | 22:09 — no dates, the same label twice;
//     5. searching the one-syllable Korean word "환" answers "0 results — nothing matches" although
//        "환불" has hits.
//
// What the script does on any checkout: writes three sessions (with the checkout's own
// src/demo/fabricate.js: one that ended ten minutes ago and talks about 환불, one 30 hours ago, one
// 50 hours ago), exports them with that checkout's `bin/centaur.js snapshot`, starts that
// checkout's `bin/centaur.js tower` on them, and looks at both in Chromium, pressing what the audit
// pressed.
//   right for 1: no Raw button in a snapshot (or one that shows the record)
//   right for 2: no range buttons in a snapshot (or buttons that change the chart)
//   right for 3: the number of hours in the heading is the span of the data under it
//   right for 4: on 24h and 72h the five tick labels are all different and none is a bare HH:MM
//   right for 5: "환" finds what "환불" finds — or the page says a query needs more characters
//                instead of saying that nothing matches
// Close variations: Raw buttons on the steps of the story once they are opened, and on a
// subagent's own deck, in the snapshot; the timeline view's own heading in a snapshot; the 24h
// axis; a one-character Chinese query ("猫"); a one-character ASCII query ("x", which must not be
// answered with "nothing matches" either while "fixture" is on the page).
//
// Controls (must hold on both trees, else UNDECIDED): on the live tower the commands tab has Raw
// buttons and one opens a drawer holding the record; the live timeline has range buttons and 72h
// changes the axis; the live briefing's heading names the hours it asked the tower for; "환불" has
// at least one hit. They show that the selectors this script counts with still find things.
//
// What differs between the trees: GET /api/search answers an array at 0851be3 and { hits, truncated }
// later — the script reads the page, not the API. The axis ticks are plain <span>s at 0851be3 and
// <span class="tick"> with a date and a time inside later — both are read as "the children of the
// axis row". The interface language is pinned to English and the time zone to UTC.
//
// Verdict: OPEN when all five symptoms still show; PARTIAL when some do, or a variation fails;
// FIXED when none does.
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints each case to stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const root = path.resolve(process.argv[2] ?? '.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
process.env.TMPDIR = tmp;                       // Chromium's scratch profile goes under the same directory
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const children = new Set();
let browser = null;
const childEnv = { ...process.env, HOME: tmp, USERPROFILE: tmp, TMPDIR: tmp };
const HOUR = 3_600_000;
const WAIT = 30_000;

async function until(probe, ms, what, gap = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(gap);
  }
}

async function startTower(args) {
  const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: childEnv, cwd: tmp });
  children.add(child);
  let out = ''; let err = ''; let exited = null;
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('exit', (code) => { exited = code; children.delete(child); });
  await until(() => {
    if (exited !== null) throw new Error(`the tower exited with ${exited}: ${err.trim().slice(0, 300)}`);
    return /open\s+\S+/.test(out) && /found\s+\d+/.test(out);
  }, WAIT, 'the tower to start');
  return { child, url: /open\s+(\S+)/.exec(out)[1] };
}

const stopChild = (child) => new Promise((resolve) => {
  if (!child || child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
  const hard = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 4000);
  child.once('exit', () => { clearTimeout(hard); resolve(); });
  try { child.kill('SIGTERM'); } catch { clearTimeout(hard); resolve(); }
});

async function cleanup() {
  try { await browser?.close(); } catch { /* already closed */ }
  await Promise.all([...children].map(stopChild));
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

async function openPage(url) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US', timezoneId: 'UTC' });
  await ctx.addInitScript(() => { try { if (!localStorage.getItem('centaur.lang')) localStorage.setItem('centaur.lang', 'en'); } catch { /* storage blocked */ } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(WAIT);
  await page.goto(url);
  await page.waitForSelector('[data-session]');
  return page;
}

const go = (page, hash) => page.evaluate((h) => { location.hash = h; }, hash);
/** Lets a render that was just triggered reach the page: two frames and a turn of the event loop. */
const settle = (page) => page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60))); }));
/** The tick labels of the first axis on the page, each as the text a reader sees. */
const ticks = (page) => page.evaluate(() => {
  const axis = document.querySelector('.lane-axis');
  if (!axis || !axis.lastElementChild) return null;
  return [...axis.lastElementChild.children].map((el) => (el.children.length ? [...el.children].map((c) => c.textContent.trim()).join(' ') : el.textContent.trim()));
});
/** The range buttons of the timeline view: buttons in its heading whose text starts with a number. */
const ranges = (page) => page.evaluate(() => [...document.querySelectorAll('.section-head button')].map((b) => ({ text: b.innerText.trim(), pressed: b.getAttribute('aria-pressed') })).filter((b) => /^\d+/.test(b.text)));
const pressRange = (page, text) => page.evaluate((label) => { [...document.querySelectorAll('.section-head button')].find((b) => b.innerText.trim() === label).click(); }, text);
const rawButtons = (page, scope) => page.evaluate((sel) => [...document.querySelectorAll(`${sel} button`)].filter((b) => b.innerText.trim() === 'Raw').length, scope);
const clickRaw = (page, scope) => page.evaluate((sel) => { [...document.querySelectorAll(`${sel} button`)].find((b) => b.innerText.trim() === 'Raw').click(); }, scope);
/**
 * Opens a tab of the deck and sees that it stays open. (At 0851be3 a click made in the instant a
 * deck is first drawn is lost; the script waits a moment before it clicks and looks again after.)
 */
const openTab = async (page, name) => {
  const selected = () => page.evaluate((label) => [...document.querySelectorAll('.tab')].find((b) => b.innerText.trim().startsWith(label))?.getAttribute('aria-selected') === 'true', name);
  let held = 0;
  await settle(page);
  await until(async () => {
    if (await selected()) { held += 1; await settle(page); return held >= 2; }
    held = 0;
    await page.evaluate((label) => { [...document.querySelectorAll('.tab')].find((b) => b.innerText.trim().startsWith(label))?.click(); }, name);
    await settle(page);
    return false;
  }, WAIT, `the ${name} tab to stay open`, 50);
};
/** The heading right above the first lanes block, and the number in it. */
const lanesHeading = (page) => page.evaluate(() => {
  const lanes = document.querySelector('.lanes');
  const head = lanes?.previousElementSibling;
  const text = head ? (head.querySelector('h1, h2')?.innerText ?? head.innerText).trim() : null;
  return text;
});
const hoursIn = (text) => { const m = /(\d+)/.exec(text ?? ''); return m ? Number(m[1]) : null; };

const sid = (n) => `e000000${n}-bbbb-4000-8000-00000000000${n}`;
const A = sid(1);
const AGENT = 'Find the refund callers';
/**
 * Raw buttons on the deck that is showing, counted with every step of its story opened in turn
 * (a step's tool items carry their own Raw buttons, and only one step of a phase is open at a time).
 */
const rawOnDeck = (page) => page.evaluate(async () => {
  const frame = () => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 40))); });
  const count = () => [...document.querySelectorAll('.deck button')].filter((b) => b.innerText.trim() === 'Raw').length;
  let most = count();
  const chips = document.querySelectorAll('.deck .chip').length;
  for (let i = 0; i < chips; i += 1) {
    for (let tries = 0; tries < 3; tries += 1) {              // a click that did not take is made again
      const chip = document.querySelectorAll('.deck .chip')[i];
      if (!chip || chip.getAttribute('aria-expanded') === 'true') break;
      chip.click();
      await frame();
    }
    most = Math.max(most, count());
  }
  return most;
});

async function main() {
  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src', 'demo', 'fabricate.js')).href);
  const claude = path.join(tmp, 'claude');
  const now = Date.now();
  const quiet = (n, hoursAgo) => new FakeSession({ id: sid(n), cwd: `/work/job-${n}`, start: 0 }).prompt(`Job ${n}: tidy the build script`).tool('Bash', { command: 'npm run build' }, { text: 'ok', ms: 1000 }).end('Tidied.').endAt(now - hoursAgo * HOUR);
  writeTree(claude, [
    new FakeSession({ id: A, cwd: '/work/refunds', start: 0 })
      .prompt('환불 처리 로직을 고쳐 주세요')
      .say('환불 금액 계산부터 봅니다.')
      .tool('Bash', { command: 'npm test -- refund' }, { text: 'ok', ms: 1000 })
      .tool('Edit', { file_path: '/work/refunds/src/refund.js', old_string: 'a', new_string: 'b' })
      .agent({ type: 'Explore', description: AGENT, build: (sub) => sub.tool('Grep', { pattern: 'refund' }, { text: 'src/refund.js' }).end('Two callers.') })
      .tool('Bash', { command: 'npm test' }, { text: 'ok', ms: 1000 })
      .end('환불 금액 계산을 수정했습니다. 猫 fixture도 통과합니다.')
      .endAt(now - 10 * 60_000),
    quiet(2, 30), quiet(3, 50),
  ]);

  const snapFile = path.join(tmp, 'snapshot.html');
  const snap = spawnSync(process.execPath, [path.join(root, 'bin', 'centaur.js'), 'snapshot', '--root', claude, '--home', path.join(tmp, 'home-snap'), '--out', snapFile], { env: childEnv, cwd: tmp, encoding: 'utf8', timeout: 60_000 });
  if (snap.status !== 0 || !fs.existsSync(snapFile)) throw new Error(`centaur snapshot failed (${snap.status}): ${(snap.stderr ?? '').trim().slice(0, 300)}`);
  const tower = await startTower(['tower', '--port', '0', '--root', claude, '--home', path.join(tmp, 'home')]);
  browser = await createRequire(import.meta.url)('playwright').chromium.launch();

  const symptoms = {};                 // 1..5 → { wrong:boolean, text }
  const extra = [];                    // variations that fail
  const say = (n, wrong, text) => { symptoms[n] = { wrong, text }; verbose(`  ${wrong ? 'WRONG' : 'ok   '} [${n}] ${text}`); };
  const vary = (wrong, text) => { if (wrong) extra.push(text); verbose(`  ${wrong ? 'WRONG' : 'ok   '} [variation] ${text}`); };

  // ── the live tower: controls first, then symptoms 4 and 5 ──────────────────────────────────────
  const asked = [];
  const live = await openPage(tower.url);
  live.on('request', (req) => { const m = /api\/timeline\?hours=(\d+)/.exec(req.url()); if (m) asked.push(Number(m[1])); });
  // control: the briefing's heading names the hours it asked for
  await live.reload();
  await live.waitForSelector('.lanes');
  const liveHeading = await lanesHeading(live);
  if (hoursIn(liveHeading) === null || !asked.includes(hoursIn(liveHeading))) return ['UNDECIDED', `control failed: the live briefing heads its lanes ${JSON.stringify(liveHeading)} while it asked the tower for ${JSON.stringify(asked)} hours — the heading is not read the way this script expects`];
  // control: Raw works on the live tower
  await go(live, `#/s/${A}`);
  await live.waitForSelector('.deck');
  await live.waitForFunction(() => (document.querySelector('.deck h1')?.textContent ?? '').includes('환불'));
  await settle(live);
  const liveStoryRaw = await rawOnDeck(live);
  await openTab(live, 'Commands');
  const liveCmdRaw = await rawButtons(live, '.tabpanel');
  if (liveStoryRaw < 2 || !liveCmdRaw) return ['UNDECIDED', `control failed: the live deck has ${liveStoryRaw} Raw button(s) with its steps opened and its commands tab ${liveCmdRaw} — this script no longer finds them`];
  await clickRaw(live, '.tabpanel');
  await live.waitForSelector('.drawer');
  const drawerShowsRecord = await live.waitForFunction(() => /npm test/.test(document.querySelector('.drawer')?.innerText ?? ''), null, { timeout: WAIT }).then(() => true, () => false);
  if (!drawerShowsRecord) return ['UNDECIDED', 'control failed: on the live tower a Raw button did not open a drawer holding the record'];
  await live.evaluate(() => { [...document.querySelectorAll('.drawer button')].find((b) => /close/i.test(b.innerText))?.click(); });
  await live.waitForSelector('.drawer', { state: 'detached' });

  // symptom 4: the 24h and 72h axes
  await go(live, '#/timeline');
  await live.waitForSelector('.lane-axis');
  await settle(live);
  const liveRanges = await ranges(live);
  const has = (label) => liveRanges.some((b) => b.text === label);
  if (!has('24h') || !has('72h')) return ['UNDECIDED', `control failed: the live timeline offers ${JSON.stringify(liveRanges.map((b) => b.text))}, not 24h and 72h`];
  const axisAt = {};
  let before = (await ticks(live)).join(' | ');
  for (const label of ['24h', '72h']) {
    await pressRange(live, label);
    await live.waitForFunction(([text, prev]) => {
      const button = [...document.querySelectorAll('.section-head button')].find((b) => b.innerText.trim() === text);
      const axis = document.querySelector('.lane-axis');
      const shown = axis && axis.lastElementChild ? [...axis.lastElementChild.children].map((el) => (el.children.length ? [...el.children].map((c) => c.textContent.trim()).join(' ') : el.textContent.trim())).join(' | ') : '';
      return button?.getAttribute('aria-pressed') === 'true' && shown !== '' && shown !== prev;
    }, [label, before]).catch(() => { throw new Error(`the live timeline did not change its axis after ${label} was pressed`); });
    axisAt[label] = await ticks(live);
    before = axisAt[label].join(' | ');
  }
  const axisWrong = (labels) => new Set(labels).size !== labels.length || labels.some((x) => /^\d{1,2}:\d{2}$/.test(x));
  say(4, axisWrong(axisAt['72h']), `live 72h axis reads ${axisAt['72h'].join(' | ')}${axisWrong(axisAt['72h']) ? ' — bare times of day, the first and the last the same' : ''}`);
  vary(axisWrong(axisAt['24h']), `live 24h axis reads ${axisAt['24h'].join(' | ')}`);

  // symptom 5: one-character queries
  const search = async (q) => {
    await go(live, `#/search/${encodeURIComponent(q)}`);
    await live.waitForFunction((query) => [...document.querySelectorAll('h1')].some((h) => h.innerText.includes(`"${query}"`)), q);
    await settle(live);
    return live.evaluate((query) => {
      const h1 = [...document.querySelectorAll('h1')].find((h) => h.innerText.includes(`"${query}"`));
      const pane = h1.parentElement;
      return { hits: pane.querySelectorAll('a.result').length, text: pane.innerText.replace(/\s+/g, ' ').trim().slice(0, 200) };
    }, q);
  };
  const two = await search('환불');
  if (two.hits < 1) return ['UNDECIDED', `control failed: searching "환불" shows ${two.hits} hit(s) (${two.text}) although the session's prompt and report contain it`];
  const saysNothing = (r) => r.hits === 0 && /nothing matches|\b0 result/i.test(r.text);
  const one = await search('환');
  say(5, saysNothing(one), `searching "환" shows ${one.hits} hit(s): ${JSON.stringify(one.text.slice(0, 110))} ("환불" shows ${two.hits})`);
  const cjk = await search('猫');
  vary(saysNothing(cjk), `searching "猫" shows ${cjk.hits} hit(s): ${JSON.stringify(cjk.text.slice(0, 110))}`);
  const ascii = await search('x');
  vary(saysNothing(ascii), `searching "x" shows ${ascii.hits} hit(s): ${JSON.stringify(ascii.text.slice(0, 110))} — "nothing matches" is not true of a transcript that says "fixture"`);
  await live.context().close();
  await stopChild(tower.child);

  // ── the snapshot: symptoms 1, 2 and 3 ──────────────────────────────────────────────────────────
  const page = await openPage(pathToFileURL(snapFile).href);
  const span = await page.evaluate(() => { const tl = window.__CENTAUR_SNAPSHOT__?.timeline; return tl ? (tl.now - tl.since) / 3_600_000 : null; });
  if (!Number.isFinite(span)) throw new Error('the snapshot page carries no timeline data');
  const dataHours = Math.round(span);
  await page.waitForSelector('.lanes');
  const heading = await lanesHeading(page);
  const said = hoursIn(heading);
  say(3, said !== null && said !== dataHours, `snapshot briefing heads a ${dataHours}-hour axis ${JSON.stringify(heading)}`);

  await go(page, `#/s/${A}`);
  await page.waitForSelector('.deck');
  await page.waitForFunction(() => (document.querySelector('.deck h1')?.textContent ?? '').includes('환불'));
  await settle(page);
  const storyRaw = await rawOnDeck(page);
  // the subagent's own deck, which is a story too
  const agentId = await page.evaluate((id) => window.__CENTAUR_SNAPSHOT__.sessions?.[id]?.agents?.[0]?.agentId ?? null, A);
  if (!agentId) throw new Error('the snapshot carries no subagent for the fixture session');
  await go(page, `#/s/${A}/a/${agentId}`);
  await page.waitForFunction((title) => (document.querySelector('.deck h1')?.textContent ?? '').includes(title), AGENT);
  await settle(page);
  const agentRaw = await rawOnDeck(page);
  await go(page, `#/s/${A}`);
  await page.waitForFunction(() => (document.querySelector('.deck h1')?.textContent ?? '').includes('환불'));
  await settle(page);
  await openTab(page, 'Commands');
  const cmdRaw = await rawButtons(page, '.tabpanel');
  let rawOpens = '';
  let rawDead = false;
  if (storyRaw + cmdRaw + agentRaw > 0) {
    // Press one — whichever is on the page — and see whether a record comes up.
    if (!cmdRaw) await openTab(page, 'Story');
    const pressed = await page.evaluate(() => { const b = [...document.querySelectorAll('.deck button')].find((x) => x.innerText.trim() === 'Raw'); if (b) b.click(); return !!b; });
    if (!pressed) { rawDead = true; rawOpens = '; none was on the first view to press, and a snapshot holds no raw records to show'; }
    else {
      await page.waitForSelector('.drawer');
      await settle(page);
      const text = await page.evaluate(() => document.querySelector('.drawer').innerText.replace(/\s+/g, ' ').trim());
      rawDead = !/npm test|"type"/.test(text);                // a drawer with the record in it would be a control that works
      rawOpens = `; pressing one opens ${JSON.stringify(text.slice(0, 90))}`;
      await page.evaluate(() => { [...document.querySelectorAll('.drawer button')].find((b) => /close/i.test(b.innerText))?.click(); });
      await page.waitForSelector('.drawer', { state: 'detached' });
    }
  }
  say(1, rawDead, `snapshot: ${storyRaw} Raw button(s) on the session's story with its steps opened, ${cmdRaw} on its commands tab, ${agentRaw} on the subagent's story${rawOpens}`);

  await go(page, '#/timeline');
  await page.waitForSelector('.lane-axis');
  await settle(page);
  const offered = await ranges(page);
  const first = (await ticks(page)).join(' | ');
  if (!offered.length) say(2, false, `snapshot timeline offers no range buttons (axis ${first})`);
  else {
    const seen = [];
    for (const b of offered) {
      await pressRange(page, b.text);
      await page.waitForFunction((text) => [...document.querySelectorAll('.section-head button')].find((x) => x.innerText.trim() === text)?.getAttribute('aria-pressed') === 'true', b.text);
      await settle(page);
      seen.push(((await ticks(page)) ?? []).join(' | '));
    }
    const same = new Set(seen).size === 1;
    say(2, same, `snapshot timeline offers ${offered.map((b) => b.text).join('/')}; each lights up and the axis is ${same ? `the same every time (${seen[0]})` : `different (${[...new Set(seen)].join(' ;; ')})`}`);
  }
  const viewHeading = await page.evaluate(() => document.querySelector('.section-head')?.innerText.replace(/\s+/g, ' ').trim() ?? '');
  const viewSaid = /(\d+)\s*hours?/i.exec(viewHeading);
  vary(!!viewSaid && Number(viewSaid[1]) !== dataHours, `snapshot timeline view heads its ${dataHours}-hour axis ${JSON.stringify(viewHeading)}`);
  await page.context().close();

  // ── verdict ────────────────────────────────────────────────────────────────────────────────────
  const names = { 1: 'Raw in a snapshot', 2: 'range buttons in a snapshot', 3: 'the briefing heading', 4: 'the 72h axis', 5: 'the one-syllable search' };
  const wrong = Object.keys(names).filter((n) => symptoms[n].wrong);
  const detail = (list) => list.map((n) => `(${n}) ${symptoms[n].text}`).join(' ; ');
  if (!wrong.length && !extra.length) return ['FIXED', detail(Object.keys(names))];
  if (wrong.length === 5) return ['OPEN', detail(wrong)];
  return ['PARTIAL', `${wrong.length ? `still wrong: ${detail(wrong)}` : 'the five audited symptoms are gone'}${extra.length ? ` ; variations wrong: ${extra.join(' ; ')}` : ''}${wrong.length ? ` ; right now: ${Object.keys(names).filter((n) => !symptoms[n].wrong).map((n) => names[n]).join(', ')}` : ''}`];
}

// One last line, whatever happens. Anything that escapes main(), or a run that does not end, is a
// harness failure and reads UNDECIDED — unless main() had already reached its verdict.
let verdict = null;
let ended = false;
function finish(v) {
  if (ended) return;
  ended = true;
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
  console.log(`${v[0]}: ${v[1]}`);
  process.exit(EXIT[v[0]]);
}
const failed = (why) => ['UNDECIDED', `the harness could not run: ${String(why?.message ?? why).split('\n')[0]}`];
const bail = (why) => finish(verdict ?? failed(why));
process.on('unhandledRejection', bail);
process.on('uncaughtException', bail);
setTimeout(() => bail('not finished after 85 seconds'), 85_000).unref();
try { verdict = await main(); } catch (err) { verdict = failed(err); }
try { await cleanup(); } catch { /* best effort */ }
finish(verdict);
