// End-to-end, one story everywhere (D46): a tower over every fixture of test/fixtures/surfaces.js, and the page it
// serves. Each strip of the rack and each deck's status line say the facts the tower's own rows hold — the state with
// its basis, the signal a line tells, the evidence, the context — in the words every other surface says them with
// (test/unit/coherence.test.js compares the terminals' lines), or leave one out for a reason listed in OMISSIONS; what the
// session itself wrote (sessionTextOf) is masked out of what is read. The deck's jobs chip and its jobs tab's number count
// what the row counts. The deck's context chip says a window is assumed only where it is, and does not set the
// transcript's peak beside a percentage that is Claude Code's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { contextLevel } from '../../src/core/metrics.js';
import { FIXTURES, OMISSIONS, sessionOf, writeStateOf, factsOf, truthOf, compare, sessionTextOf } from '../fixtures/surfaces.js';
import { t, setLang } from '../../web/js/i18n.js';
import { hhmm } from '../../web/js/words.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { createJobs } from '../../src/cli/cockpit/overlays/agents.js';

const { chromium } = createRequire(import.meta.url)('playwright');

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser?.close(); });

/**
 * A tower over every fixture, as the unit harness builds each: written ending now, with the intakes Claude Code's status
 * line reported, the reports the human read and the approval waiting in the tower's own desk.
 * @returns {Promise<{app:object, idOf:(name:string)=>string, rows:()=>object[]}>}
 */
async function tower(ctx) {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const now = Date.now();
  const sessions = FIXTURES.map((f) => sessionOf(f, now));
  writeTree(root, sessions);
  const state = new State(home, () => now);
  FIXTURES.forEach((f, i) => writeStateOf(f, sessions[i], state, now));
  const app = await runTower({ root: [root], home, port: 0, quiet: true });
  ctx.after(() => app.stop());
  FIXTURES.forEach((f, i) => { if (f.approval) app.desk.requestApproval({ sessionId: sessions[i].id, ...f.approval }); });
  await app.index.scan();
  const ids = new Map(FIXTURES.map((f, i) => [f.name, sessions[i].id]));
  return { app, idOf: (name) => ids.get(name), rows: () => app.index.overview().sessions };
}

/** The page as a browser in `locale` opens it: the page speaks the language of the browser (web/js/boot.js). */
async function open(ctx, url, locale = 'ko-KR') {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale });
  ctx.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(url);
  await waitOrTell(page, '.strip', seen);
  return { page, problems: seen.problems };
}

/** Two frames: whatever the page was about to draw has been drawn. */
const drawn = (page) => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));

/** Opens a session's deck and resolves once it is that session's. */
async function deck(page, id) {
  await page.evaluate((h) => { location.hash = h; }, `#/s/${encodeURIComponent(id)}`);
  await page.waitForFunction((sid) => {
    const title = document.querySelector('.deck h1');
    const mark = [...document.querySelectorAll('.strip')].find((el) => el.dataset.session === sid);
    return decodeURIComponent(location.hash) === `#/s/${sid}` && !!title && !!document.querySelector('.deck .statusline')
      && (!mark || (mark.classList.contains('is-selected') && title.textContent === mark.querySelector('.strip-intent').textContent));
  }, id);
  await drawn(page);
}

/**
 * What every strip says, read off the page: its state as a screen reader hears it, its now-line's tag and text (the
 * text, a command or what the session said, in its own untranslated span), its evidence marks, its fuel gauge's title.
 */
