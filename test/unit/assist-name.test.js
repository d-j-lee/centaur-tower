// The opt-in, independent session that answers a briefing has one name wherever the interface, the terminal or a skill
// speaks of it: 보좌 세션 in Korean, "assisting session" in English. Its run is its run, its draft the assisting session's
// draft. The page's home board stays 브리핑 / Briefing, and what the assisting session writes may still be called a
// briefing. Any other word for it — 보좌 alone, 보조, 도우미, 어시스턴트, 헬퍼, assist, assistant, helper, aide — is caught,
// not just the names it had: only the policy's keys, the state directory's paths and the refusal codes (assist.enabled,
// assist/run.lock, assist_busy) may say "assist", since they are identifiers, not names.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { langKeys, t, setLang } from '../../web/js/i18n.js';
import { jsPieces } from '../../scripts/string-use.js';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Words for the assisting session, or for something like it. */
const CONCEPT = /보좌|보조|도우미|어시스턴트|헬퍼|assist\w*|helper\w*|\baides?\b/gi;
/** Its own name, and identifiers that only contain "assist": a policy key, a path, a refusal code. */
const OWN = /보좌 세션|assisting session|\bassist[./_](?=[\w{])/gi;
/** The words in `text` that call the assisting session (or something like it) anything but its name. */
const otherNames = (text) => text.replace(OWN, ' ').match(CONCEPT) ?? [];

test('any other word for it is caught, not only the names it had; its own name, the briefing and the identifiers pass', () => {
  for (const other of ['브리핑 도우미', 'Briefing helper', "the briefing helper's answer", 'drafted by the assistant', 'assistant draft',
    'an assisting run is going', '보좌의 답', '보조 세션', '어시스턴트', '헬퍼 세션', 'assist session', 'the briefing aide', 'Assisting-run',
    '보좌관', '보좌세션', 'Assistant session', 'Helper', 'assisting agent', 'Assist run lock', 'invalid assist scope']) {
    assert.notDeepEqual(otherNames(other), [], other);
  }
  for (const own of ['보좌 세션', '보좌 세션의 초안', 'The assisting session is off', "the assisting session's draft", 'Assisting sessions', '브리핑',
    '함대 브리핑', 'Fleet briefing', 'set assist.enabled to true', '(assist.maxRunsPerHour)', 'delete assist/run.lock', "code 'assist_busy'",
    'the policy changed (assist.{})']) assert.deepEqual(otherNames(own), [], own);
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

const files = (dir, keep) => {
  const at = path.join(repo, dir);
  return fs.statSync(at).isDirectory()
    ? fs.readdirSync(at).flatMap((name) => (name === 'node_modules' ? [] : files(path.join(dir, name), keep))) : keep(dir) ? [dir] : [];
};

test('the skills, the agents, the hooks and the assisting session\'s own prompts call it the same', () => {
  const texts = [
    ...files('skills', (f) => f.endsWith('SKILL.md')),
    ...files('agents', () => true),
    ...files('hooks', () => true),
    ...files(path.join('src', 'assist', 'prompts'), () => true),
  ];
  assert.ok(texts.some((f) => f.startsWith('skills')) && texts.some((f) => f.startsWith('agents')) && texts.some((f) => f.startsWith('hooks'))
    && texts.some((f) => f.includes('prompts')), texts.join(', '));
  const found = [];
  for (const f of texts) {
    fs.readFileSync(path.join(repo, f), 'utf8').split('\n').forEach((line, i) => {
      for (const what of otherNames(line)) found.push(`${f}:${i + 1}: ${what}`);
    });
  }
  assert.deepEqual(found, []);
});

test('the terminal\'s words call it the same: every sentence a string in bin or src says (help, doctor, refusals, errors)', () => {
  // A string with a space between two words is a sentence a person may read; one word is a value or an identifier (the
  // transcript's 'assistant' role, the route 'assist'). The page's own words are in the string tables, read above.
  const found = [];
  let sentences = 0;
  for (const f of [...files('bin', (p) => /\.m?js$/.test(p)), ...files('src', (p) => /\.m?js$/.test(p))]) {
    const src = fs.readFileSync(path.join(repo, f), 'utf8');
    for (const { at, text } of jsPieces(src).strings) {
      if (!/\p{L}\s+\p{L}/u.test(text)) continue;
      sentences += 1;
      for (const what of otherNames(text)) found.push(`${f}:${src.slice(0, at).split('\n').length}: ${what} · ${text.slice(0, 120)}`);
    }
  }
  assert.ok(sentences > 100, `${sentences} sentences read`);
  assert.deepEqual(found, []);
});
