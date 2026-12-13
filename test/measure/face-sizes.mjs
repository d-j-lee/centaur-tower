#!/usr/bin/env node
// How large a session's face must be to be told apart (D95): the measure behind the 28 px disc of the head zoomed 1.4
// times on the strips and the deck's head, and the 56 px and 96 px whole pictures of the tower's own face (D96). It draws
// the kit's still pictures (web/cast/<character>/bust/<state>.png, 192 px, a cross-stitch on a transparent ground) in
// Chromium at each size, on the dj paper of the light and the dark theme, at device pixel ratios 1, 1.25 and 1.5 (Windows
// at 100, 125 and 150 %), and counts the pixels that differ by more than ΔE76 10 in CIE Lab — a difference the eye tells —
// in CSS px² (device pixels / ratio²):
//   expressions: within one character, the two of its five expressions that differ least, by how many px² (the median of
//                the characters) — whether a state shows on the face at that size;
//   characters:  among the characters at rest, the two that differ least — whether one session's face is told from another's;
//   painted:     the px² of the box the picture paints (differs from the paper), of the box's area.
// Whole pictures at 22–96 px, and the head cropped: the picture drawn box × zoom and cut by the box, its head where the
// kit places it (web/js/faces.js faceCrop, the function the page uses).
//
//   node test/measure/face-sizes.mjs [--table]
//
// It starts a small file server for web/cast on a loopback port and a headless Chromium; it reads nothing else of the
// machine. Run it under a scratch HOME and TMPDIR. One JSON document on stdout (or a table).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from '../e2e/browser.js';
import { faceCrop } from '../../web/js/faces.js';

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CAST_DIR = path.join(HERE, 'web', 'cast');
const CAST = JSON.parse(fs.readFileSync(path.join(CAST_DIR, 'cast.json'), 'utf8'));
const STATES = ['needs_you', 'working', 'your_turn', 'idle', 'alarm'];
/** dj's papers: 모시 light and dark (web/dj/theme.css --paper). */
const PAPERS = { light: '#fffdf8', dark: '#27231f' };
const RATIOS = [1, 1.25, 1.5];
const WHOLE = [22, 24, 28, 32, 40, 48, 56, 64, 96];
const CROPS = [[28, 1], [28, 1.4], [28, 1.6], [32, 1.4], [40, 1], [40, 1.3]];
/** The characters that are faces: every one the kit holds a full set of still pictures for. */
const CHARACTERS = Object.entries(CAST.characters).filter(([, c]) => STATES.every((s) => typeof c?.bust?.[s] === 'string')).map(([id]) => id);

/** A file server for web/cast only (GET, no directory listing, nothing outside it). */
function serve() {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '');
    const file = path.join(CAST_DIR, rel);
    if (!file.startsWith(CAST_DIR + path.sep) || !/\.png$/.test(file) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'image/png' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/** The cells of one sheet: every character in every state, as a whole picture of `box` px or cropped (`zoom`). */
function cells(box, zoom) {
  return CHARACTERS.flatMap((id) => STATES.map((state) => {
    const src = CAST.characters[id].bust[state];
    const crop = zoom ? faceCrop(CAST, id, box, zoom) : null;
    return { id, state, src, crop };
  }));
}

/** In the page: lay the cells out on the paper, a box each with a gap, and say where each box is (CSS px). */
function layout({ base, paper, box, list }) {
  document.body.style.cssText = `margin:0;background:${paper}`;
  document.body.replaceChildren();
  const grid = document.createElement('div');
  grid.style.cssText = `display:grid;grid-template-columns:repeat(5,${box}px);gap:${box}px;padding:${box}px;background:${paper};width:max-content`;
  for (const c of list) {
    const cell = document.createElement('span');
    cell.style.cssText = `position:relative;display:block;width:${box}px;height:${box}px;overflow:hidden;background:${paper}`;
    const img = document.createElement('img');
    img.src = base + c.src;
    img.style.cssText = c.crop ? `position:absolute;display:block;max-width:none;left:${c.crop.x}px;top:${c.crop.y}px;width:${c.crop.z}px;height:${c.crop.z}px`
      : `display:block;width:${box}px;height:${box}px`;
    cell.append(img);
    grid.append(cell);
  }
  document.body.append(grid);
  return Promise.all([...grid.querySelectorAll('img')].map((i) => i.decode().catch(() => null))).then(() => {
    const g = grid.getBoundingClientRect();
    return { width: Math.ceil(g.width), height: Math.ceil(g.height), boxes: [...grid.children].map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.top]; }) };
  });
}