const strips = (page) => page.locator('a.strip').evaluateAll((els) => els.map((el) => ({
  id: el.dataset.session,
  bay: [...el.classList].find((c) => c.startsWith('st-'))?.slice(3) ?? null,
  sr: el.querySelector('.strip-tab .sr')?.textContent ?? '',
  title: el.querySelector('.strip-tab')?.getAttribute('title') ?? '',
  tag: el.querySelector('.strip-now .tag')?.textContent ?? '',
  now: el.querySelector('.strip-now > [translate="no"]')?.textContent ?? '',
  marks: [...el.querySelectorAll('.strip-flags .flag[data-evidence] .sr')].map((s) => s.textContent),
  fuel: el.querySelector('.fuel')?.getAttribute('title') ?? '',
  fuelLevel: ['is-warn', 'is-crit'].findIndex((c) => el.querySelector('.fuel')?.classList.contains(c)) + 1,
})));

/** The level a fuel gauge is drawn at: 0, 1 (is-warn), 2 (is-crit). */
const fuelLevelOf = (locator) => locator.evaluate((el) => ['is-warn', 'is-crit'].findIndex((c) => el.classList.contains(c)) + 1);

const lines = (rows) => rows.map((r) => `\n      ${r}`).join('');

/** The deck's jobs chip as it reads (its count, and the subagents' count in its small print) and the jobs tab's number. */
const jobsChip = (page) => page.evaluate(({ key, tab }) => {
  const gauge = [...document.querySelectorAll('.meta-strip .gauge')].find((g) => g.querySelector('.gauge-key')?.textContent === key);
  const dd = gauge?.querySelector('dd');
  const own = dd ? [...dd.childNodes].filter((n) => n.nodeName !== 'SMALL').map((n) => n.textContent).join('').trim() : null;
  const n = [...document.querySelectorAll('.tab')].find((b) => b.firstChild?.textContent === tab)?.querySelector('.n')?.textContent ?? null;
  return { jobs: own, agents: dd?.querySelector('small')?.textContent ?? null, tab: n };
}, { key: t('pg.meta.jobs'), tab: t('pg.tab.jobs') });

test('every strip of the rack and every deck\'s status line say the facts of the tower\'s rows, in the shared words', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  ctx.after(() => setLang('ko'));
  const { app, idOf, rows } = await tower(ctx);
  const { page, problems } = await open(ctx, app.url);
  // Every strip on the page: the idle bay opened, every bay shown in full.
  await page.locator('.bay.st-idle .bay-head').click();
  for (const more of await page.locator('.bay button.linkish').all()) await more.click();
  await drawn(page);
  const byId = new Map(rows().map((r) => [r.id, r]));
  const seen = await strips(page);
  const defects = [];
  const used = new Set();
  for (const fixture of FIXTURES) {
    const id = idOf(fixture.name);
    const row = byId.get(id);
    const strip = seen.find((s) => s.id === id);
    if (!row || !strip) { defects.push(`${fixture.name}: ${row ? 'no strip' : 'no row'}`); continue; }
    assert.equal(strip.bay, row.status.state, `${fixture.name}: the strip stands in its state's bay`);
    assert.equal(strip.title, strip.sr, `${fixture.name}: the tab's title says what a screen reader hears`);
    // The context's colour is its level's in every state, as on every surface (the attention rule only makes it a signal).
    assert.equal(strip.fuelLevel, contextLevel(row.context.pct), `${fixture.name}: the gauge at ${row.context.pct} % (${row.status.state})`);
    const text = [strip.sr, strip.tag, strip.now, ...strip.marks, strip.fuel].filter(Boolean).join(' · ');
    const { defects: found, omitted } = compare(truthOf(row), { rack: factsOf(text, { mask: sessionTextOf(row) }) }, { fixture, row });
    defects.push(...found.map((d) => `${fixture.name}: ${d}${lines([text])}`));
    for (const o of omitted) used.add(o.omission);
  }
  // Each deck's status line: the state, its basis and the now-line, in the same words.
  assert.deepEqual(['observed', 'inferred'].map((b) => rows().some((r) => r.status.basis === b)), [true, true], 'both bases are on the page');
  for (const fixture of FIXTURES) {
    const id = idOf(fixture.name);
    const row = byId.get(id);
    if (!row) continue;
    await deck(page, id);
    const text = (await page.locator('.deck .statusline').innerText()).replace(/\s+/g, ' ');
    const basis = await page.locator('.deck .statusline .basis').innerText();
    assert.equal(await fuelLevelOf(page.locator('.meta-strip .gauge.is-context .fuel')), contextLevel(row.context.pct), `${fixture.name}: the deck's gauge at ${row.context.pct} %`);
    assert.equal(basis, row.status.basis === 'inferred' ? t('wd.inferred') : t('basis.observed'), `${fixture.name}: the deck's basis word is the terminals'`);
    const { defects: found, omitted } = compare(truthOf(row), { deck: factsOf(text, { mask: sessionTextOf(row) }) }, { fixture, row });
    defects.push(...found.map((d) => `${fixture.name}: ${d}${lines([text])}`));
    for (const o of omitted) used.add(o.omission);
    // The counts the status line leaves to the chips: the jobs chip and the tab's number say the row's counts.
    const counts = await jobsChip(page);
    const want = {
      jobs: t('pg.meta.jobs.v', { run: row.jobs.running, failed: row.jobs.failed }),
      agents: row.agents.total > 0 ? t('g.agents.v', { run: row.agents.running, total: row.agents.total }) : null,
      tab: String(row.agents.running + row.jobs.running),
    };
    if (JSON.stringify(counts) !== JSON.stringify(want)) defects.push(`${fixture.name}: the jobs chip and tab say ${JSON.stringify(counts)}, the row ${JSON.stringify(want)}`);
  }
  assert.deepEqual(defects, [], defects.join('\n'));
  const stale = OMISSIONS.filter((o) => (o.surface === 'rack' || o.surface === 'deck') && !used.has(o));
  assert.deepEqual(stale.map((o) => `${o.surface} ${o.fact}`), [], 'an omission no fixture makes is not one any more');
  assert.deepEqual(problems, []);
});

