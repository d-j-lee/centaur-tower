// The deep link that opens Claude Code in a terminal with a prompt filled in (web/js/deeplink.js; D89): a new session
// from a folder and a draft, a closed session again through `/resume <id>`. The person presses Enter; the tower never
// starts claude. Pure: the page and the cockpit build the same link.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformModule } from '../../src/snapshot/bundle.js';
import { DEEP_LINK_MAX_Q, DEEP_LINK_MAX_URL, DEEP_LINK_REFUSALS, deepLinkOf, deepLinkRefusal, resumePrompt, reopenLink } from '../../web/js/deeplink.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PREFIX = 'claude-cli://open?cwd=';

/** The two values a link carries, read back as Claude Code's handler would read its query. */
const readBack = (url) => {
  assert.ok(url.startsWith(PREFIX), url);
  const query = url.slice('claude-cli://open?'.length);
  return Object.fromEntries(query.split('&').map((pair) => { const at = pair.indexOf('='); return [pair.slice(0, at), decodeURIComponent(pair.slice(at + 1))]; }));
};

test('a link is claude-cli://open with the folder and the prompt, each percent-encoded whole', () => {
  const table = [
    // [cwd, q, the encoded query after "cwd="]
    ['/work/app', 'fix it', '%2Fwork%2Fapp&q=fix%20it'],
    ['/work/my app', 'a b', '%2Fwork%2Fmy%20app&q=a%20b'],
    ['/work/app', 'x & y # z ? w % v = u + t', '%2Fwork%2Fapp&q=x%20%26%20y%20%23%20z%20%3F%20w%20%25%20v%20%3D%20u%20%2B%20t'],
    ['/work/app', '첫째 줄\n둘째 줄', '%2Fwork%2Fapp&q=%EC%B2%AB%EC%A7%B8%20%EC%A4%84%0A%EB%91%98%EC%A7%B8%20%EC%A4%84'],
    ['/work/app', 'a\r\nb\rc', '%2Fwork%2Fapp&q=a%0Ab%0Ac'],
    ['/work/app', "it's (done)! *now*", '%2Fwork%2Fapp&q=it%27s%20%28done%29%21%20%2Anow%2A'],
    ['/work/app', '🚀 ok', '%2Fwork%2Fapp&q=%F0%9F%9A%80%20ok'],
    ['/home/사용자/프로젝트 #1', 'go', '%2Fhome%2F%EC%82%AC%EC%9A%A9%EC%9E%90%2F%ED%94%84%EB%A1%9C%EC%A0%9D%ED%8A%B8%20%231&q=go'],
    ['C:\\Users\\dj\\my app', 'go', 'C%3A%5CUsers%5Cdj%5Cmy%20app&q=go'],
    ['D:/repos/app', 'go', 'D%3A%2Frepos%2Fapp&q=go'],
  ];
  for (const [cwd, q, query] of table) {
    const got = deepLinkOf({ cwd, q });
    assert.deepEqual(got, { url: PREFIX + query }, JSON.stringify([cwd, q]));
    assert.equal(deepLinkRefusal({ cwd, q }), null);
    // Nothing the URL itself reads (& # ? % = + space quote) is left bare in a value, and the handler gets the words back as written.
    const [cwdPart, qPart] = got.url.slice(PREFIX.length).split('&q=');
    for (const part of [cwdPart, qPart]) assert.match(part, /^(?:[A-Za-z0-9._~-]|%[0-9A-F]{2})+$/, got.url);
    assert.deepEqual(readBack(got.url), { cwd, q: q.replace(/\r\n?/g, '\n') });
  }
});

