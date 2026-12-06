// Which stylesheet rules the page can draw, for check.js's "stylesheets" step. A class or id is drawn when the page's
// code names it — a word in web/js (the string tables and comments left out), web/index.html or src/snapshot — or when
// it begins with one of CLASS_PREFIXES: the page builds those classes from data (`st-${state}`), so no word names them
// whole. A rule is dead when one of its selectors needs a class or id that is never drawn. Classes inside :not(), :is(),
// :where() and :has() are not counted: a selector can match without them.
import fs from 'node:fs';
import path from 'node:path';
import { blankComments, tablesIn } from './string-use.js';

/** Where the page's classes and ids are named. */
const DRAWERS = ['web/js', 'web/index.html', 'src/snapshot'];

/**
 * The prefixes the page builds class names from at run time, each with where and from what. One list, as short as the
 * code allows, none inside another.
 */
export const CLASS_PREFIXES = [
  ['ck-', 'web/js/deck.js, flow.js: a check\'s outcome (pass, old, fail, masked)'],
  ['ev-', 'web/js/deck.js, flow.js: an evidence state'],
  ['is-', 'web/js/rack.js Pieces: a style word of words.js (is-dim, is-yellow…); jobs.js: a job basis; workspace.js: an entry\'s kind'],
  ['lv', 'web/js/markdown.js: a heading\'s level in the outline (lv2…lv6); briefing.js: an attention level (lv-2)'],
  ['md-al-', 'web/js/markdown.js: a table column\'s alignment'],
  ['pk-', 'web/js/pending.js: the kind of a caught item'],
  ['src-', 'web/js/story.js: where a phase came from'],
  ['st-', 'web/js/main.js, rack.js, briefing.js: a session\'s state'],
  ['w-', 'web/js/main.js: the width class of the window'],
];

const walk = (p) => (!fs.existsSync(p) ? [] : fs.statSync(p).isDirectory()
  ? fs.readdirSync(p).flatMap((name) => (name === 'node_modules' ? [] : walk(path.join(p, name)))) : [p]);

/** Splits a selector list at its top-level commas (not those inside parentheses, brackets or quotes). */
function splitList(list) {
  const out = [];
  let depth = 0; let quote = null; let from = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (quote) { if (c === '\\') i += 1; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === '\'') quote = c;
    else if (c === '(' || c === '[') depth += 1;
    else if (c === ')' || c === ']') depth -= 1;
    else if (c === ',' && depth === 0) { out.push(list.slice(from, i)); from = i + 1; }
  }
  out.push(list.slice(from));
  return out.map((s) => s.trim()).filter(Boolean);
}

/** The classes and ids a selector needs: attribute selectors and the arguments of :not() :is() :where() :has() left out. */
function needs(selector) {
  let s = selector.replace(/\[(?:[^\]"']|"[^"]*"|'[^']*')*\]/g, ' ');
  for (let at = s.search(/:(not|is|where|has)\(/); at !== -1; at = s.search(/:(not|is|where|has)\(/)) {
    let depth = 0; let end = s.indexOf('(', at);
    for (; end < s.length; end++) { if (s[end] === '(') depth += 1; else if (s[end] === ')' && --depth === 0) break; }
    s = `${s.slice(0, at)} ${s.slice(end + 1)}`;
  }
  return [...s.matchAll(/[.#](-?[A-Za-z_][\w-]*)/g)].map((m) => m[1]);
}

/**
 * The rules nothing draws, and the listed prefixes no rule needs.
 * @param {string} root the checkout
 * @param {{prefixes?: [string, string][]}} [o]
 * @returns {{dead: {file:string, line:number, selector:string, missing:string[]}[], idle: string[], nested: [string, string][], rules: number, sheets: number}}
 *   dead: each selector that needs a class or id never drawn, in file order · idle: listed prefixes that no class needs ·
 *   nested: listed prefixes inside another listed prefix, with that one
 */
export function cssUse(root, { prefixes = CLASS_PREFIXES } = {}) {
  const named = new Set();
  for (const f of DRAWERS.flatMap((d) => walk(path.join(root, d))).filter((f) => /\.(m?js|html)$/.test(f))) {
    // A comment is not drawing (a class named only in one is not drawn), as a key named only in one is not used.
    let src = /\.m?js$/.test(f) ? blankComments(fs.readFileSync(f, 'utf8')) : fs.readFileSync(f, 'utf8');
    for (const { start, end } of tablesIn(path.relative(root, f).split(path.sep).join('/'), src)) if (start >= 0 && end > start) src = src.slice(0, start) + ' '.repeat(end - start) + src.slice(end);
    for (const w of src.match(/[A-Za-z_][\w-]*/g) ?? []) named.add(w);
  }
  const listed = prefixes.map(([p]) => p);
  const prefixOf = (name) => listed.filter((p) => name.startsWith(p) && name !== p).sort((a, b) => b.length - a.length)[0];
  const needed = new Set();
  const dead = [];
  let rules = 0;
  const sheets = [path.join(root, 'web', 'styles.css'), ...walk(path.join(root, 'web', 'css')).filter((f) => f.endsWith('.css')).sort()].filter((f) => fs.existsSync(f));
  for (const f of sheets) {
    const file = path.relative(root, f).split(path.sep).join('/');
    // Comments blanked to spaces, so that every offset keeps its line.
    const css = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
    for (const m of css.matchAll(/([^{};]+)\{/g)) {
      const head = m[1].trim();
      if (head.startsWith('@')) continue;
      const parts = splitList(head);
      if (parts.every((p) => /^(from|to|\d+(\.\d+)?%)$/.test(p))) continue;   // a keyframe
      rules += 1;
      const line = css.slice(0, m.index + m[1].indexOf(head)).split('\n').length;
      for (const selector of parts) {
        const missing = [];
        for (const name of needs(selector)) {
          if (named.has(name)) continue;
          const p = prefixOf(name);
          if (p) needed.add(p);
          else if (!missing.includes(name)) missing.push(name);
        }
        if (missing.length) dead.push({ file, line, selector, missing });
      }
    }
  }
  return {
    dead,
    idle: listed.filter((p) => !needed.has(p)),
    nested: listed.flatMap((p) => listed.filter((q) => q !== p && p.startsWith(q)).map((q) => [p, q])),
    rules,
    sheets: sheets.length,
  };
}