for (const [lang, locale] of [['ko', 'ko-KR'], ['en', 'en-US']]) test(`the deck's context chip says a window is assumed only where it is, and keeps the transcript's peak from beside Claude Code's percentage (${lang})`, { timeout: 60_000 }, async (ctx) => {
  setLang(lang);
  ctx.after(() => setLang('ko'));
  const { app, idOf, rows } = await tower(ctx);
  const { page, problems } = await open(ctx, app.url, locale);
  const row = (name) => rows().find((r) => r.id === idOf(name));
  // A chip in a form's words: the whole formatted string, the count and the window any figure (so in either language).
  const form = (key) => new RegExp(`^${t(key, { used: '\u0000', window: '\u0000' }).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll('\u0000', '\\S+')}$`);
  const assumed = form('g.context.of');
  const exact = form('g.context.exact');
  const chip = () => page.locator('.meta-strip .gauge.is-context small').innerText();
  const detail = async () => {
    await page.locator('.meta-strip .gauge.is-context .gauge-key').click();
    await page.waitForSelector('.chip-detail[data-detail="context"]');
    const text = await page.locator('.chip-detail').innerText();
    await page.locator('.meta-strip .gauge.is-context .gauge-key').click();
    await page.waitForFunction(() => !document.querySelector('.chip-detail'));
    return text;
  };

  // A window the tower assumed (no status line spoke for the session): said to be assumed.
  assert.equal(row('working').context.windowInferred, true);
  await deck(page, idOf('working'));
  assert.match(await chip(), assumed);

  // The window Claude Code reported, its count agreeing: the count and the window, nothing assumed; the peak beside it.
  assert.equal(row('context').context.windowInferred, false);
  assert.notEqual(row('context').context.tokens, null);
  await deck(page, idOf('context'));
  assert.match(await chip(), exact, 'the count and the window in the interface\'s words');
  assert.doesNotMatch(await chip(), assumed);
  assert.match(await detail(), new RegExp(t('pg.info.peak')));

  // Claude Code's percentage that the transcript's count contradicts: the window alone, and no peak from the transcript.
  assert.equal(row('context-cc').context.tokens, null);
  await deck(page, idOf('context-cc'));
  assert.equal(await chip(), t('g.context.measured', { window: '1.0M' }));
  const cc = await detail();
  assert.ok(!cc.includes(t('pg.info.peak')), cc);
  assert.deepEqual(problems, []);
});