test('the folder must be an absolute local path, plainly written (deep-links.md)', () => {
  const table = [
    // [cwd, refusal]
    ['work/app', 'cwd_relative'],
    ['./app', 'cwd_relative'],
    ['~/app', 'cwd_relative'],
    ['C:app', 'cwd_relative'],
    ['', 'cwd_relative'],
    [null, 'cwd_relative'],
    [42, 'cwd_relative'],
    ['\\\\srv\\share\\app', 'cwd_unc'],
    ['//srv/share/app', 'cwd_unc'],
    ['\\\\?\\C:\\app', 'cwd_unc'],
    ['/a/../b', 'cwd_dotdot'],
    ['C:\\a\\..\\b', 'cwd_dotdot'],
    ['/a/..', 'cwd_dotdot'],
    ['/work/app\u202Egnp.exe', 'cwd_hidden'],
    ['/work/a\u200Bpp', 'cwd_hidden'],
    ['/work/app\u2066', 'cwd_hidden'],
    ['/work/\uFEFFapp', 'cwd_hidden'],
    ['/work/app\n', 'cwd_hidden'],
    ['/work/a\tpp', 'cwd_hidden'],
    ['/work/a\u0085pp', 'cwd_hidden'],
    ['/work/a\u0000pp', 'cwd_hidden'],
    // Every invisible format character and every bidirectional mark, not only the ones a list names: the Arabic
    // letter mark (the third bidi mark), word joiners and invisible operators, the soft hyphen, the Mongolian vowel
    // separator, the line and paragraph separators, the tag characters, the interlinear annotation marks.
    ['/work/app؜', 'cwd_hidden'],
    ['/work/a⁠pp', 'cwd_hidden'],
    ['/work/a⁡pp', 'cwd_hidden'],
    ['/work/a⁤pp', 'cwd_hidden'],
    ['/work/a­pp', 'cwd_hidden'],
    ['/work/a᠎pp', 'cwd_hidden'],
    ['/work/a pp', 'cwd_hidden'],
    ['/work/a pp', 'cwd_hidden'],
    ['/work/a\u{E0041}pp', 'cwd_hidden'],
    ['/work/a￹pp', 'cwd_hidden'],
    // Half a surrogate pair is no character at all: it cannot be written as UTF-8, so it cannot be a path in a link.
    ['/work/a\uD800pp', 'cwd_hidden'],
    ['/work/a\uDC00pp', 'cwd_hidden'],
    ['/work/app\uD83D', 'cwd_hidden'],
  ];
  for (const [cwd, why] of table) {
    assert.equal(deepLinkRefusal({ cwd, q: 'go' }), why, JSON.stringify(cwd));
    assert.deepEqual(deepLinkOf({ cwd, q: 'go' }), { error: why }, JSON.stringify(cwd));
  }
  // Allowed: dots that are not "..", a drive path either way round, and letters of any script — a whole surrogate
  // pair among them.
  for (const cwd of ['/work/.hidden/app', '/work/a..b', '/', 'C:\\', 'c:/x', '/작업/앱', '/work/🚀', '/work/كتاب']) assert.equal(deepLinkRefusal({ cwd, q: 'go' }), null, cwd);
});

test('half a surrogate pair is refused or replaced, never thrown: transcript text is untrusted (CLAUDE.md rule 8)', () => {
  // In the folder it is a refusal (above); in the prompt it becomes U+FFFD, as any UTF-8 encoder writes it, and the
  // person sees it in the prompt before pressing Enter.
  for (const q of ['a\uD800b', 'a\uDC00b', 'ab\uD83D', '\uDE80ab']) {
    assert.doesNotThrow(() => deepLinkOf({ cwd: '/w', q }), JSON.stringify(q));
    const got = deepLinkOf({ cwd: '/w', q });
    assert.ok(got.url, JSON.stringify(q));
    assert.equal(readBack(got.url).q, q.replace(/[\uD800-\uDFFF]/g, '\uFFFD'), JSON.stringify(q));
    assert.equal(deepLinkRefusal({ cwd: '/w', q }), null);
  }
  assert.deepEqual(deepLinkOf({ cwd: '/w', q: 'a\uD800b' }), { url: `${PREFIX}%2Fw&q=a%EF%BF%BDb` });
  // A whole pair stays as it is.
  assert.deepEqual(deepLinkOf({ cwd: '/w', q: '\uD83D\uDE80' }), { url: `${PREFIX}%2Fw&q=%F0%9F%9A%80` });
  assert.deepEqual(deepLinkOf({ cwd: '/w/\uD800', q: 'go' }), { error: 'cwd_hidden' });
  assert.equal(deepLinkRefusal({ cwd: '/w/\uD800', q: 'go' }), 'cwd_hidden');
  assert.deepEqual(reopenLink({ cwd: '/w/\uD800', id: 'abc' }), { error: 'cwd_hidden' });
});

