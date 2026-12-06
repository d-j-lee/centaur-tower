#!/usr/bin/env node
// Regenerates the README and GUIDE screenshots from the demo fleet, so the pictures never drift from the UI.
// Usage: node scripts/screenshots.js   (needs playwright, like the e2e suite)
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runTower } from '../src/cli/tower.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'img');

const app = await runTower({ demo: true, port: 0, quiet: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 2, locale: 'ko-KR' });
  await page.goto(app.url);
  await page.waitForSelector('.strip');
  // The picture shows the request as it is when it can be decided: Allow and Deny wait a moment after their card appears.
  await page.waitForSelector('.dock .approval .btn.is-primary:not([aria-disabled="true"])');
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(out, 'briefing.png') });

  // The briefing shows the request at the gate as a card; the deck pictures show it folded to its bar,
  // which is how it accompanies whatever the human is reading.
  await page.click('.dock-head');
  await page.click('.strip:has-text("data-pipeline")');
  await page.waitForSelector('.report.is-top');
  await page.mouse.move(900, 700);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, 'deck.png') });

  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.click('.strip:has-text("ts-migration")');
  await page.waitForFunction(() => document.querySelector('.deck h1')?.innerText.includes('TypeScript'));
  await page.locator('.turn').first().locator('.chip').first().click();
  await page.mouse.move(900, 700);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, 'story-dark.png') });
  console.log(`wrote 3 screenshots to ${out}`);
} finally {
  await browser.close();
  await app.stop();
}