test('every job\'s basis on the page is said in the words of the cockpit\'s g window', { timeout: 90_000 }, async (ctx) => {
  setLang('ko');
  const { app, idOf } = await tower(ctx);
  const { page, problems } = await open(ctx, app.url);
  const said = new Set();
  for (const fixture of FIXTURES) {
    const id = idOf(fixture.name);
    const d = await app.index.detail(id);
    if (![d.jobs?.runs, d.jobs?.shells, d.jobs?.monitors].some((l) => l?.length)) continue;
    // The g window over the same session, as the cockpit draws it.
    let loading = null;
    const g = createJobs({ focus: () => id, port: { detail: (sid) => app.index.detail(sid) }, now: () => Date.now(), label: () => fixture.name, track: (p) => { loading = p; } });
    await loading;
    const text = g.render({ cols: 400, rows: 80 }).flatMap((row) => (Array.isArray(row) ? row : [row])).map((p) => (Array.isArray(p) ? p[1] : String(p))).join('\n');
    await deck(page, id);
    await page.locator('.deck .tab', { hasText: t('pg.tab.jobs') }).click();
    await page.waitForSelector('.job-basis');
    for (const word of await page.locator('.job-basis').allTextContents()) {
      said.add(word);
      assert.ok(text.includes(word), `${fixture.name}: the page says a job's basis as "${word}", a word the g window does not say:\n${text}`);
    }
  }
  assert.ok(said.size > 1, `the fixtures' jobs stand on more than one basis: ${[...said].join(', ')}`);
  // A notice basis covers a task notice and the session's own TaskStop: it is the transcript, never "완료 알림".
  assert.ok(![...said].some((w) => w.includes('완료 알림')), `no job is said to rest on a "completion notice": ${[...said].join(', ')}`);
  assert.deepEqual(problems, []);
});

for (const [lang, locale] of [['ko', 'ko-KR'], ['en', 'en-US']]) test(`a stop by a usage limit: its strip and its deck say it as an alarm, and the briefing names it, with the time it lifts (C1, ${lang})`, { timeout: 60_000 }, async (ctx) => {
  setLang(lang);
  ctx.after(() => setLang('ko'));
  const { app, idOf, rows } = await tower(ctx);
  const { page, problems } = await open(ctx, app.url, locale);
  const id = idOf('rate-limited');
  const row = rows().find((r) => r.id === id);
  assert.deepEqual([row.status.state, row.status.reason], ['your_turn', 'rate_limited']);
  // The words and the time, on whichever day the page places it (its own clock, read a moment after this one).
  const said = (text) => text.startsWith(`${t('sig.rate_limited')} · `) && text.includes(hhmm(row.status.until));
  const strip = page.locator(`a.strip[data-session="${id}"] .strip-now`);
  await strip.waitFor();
  const tag = await strip.locator('.tag').textContent();
  assert.ok(said(tag), `the strip's tag: ${JSON.stringify(tag)}`);
  assert.ok(await strip.evaluate((el) => el.classList.contains('is-alarm')), 'the strip says it as an alarm');
  const item = page.locator('.queue-item', { has: page.locator(`a[href$="${id}"]`) });
  await item.waitFor();
  const queued = await item.locator('.queue-what .tag').textContent();
  assert.ok(said(queued), `the briefing's item: ${JSON.stringify(queued)}`);
  await deck(page, id);
  const status = await page.locator('.deck .statusline .grow > b').first().textContent();
  assert.ok(said(status), `the deck's status line: ${JSON.stringify(status)}`);
  assert.deepEqual(problems, []);
});