/**
 * In the page: the screenshot decoded, each box's pixels in Lab; the pairs counted. Returns, in device pixels: for each
 * character the least different pair of its expressions; the least different pair of characters at rest; the painted
 * pixels of each box.
 */
async function count({ png, boxes, box, ratio, list, paper }) {
  const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
  const canvas = new OffscreenCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const n = Math.round(box * ratio);
  const lab = (r, g, b) => {
    const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const [R, G, B] = [lin(r), lin(g), lin(b)];
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
    const y = f(0.2126 * R + 0.7152 * G + 0.0722 * B);
    const z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  const cellsLab = boxes.map(([left, top]) => {
    const d = ctx.getImageData(Math.round(left * ratio), Math.round(top * ratio), n, n).data;
    const out = new Float32Array(n * n * 3);
    for (let i = 0; i < n * n; i += 1) out.set(lab(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]), i * 3);
    return out;
  });
  const hexLab = lab(parseInt(paper.slice(1, 3), 16), parseInt(paper.slice(3, 5), 16), parseInt(paper.slice(5, 7), 16));
  const differ = (a, b) => { let k = 0; for (let i = 0; i < a.length; i += 3) if (Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]) > 10) k += 1; return k; };
  const painted = cellsLab.map((a) => { let k = 0; for (let i = 0; i < a.length; i += 3) if (Math.hypot(a[i] - hexLab[0], a[i + 1] - hexLab[1], a[i + 2] - hexLab[2]) > 10) k += 1; return k; });
  const ids = [...new Set(list.map((c) => c.id))];
  const at = (id, state) => list.findIndex((c) => c.id === id && c.state === state);
  const expressions = ids.map((id) => {
    const of = list.map((c, i) => [c, i]).filter(([c]) => c.id === id).map(([, i]) => i);
    let least = Infinity;
    for (let i = 0; i < of.length; i += 1) for (let j = i + 1; j < of.length; j += 1) least = Math.min(least, differ(cellsLab[of[i]], cellsLab[of[j]]));
    return least;
  });
  let characters = Infinity;
  for (let i = 0; i < ids.length; i += 1) for (let j = i + 1; j < ids.length; j += 1) characters = Math.min(characters, differ(cellsLab[at(ids[i], 'idle')], cellsLab[at(ids[j], 'idle')]));
  const rest = ids.map((id) => painted[at(id, 'idle')]);
  return { expressions, characters, painted: rest };
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const round = (v) => Math.round(v * 10) / 10;

async function main() {
  const table = process.argv.includes('--table');
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await launchBrowser();
  const rows = [];
  try {
    for (const ratio of RATIOS) {
      const context = await browser.newContext({ deviceScaleFactor: ratio, viewport: { width: 1600, height: 1200 } });
      const page = await context.newPage();
      await page.goto(base);
      for (const [theme, paper] of Object.entries(PAPERS)) {
        for (const [box, zoom] of [...WHOLE.map((b) => [b, null]), ...CROPS]) {
          const list = cells(box, zoom);
          const sheet = await page.evaluate(layout, { base, paper, box, list });
          await page.setViewportSize({ width: Math.max(sheet.width, 100), height: Math.max(sheet.height, 100) });
          const png = (await page.screenshot({ clip: { x: 0, y: 0, width: sheet.width, height: sheet.height } })).toString('base64');
          const got = await page.evaluate(count, { png, boxes: sheet.boxes, box, ratio, list, paper });
          const css = (v) => round(v / (ratio * ratio));
          rows.push({
            ratio, theme, box, zoom: zoom ?? 'whole', expressions: css(median(got.expressions)), characters: css(got.characters),
            painted: `${css(median(got.painted))} / ${box * box}`,
          });
        }
      }
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  if (table) {
    const keys = Object.keys(rows[0]);
    process.stdout.write([`| ${keys.join(' | ')} |`, `|${keys.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${keys.map((k) => r[k]).join(' | ')} |`)].join('\n') + '\n');
  } else process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), characters: CHARACTERS, states: STATES, papers: PAPERS, threshold: 'ΔE76 > 10', unit: 'CSS px²', rows }, null, 1)}\n`);
}

await main();