test('the prompt: something to say, at most 5,000 characters as Claude Code takes it, and a link short enough to open', () => {
  assert.equal(DEEP_LINK_MAX_Q, 5000);
  assert.equal(deepLinkRefusal({ cwd: '/w', q: '' }), 'q_empty');
  assert.equal(deepLinkRefusal({ cwd: '/w', q: ' \r\n\t ' }), 'q_empty');
  assert.equal(deepLinkRefusal({ cwd: '/w', q: null }), 'q_empty');
  // The 5,000 is Claude Code's, counted before the link is built: 5,000 is not over it (the link's own cap below
  // refuses it), 5,001 is, and says by how much.
  assert.equal(deepLinkRefusal({ cwd: '/w', q: 'a'.repeat(5000) }), 'q_url_too_long', '5,000 is not over Claude Code\'s count');
  assert.deepEqual(deepLinkOf({ cwd: '/w', q: 'a'.repeat(5001) }), { error: 'q_too_long', over: 1 }, '5,001 is');
  assert.equal(deepLinkRefusal({ cwd: '/w', q: `${'a'.repeat(4999)}\r\n` }), 'q_url_too_long', 'a CRLF counts as the one character it becomes');
  assert.deepEqual(deepLinkOf({ cwd: '/w', q: `${'a'.repeat(5000)}\r\n` }), { error: 'q_too_long', over: 1 });

  // The encoded link has its own cap, under the shortest limit a click passes through: Chromium-based browsers on
  // Windows drop an external-protocol link longer than 2,048 characters with its two quotes, saying nothing — the
  // silent failure the truth review asked the cap to prevent. Percent-encoded, a Korean character is nine characters
  // of URL, so Korean text far inside the 5,000 is refused here, with a word the screen can say.
  assert.ok(DEEP_LINK_MAX_URL + 2 <= 2_048, `${DEEP_LINK_MAX_URL}`);
  assert.deepEqual(deepLinkOf({ cwd: '/work/app', q: '가'.repeat(4000) }), { error: 'q_url_too_long' });
  // The cap is on the whole link: the longest Korean prompt that fits, and one character more.
  const fixed = `${PREFIX}%2Fwork%2Fapp&q=`.length;
  const fits = Math.floor((DEEP_LINK_MAX_URL - fixed) / 9);
  assert.ok(fits >= 200, `${fits} Korean characters fit`);
  assert.equal(deepLinkOf({ cwd: '/work/app', q: '가'.repeat(fits) }).url.length <= DEEP_LINK_MAX_URL, true);
  assert.deepEqual(deepLinkOf({ cwd: '/work/app', q: '가'.repeat(fits + 1) }), { error: 'q_url_too_long' });
  // The same for plain letters, which are one character each, and a long folder takes its share.
  const ascii = DEEP_LINK_MAX_URL - fixed;
  assert.equal(deepLinkOf({ cwd: '/work/app', q: 'a'.repeat(ascii) }).url.length, DEEP_LINK_MAX_URL);
  assert.deepEqual(deepLinkOf({ cwd: '/work/app', q: 'a'.repeat(ascii + 1) }), { error: 'q_url_too_long' });
  assert.deepEqual(deepLinkOf({ cwd: `/work/${'폴더'.repeat(120)}`, q: 'go' }), { error: 'q_url_too_long' });
  // A thousand characters of English with its spaces fit, as does reopening a session from a long Korean folder.
  assert.ok(deepLinkOf({ cwd: '/work/app', q: 'fix it '.repeat(143) }).url);
  assert.ok(reopenLink({ cwd: `/home/사용자/${'프로젝트'.repeat(20)}`, id: '11111111-aaaa-4bbb-8ccc-000000000001' }).url);
});

test('every refusal is a listed word, so the screen maps each to its words explicitly (C7)', () => {
  assert.deepEqual([...DEEP_LINK_REFUSALS].sort(), ['cwd_dotdot', 'cwd_hidden', 'cwd_relative', 'cwd_unc', 'id_bad', 'q_empty', 'q_too_long', 'q_url_too_long']);
});

test('reopening a closed session: the prompt is /resume <id> in the session\'s folder', () => {
  assert.equal(resumePrompt('11111111-aaaa-4bbb-8ccc-000000000001'), '/resume 11111111-aaaa-4bbb-8ccc-000000000001');
  const got = reopenLink({ cwd: '/work/app', id: '11111111-aaaa-4bbb-8ccc-000000000001' });
  assert.deepEqual(got, { url: `${PREFIX}%2Fwork%2Fapp&q=%2Fresume%2011111111-aaaa-4bbb-8ccc-000000000001` });
  // An id the tower would not have handed out (isSafeId) is not put in a command line.
  for (const id of ['', 'a b', '../x', '-x', 'a;b', 'a\nb', null, 'x'.repeat(129)]) assert.deepEqual(reopenLink({ cwd: '/work/app', id }), { error: 'id_bad' }, JSON.stringify(id));
  assert.deepEqual(reopenLink({ cwd: 'app', id: 'abc' }), { error: 'cwd_relative' });
});

test('the module is pure and in the forms the snapshot bundler takes (CLAUDE.md rule 9)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'web/js/deeplink.js'), 'utf8');
  assert.doesNotThrow(() => transformModule(src, './deeplink.js', (s) => s));
  assert.doesNotMatch(src, /^import /m, 'it imports nothing');
  assert.doesNotMatch(src, /\b(?:window|document|navigator|location|fetch|localStorage)\b/, 'and touches no browser state');
});
