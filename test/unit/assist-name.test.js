// The opt-in, independent session that answers a briefing has one name wherever the interface or a skill speaks of it:
// 보좌 세션 in Korean, "assisting session" in English. Its run is its run, its draft the assisting session's draft. The
// page's home board stays 브리핑 / Briefing, and what the assisting session writes may still be called a briefing; the
// session itself is never a helper, an assistant, or a briefing helper.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { langKeys, t, setLang } from '../../web/js/i18n.js';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The names the assisting session has had besides its own, each with what it is. */
const OTHER_NAMES = [
  [/도우미/, '도우미 (a helper)'],
  [/보좌(?! 세션)/, '보좌 without 세션'],
  [/\bhelper\b/i, 'helper'],
  [/\bassistant\b/i, 'assistant'],
  [/\bassisting (?!session\b)[a-z]+/i, '"assisting" before a word other than session'],
];
const otherNames = (text) => OTHER_NAMES.filter(([re]) => re.test(text)).map(([, what]) => what);

test('the names it may not take are the ones it had, and its own name and the briefing pass', () => {
  for (const old of ['브리핑 도우미', 'Briefing helper', "the briefing helper's answer", 'drafted by the assistant', 'assistant draft',
    'an assisting run is going', '보좌의 답']) assert.notDeepEqual(otherNames(old), [], old);
  for (const own of ['보좌 세션', '보좌 세션의 초안', 'The assisting session is off', "the assisting session's draft", '브리핑', '함대 브리핑',
    'Fleet briefing', 'assist.enabled']) assert.deepEqual(otherNames(own), [], own);
});

test('every interface string calls the assisting session 보좌 세션 or "assisting session"', () => {
  const found = [];
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      for (const k of langKeys()[lang]) for (const what of otherNames(t(k))) found.push(`${lang} ${k}: ${what} · ${t(k)}`);
    }
  } finally { setLang('ko'); }
  assert.deepEqual(found, []);
});

test('the skills and the assisting session\'s own prompts call it the same', () => {
  const skills = fs.readdirSync(path.join(repo, 'skills')).map((d) => path.join('skills', d, 'SKILL.md')).filter((f) => fs.existsSync(path.join(repo, f)));
  const prompts = fs.readdirSync(path.join(repo, 'src', 'assist', 'prompts')).map((f) => path.join('src', 'assist', 'prompts', f));
  assert.ok(skills.length > 0 && prompts.length > 0);
  const found = [];
  for (const f of [...skills, ...prompts]) {
    fs.readFileSync(path.join(repo, f), 'utf8').split('\n').forEach((line, i) => {
      for (const what of otherNames(line)) found.push(`${f}:${i + 1}: ${what}`);
    });
  }
  assert.deepEqual(found, []);
});
