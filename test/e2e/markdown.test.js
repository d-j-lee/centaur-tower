// End-to-end: the markdown view in Chromium, under the tower's own Content-Security-Policy, with the page's modules
// bundled by the snapshot bundler. A hostile document runs nothing, adds no handler and no style of its own, fetches
// nothing and clobbers no name; documents fold by section, all at once and to a level; README and every docs/*.md render.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { bundleModules } from '../../src/snapshot/bundle.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORIGIN = 'http://md.test';
// The tower's header (src/server/http.js).
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const BUNDLE = bundleModules(root, 'test/e2e/fixtures/md-entry.js');
const SCRIPTS = 5;      // the JSON block, the three vendored scripts, the bundle
const evil = fs.readFileSync(path.join(root, 'test', 'e2e', 'fixtures', 'evil.md'), 'utf8');
const docs = ['README.md', ...fs.readdirSync(path.join(root, 'docs')).filter((f) => f.endsWith('.md')).sort().map((f) => `docs/${f}`)];

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser?.close(); });

const page = (input) => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>md</title>
<link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/css/markdown.css"></head>
<body><div id="app"></div>
<script type="application/json" id="md-input">${JSON.stringify(input).replace(/</g, '\\u003c')}</script>
<script src="/vendor/preact.umd.js"></script><script src="/vendor/preact-hooks.umd.js"></script><script src="/vendor/htm.umd.js"></script>
<script src="/md.js"></script></body></html>`;

/** A page at md.test that shows one document, and everything that went wrong or left the page while it did. */
async function open(t, input, { width = 1440, height = 900, context: given } = {}) {
  const context = given ?? await browser.newContext({ viewport: { width, height }, locale: 'ko-KR' });
  if (!given) t.after(() => context.close());
  const p = await context.newPage();
  const seen = { dialogs: 0, outside: [], errors: [] };
  p.on('dialog', (d) => { seen.dialogs += 1; d.dismiss().catch(() => {}); });
  p.on('pageerror', (e) => seen.errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error') seen.errors.push(m.text()); });
  await p.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) { seen.outside.push(url.href); return route.abort(); }
    const headers = { 'content-security-policy': CSP, 'x-content-type-options': 'nosniff' };
    if (url.pathname === '/') return route.fulfill({ status: 200, headers, contentType: 'text/html; charset=utf-8', body: page(input) });
    if (url.pathname === '/md.js') return route.fulfill({ status: 200, headers, contentType: 'text/javascript; charset=utf-8', body: BUNDLE });
    const file = path.join(root, 'web', url.pathname);
    if (!file.startsWith(path.join(root, 'web')) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, headers, contentType: file.endsWith('.css') ? 'text/css' : 'text/javascript', body: fs.readFileSync(file) });
  });
  await p.goto(`${ORIGIN}/`);
  await p.waitForSelector('article.md');
  return { p, seen };
}

test('evil.md runs nothing, adds no handler or style, fetches nothing, clobbers no name, and shows bidi in code as marked', async (t) => {
  const { p, seen } = await open(t, { text: evil, base: 'docs/evil.md' });
  // Open every section and every long code block: everything the document holds is drawn.
  await p.click('[data-md-level="0"]');
  const report = await p.evaluate(() => {
    const all = [...document.querySelectorAll('*')];
    const article = document.querySelector('article.md');
    return {
      handlers: all.flatMap((el) => [...el.attributes].filter((a) => /^on/i.test(a.name)).map((a) => `${el.tagName} ${a.name}`)),
      styled: [...article.querySelectorAll('[style]')].map((el) => el.tagName),
      hrefs: [...article.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')),
      images: article.querySelectorAll('img, svg, iframe, object, embed, script, style, link').length,
      scripts: document.scripts.length,
      snapshot: typeof window.__CENTAUR_SNAPSHOT__,
      app: window.app === document.getElementById('app') && document.getElementById('app').tagName,
      ids: [...article.querySelectorAll('[id]')].map((el) => el.id),
      bidiInCode: [...article.querySelectorAll('.md-pre code .bidi')].map((el) => el.textContent),
      bidiInProse: [...article.querySelectorAll('p .bidi')].map((el) => el.textContent),
      shownHtml: article.textContent.includes('<script>alert(9)</script>'),
      blocked: article.querySelectorAll('.md-blocked').length,
      bodyShown: getComputedStyle(document.body).display,
    };
  });
  assert.equal(seen.dialogs, 0);
  assert.deepEqual(seen.outside, []);
  assert.deepEqual(seen.errors, []);
  assert.deepEqual(report.handlers, []);
  assert.deepEqual(report.styled, []);
  for (const href of report.hrefs) assert.ok(/^(https?:|mailto:)/i.test(href) || href.startsWith('#/'), href);
  assert.ok(!report.hrefs.some((h) => /javascript|data:|vbscript|file:|^\/\//i.test(h)));
  assert.equal(report.images, 0);
  assert.equal(report.scripts, SCRIPTS);
  assert.equal(report.snapshot, 'undefined');
  assert.equal(report.app, 'DIV');
  assert.ok(report.ids.every((id) => id.startsWith('md-')), report.ids.join());
  assert.ok(report.bidiInCode.includes('⟨U+202E⟩') && report.bidiInCode.includes('⟨U+2066⟩'), report.bidiInCode.join());
  assert.ok(report.bidiInProse.includes('⟨U+202E⟩'));
  assert.ok(report.shownHtml);
  assert.ok(report.blocked >= 10, `${report.blocked} blocked links`);
  assert.equal(report.bodyShown, 'block', 'a <style> in the document did not reach the page');
  // An outside link opens nothing until clicked; a blocked one opens nothing at all.
  await p.click('.md-blocked >> nth=0');
  assert.deepEqual(seen.outside, []);
  assert.equal(seen.dialogs, 0);
  // No horizontal scroll from a 20,000-character word.
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
});

test('folding: one section, all of them, to level 2, everything; the outline unfolds what it jumps to', async (t) => {
  const text = fs.readFileSync(path.join(root, 'docs', 'ARCHITECTURE.md'), 'utf8');
  const { p, seen } = await open(t, { text, base: 'docs/ARCHITECTURE.md' });
  const state = () => p.evaluate(() => ({
    h1: document.querySelectorAll('article h1').length, h2: document.querySelectorAll('article h2').length, h3: document.querySelectorAll('article h3').length,
    closed: document.querySelectorAll('article .md-fold[aria-expanded="false"]').length, open: document.querySelectorAll('article .md-fold[aria-expanded="true"]').length,
  }));
  const outline = await p.locator('.md-toc li').count();
  // A long document opens with its third-level sections folded.
  const first = await state();
  assert.equal(first.h3, await p.locator('article h3 .md-fold[aria-expanded="false"]').count());
  assert.ok(first.h3 > 0);
  // Everything.
  await p.click('[data-md-level="0"]');
  const all = await state();
  assert.equal(all.closed, 0);
  assert.equal(all.h1 + all.h2 + all.h3 + await p.locator('article h4, article h5, article h6').count(), outline);
  // One section.
  const h2 = p.locator('article h2 .md-fold').first();
  const before = await p.locator('article h2 >> nth=0').evaluate((h) => h.parentElement.querySelectorAll('p').length);
  await h2.click();
  assert.equal(await h2.getAttribute('aria-expanded'), 'false');
  assert.equal(await p.locator('article h2 >> nth=0').evaluate((h) => h.parentElement.querySelectorAll('p').length), 0);
  assert.ok(before > 0);
  await h2.click();
  assert.equal(await h2.getAttribute('aria-expanded'), 'true');
  // All of them: only the top level shows, folded.
  await p.click('[data-md-level="-1"]');
  const none = await state();
  assert.equal(none.open, 0);
  assert.equal(none.h2 + none.h3, 0);
  // To level 2: the title open, its second-level headings shown and folded, nothing deeper.
  await p.click('[data-md-level="2"]');
  const two = await state();
  assert.ok(two.h2 > 3);
  assert.equal(two.h3, 0);
  assert.equal(await p.locator('article h2 .md-fold[aria-expanded="true"]').count(), 0);
  assert.equal(await p.locator('article h1 .md-fold[aria-expanded="true"]').count(), two.h1);
  // The outline: a third-level heading, hidden in a folded section, is opened and brought into view.
  const target = p.locator('.md-toc li.lv3 a').first();
  const name = (await target.textContent()).trim();
  await target.click();
  const heading = p.locator('article h3', { hasText: name }).first();
  await heading.waitFor();
  assert.ok(await heading.isVisible());
  await p.waitForFunction((n) => { const h = [...document.querySelectorAll('article h3')].find((x) => x.textContent.includes(n)); const r = h?.getBoundingClientRect(); return r && r.top >= 0 && r.top < window.innerHeight; }, name);
  assert.deepEqual(seen.errors, []);
});

test('README and every docs/*.md render, unfolded to the last heading, with no error', async (t) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  t.after(() => context.close());
  for (const doc of docs) {
    const text = fs.readFileSync(path.join(root, doc), 'utf8');
    const { p, seen } = await open(t, { text, base: doc }, { context });
    await p.click('[data-md-level="0"]').catch(() => {});      // a document with two headings or fewer has no outline
    const got = await p.evaluate(() => ({ headings: document.querySelectorAll('article .md-h').length, toc: document.querySelectorAll('.md-toc li').length, text: document.querySelector('article').textContent.length }));
    assert.ok(got.headings > 0 && got.text > 200, `${doc}: ${JSON.stringify(got)}`);
    if (got.toc) assert.equal(got.headings, got.toc, doc);
    assert.deepEqual([doc, seen.errors, seen.outside], [doc, [], []]);
    await p.close();
  }
});

test('links inside the workspace go through the page; a rewrite marks the section that changed; the fold is remembered', async (t) => {
  const text = '# Doc\n\n## A\n\n[B](b.md#Part) and [top](#doc)\n\n## B\n\nbee\n\n## C\n\nsea\n';
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, locale: 'ko-KR' });
  t.after(() => context.close());
  const { p } = await open(t, { text, base: 'docs/a.md', memoryKey: 'docs/a.md' }, { context });
  await p.click('a.md-link');
  assert.deepEqual(await p.evaluate(() => window.__md.opened), [{ path: 'docs/b.md', slug: 'md-part' }]);
  assert.equal(await p.locator('a.md-link').getAttribute('href'), '#/f/docs%2Fb.md');
  // Rewritten while shown: only "B" changed.
  await p.evaluate(() => window.__md.setText('# Doc\n\n## A\n\n[B](b.md#Part) and [top](#doc)\n\n## B\n\nbee, rewritten\n\n## C\n\nsea\n'));
  await p.waitForSelector('article .flag');
  assert.deepEqual(await p.locator('article .flag').evaluateAll((els) => els.map((el) => el.closest('h2').textContent)), [await p.locator('article h2', { hasText: 'B' }).textContent()]);
  // Fold "C", reload: still folded (this browser's memory of this document).
  await p.locator('article h2', { hasText: 'C' }).locator('.md-fold').click();
  await p.reload();
  await p.waitForSelector('article.md');
  assert.equal(await p.locator('article h2', { hasText: 'C' }).locator('.md-fold').getAttribute('aria-expanded'), 'false');
  assert.equal(await p.locator('article h2', { hasText: 'A' }).locator('.md-fold').getAttribute('aria-expanded'), 'true');
});

test('another document in the same view starts as itself: no change marks from the last one, its own folds', async (t) => {
  const a = '# A\n\n## 요약\n\nA의 요약\n\n## Extra\n\nx\n';
  const b = '# B\n\n## 요약\n\nB의 요약\n\n## Extra\n\ny\n';
  const { p, seen } = await open(t, { text: a, base: 'docs/a.md', memoryKey: 'docs/a.md' });
  const extra = () => p.locator('article h2', { hasText: 'Extra' }).locator('.md-fold').getAttribute('aria-expanded');
  await p.locator('article h2', { hasText: 'Extra' }).locator('.md-fold').click();
  assert.equal(await extra(), 'false');
  await p.evaluate((text) => window.__md.setDoc({ text, base: 'docs/b.md', memoryKey: 'docs/b.md' }), b);
  await p.waitForFunction(() => document.querySelector('article h1')?.textContent.includes('B'));
  const settled = () => p.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 100))));
  await settled();                                       // the change marks are set by an effect after the render
  assert.equal(await p.locator('article .flag').count(), 0, 'a section of another document is not "changed"');
  assert.equal(await extra(), 'true', "the last document's folds are not carried over");
  await p.evaluate((text) => window.__md.setDoc({ text, base: 'docs/a.md', memoryKey: 'docs/a.md' }), a);
  await p.waitForFunction(() => document.querySelector('article h1')?.textContent.includes('A'));
  assert.equal(await extra(), 'false', 'its own remembered folds');
  // The same in a narrow place.
  const c = await open(t, { text: a, mode: 'compact', memoryKey: 'r/1' });
  await c.p.evaluate((text) => window.__md.setDoc({ text, memoryKey: 'r/2' }), b);
  await c.p.waitForFunction(() => document.querySelector('article')?.textContent.includes('B의 요약'));
  await c.p.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 100))));
  assert.equal(await c.p.locator('article .flag').count(), 0);
  assert.deepEqual([...seen.errors, ...c.seen.errors], []);
});

test('a report in a narrow place: clamped, then all of it', async (t) => {
  const text = `## 결과\n\n${Array.from({ length: 30 }, (_, i) => `- 항목 ${i}: **완료**`).join('\n')}\n`;
  const { p, seen } = await open(t, { text, mode: 'compact', clamp: 7 }, { width: 480, height: 800 });
  const clamped = await p.locator('.md-wrap').evaluate((el) => ({ clamped: el.classList.contains('is-clamped'), height: el.getBoundingClientRect().height, scroll: el.scrollHeight }));
  assert.ok(clamped.clamped && clamped.height < clamped.scroll);
  await p.click('.md-more');
  const opened = await p.locator('.md-wrap').evaluate((el) => ({ clamped: el.classList.contains('is-clamped'), height: el.getBoundingClientRect().height, scroll: el.scrollHeight }));
  assert.ok(!opened.clamped && opened.height >= opened.scroll - 1);
  assert.equal(await p.locator('article li strong').count(), 30);
  assert.deepEqual(seen.errors, []);
});
