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
    // The folder is encoded as strictly as the prompt: !'()* too, which encodeURIComponent leaves bare.
    ["/work/it's (copy)! *1*", 'go', '%2Fwork%2Fit%27s%20%28copy%29%21%20%2A1%2A&q=go'],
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
    ['/work/app\u061C', 'cwd_hidden'],
    ['/work/a\u2060pp', 'cwd_hidden'],
    ['/work/a\u2061pp', 'cwd_hidden'],
    ['/work/a\u2064pp', 'cwd_hidden'],
    ['/work/a\u00ADpp', 'cwd_hidden'],
    ['/work/a\u180Epp', 'cwd_hidden'],
    ['/work/a\u2028pp', 'cwd_hidden'],
    ['/work/a\u2029pp', 'cwd_hidden'],
    ['/work/a\u{E0041}pp', 'cwd_hidden'],
    ['/work/a\uFFF9pp', 'cwd_hidden'],
    // Every default-ignorable character too, which a font draws as nothing whatever its category: the Hangul fillers
    // (a blank well known in Korean text), the combining grapheme joiner, the Mongolian free variation selectors, the
    // variation selectors — U+FE0F among them, so a folder named with the red heart emoji (U+2764 U+FE0F) is refused, as
    // one with a ZWJ sequence already was.
    ['/work/a\u3164pp', 'cwd_hidden'],
    ['/work/a\u115Fpp', 'cwd_hidden'],
    ['/work/a\u1160pp', 'cwd_hidden'],
    ['/work/a\uFFA0pp', 'cwd_hidden'],
    ['/work/a\u034Fpp', 'cwd_hidden'],
    ['/work/a\u180Bpp', 'cwd_hidden'],
    ['/work/a\uFE0Fpp', 'cwd_hidden'],
    ['/work/a\u{E0100}pp', 'cwd_hidden'],
    ['/work/\u2764\uFE0F', 'cwd_hidden'],
    ['/work/\u{1F468}\u200D\u{1F4BB}', 'cwd_hidden'],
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
  for (const cwd of ['/work/.hidden/app', '/work/a..b', '/', 'C:\\', 'c:/x', '/작업/앱', '/work/🚀', '/work/كتاب', '/work/\u2764', '/work/한글 폴더']) assert.equal(deepLinkRefusal({ cwd, q: 'go' }), null, cwd);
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

test('the prompt: something to say, at most 5,000 characters as Claude Code takes it', () => {
  assert.equal(DEEP_LINK_MAX_Q, 5000);
  assert.equal(deepLinkRefusal({ cwd: '/w', q: '' }), 'q_empty');
  assert.equal(deepLinkRefusal({ cwd: '/w', q: ' \r\n\t ' }), 'q_empty');
  assert.equal(deepLinkRefusal({ cwd: '/w', q: null }), 'q_empty');
  // While the link's own cap (below) is under the 5,000, a prompt that fits the link fits Claude Code too: an encoded
  // character is never shorter than its UTF-16 length. So q_too_long never binds now, and a prompt past 5,000 is
  // refused as too long a link, with what to cut for it to fit. Raise the cap past 5,000 and q_too_long binds again:
  // this line fails first, so that its own rows are written then.
  assert.ok(DEEP_LINK_MAX_URL < DEEP_LINK_MAX_Q, `${DEEP_LINK_MAX_URL}`);
  const room = DEEP_LINK_MAX_URL - `${PREFIX}%2Fw&q=`.length;
  assert.deepEqual(deepLinkOf({ cwd: '/w', q: 'a'.repeat(5001) }), { error: 'q_url_too_long', over: 5001 - room });
  assert.deepEqual(deepLinkOf({ cwd: '/w', q: `${'a'.repeat(5000)}\r\n` }), { error: 'q_url_too_long', over: 5001 - room }, 'a CRLF counts as the one character it becomes');
});

/** The prompt with its last `n` characters (code points) cut, as the person cuts them from the end. */
const cutEnd = (q, n) => { const chars = [...q.replace(/\r\n?/g, '\n')]; return chars.slice(0, chars.length - n).join(''); };

test('a link too long because of the prompt says how many characters to cut from its end, exactly (q_url_too_long)', () => {
  // The cap is under the shortest limit a click passes through: Chromium-based browsers on Windows drop an
  // external-protocol link longer than 2,048 characters with its two quotes, saying nothing — the silent failure the
  // truth review asked the cap to prevent. Percent-encoded, a Korean character is nine characters of URL.
  assert.ok(DEEP_LINK_MAX_URL + 2 <= 2_048, `${DEEP_LINK_MAX_URL}`);
  const fixed = `${PREFIX}%2Fwork%2Fapp&q=`.length;
  const room = DEEP_LINK_MAX_URL - fixed;
  // Plain letters are one character of URL each, Korean nine: the longest that fit, and one more.
  assert.equal(deepLinkOf({ cwd: '/work/app', q: 'a'.repeat(room) }).url.length, DEEP_LINK_MAX_URL);
  assert.deepEqual(deepLinkOf({ cwd: '/work/app', q: 'a'.repeat(room + 1) }), { error: 'q_url_too_long', over: 1 });
  const fits = Math.floor(room / 9);
  assert.ok(fits >= 200, `${fits} Korean characters fit`);
  assert.ok(deepLinkOf({ cwd: '/work/app', q: '가'.repeat(fits) }).url.length <= DEEP_LINK_MAX_URL);
  assert.deepEqual(deepLinkOf({ cwd: '/work/app', q: '가'.repeat(fits + 1) }), { error: 'q_url_too_long', over: 1 });
  assert.deepEqual(deepLinkOf({ cwd: '/work/app', q: '가'.repeat(4000) }), { error: 'q_url_too_long', over: 4000 - fits });
  assert.deepEqual(deepLinkOf({ cwd: '/work/app', q: 'a'.repeat(5000) }), { error: 'q_url_too_long', over: 5000 - room });
  // !'()* are three characters of URL each, as the link escapes them, not the one encodeURIComponent would leave.
  assert.deepEqual(deepLinkOf({ cwd: '/work/app', q: '('.repeat(1000) }), { error: 'q_url_too_long', over: 1000 - Math.floor(room / 3) });
  // Cutting `over` characters from the end makes it fit, and one fewer does not — whatever the characters cost: letters,
  // Korean, an emoji (twelve characters of URL, two UTF-16 units), what the URL must escape, !'()* (three each, though
  // encodeURIComponent leaves them), line ends, and folders long and short.
  const table = [
    ['/work/app', '가'.repeat(4000)],
    ['/work/app', 'ab가나🚀%&#? '.repeat(300)],
    ['/work/app', "don't (ever)! *now* ".repeat(200)],
    ['/work/app', `${'a'.repeat(1900)}${'가'.repeat(50)}`],
    ['/work/app', `${'가'.repeat(150)}${'a'.repeat(1000)}`],
    ['/work/app', '🚀'.repeat(400)],
    ['/work/app', '줄 하나\r\n'.repeat(200)],
    ['/work/app', 'fix the failing test, then run it again. '.repeat(60)],
    [`/home/사용자/${'프로젝트'.repeat(40)}`, '테스트를 돌리고 결과를 알려줘. '.repeat(10)],
    [`/${'a'.repeat(1900)}`, 'abc가나다'.repeat(20)],
    ['C:\\Users\\dj\\my app', '\uD800 half a pair, '.repeat(200)],
  ];
  for (const [cwd, q] of table) {
    const got = deepLinkOf({ cwd, q });
    const what = JSON.stringify([cwd.slice(0, 20), q.slice(0, 20), q.length]);
    assert.equal(got.error, 'q_url_too_long', what);
    assert.ok(Number.isInteger(got.over) && got.over >= 1, what);
    const cut = deepLinkOf({ cwd, q: cutEnd(q, got.over) });
    assert.ok(cut.url && cut.url.length <= DEEP_LINK_MAX_URL, `${what}: cutting ${got.over} fits`);
    assert.deepEqual(deepLinkOf({ cwd, q: cutEnd(q, got.over - 1) }), { error: 'q_url_too_long', over: 1 }, `${what}: one fewer does not`);
  }
  // When no start of the prompt with something in it fits what the folder leaves, no count from the end is true: it
  // says too long, and not by how much.
  const tight = `/${'a'.repeat(DEEP_LINK_MAX_URL - `${PREFIX}%2F&q=`.length - 5)}`;   // leaves five characters of URL
  assert.ok(deepLinkOf({ cwd: tight, q: 'abcde' }).url);
  assert.deepEqual(deepLinkOf({ cwd: tight, q: '가나다' }), { error: 'q_url_too_long' }, 'its first character alone is nine');
  assert.deepEqual(deepLinkOf({ cwd: tight, q: '  가' }), { error: 'q_url_too_long' }, 'what fits is blank');
  assert.deepEqual(deepLinkOf({ cwd: tight, q: 'ab가' }), { error: 'q_url_too_long', over: 1 });
  assert.ok(deepLinkOf({ cwd: tight, q: 'ab' }).url);
});

test('a folder that leaves no room for a prompt is the folder\'s problem, whatever the prompt (cwd_too_long)', () => {
  const base = `${PREFIX}%2F&q=`.length;
  const roomFor = (n) => `/${'a'.repeat(DEEP_LINK_MAX_URL - base - n)}`;
  // Room for one character: a one-letter prompt makes a link of exactly the cap.
  assert.equal(deepLinkOf({ cwd: roomFor(1), q: 'a' }).url.length, DEEP_LINK_MAX_URL);
  assert.deepEqual(deepLinkOf({ cwd: roomFor(1), q: 'ab' }), { error: 'q_url_too_long', over: 1 });
  // No room at all, or less than none: refused before the prompt is looked at, an empty one included.
  for (const cwd of [roomFor(0), roomFor(-1), `/work/${'폴더'.repeat(120)}`, `C:\\${'긴 폴더 이름 '.repeat(60)}`]) {
    for (const q of ['go', '', 'a'.repeat(6000)]) {
      assert.deepEqual(deepLinkOf({ cwd, q }), { error: 'cwd_too_long' }, JSON.stringify([cwd.slice(0, 12), q.slice(0, 4)]));
      assert.equal(deepLinkRefusal({ cwd, q }), 'cwd_too_long');
    }
  }
  // The folder's other refusals come first: they say what is wrong with it more plainly.
  assert.deepEqual(deepLinkOf({ cwd: `work/${'a'.repeat(3000)}`, q: 'go' }), { error: 'cwd_relative' });
  assert.deepEqual(deepLinkOf({ cwd: `/${'a'.repeat(3000)}\u200B`, q: 'go' }), { error: 'cwd_hidden' });
});

test('every refusal is a listed word, so the screen maps each to its words explicitly (C7)', () => {
  assert.deepEqual([...DEEP_LINK_REFUSALS].sort(), ['cwd_dotdot', 'cwd_hidden', 'cwd_relative', 'cwd_too_long', 'cwd_unc', 'id_bad', 'q_empty', 'q_too_long', 'q_url_too_long']);
});

test('reopening a closed session: the prompt is /resume <id> in the session\'s folder', () => {
  assert.equal(resumePrompt('11111111-aaaa-4bbb-8ccc-000000000001'), '/resume 11111111-aaaa-4bbb-8ccc-000000000001');
  const got = reopenLink({ cwd: '/work/app', id: '11111111-aaaa-4bbb-8ccc-000000000001' });
  assert.deepEqual(got, { url: `${PREFIX}%2Fwork%2Fapp&q=%2Fresume%2011111111-aaaa-4bbb-8ccc-000000000001` });
  // An id the tower would not have handed out (isSafeId) is not put in a command line.
  for (const id of ['', 'a b', '../x', '-x', 'a;b', 'a\nb', null, 'x'.repeat(129)]) assert.deepEqual(reopenLink({ cwd: '/work/app', id }), { error: 'id_bad' }, JSON.stringify(id));
  assert.deepEqual(reopenLink({ cwd: 'app', id: 'abc' }), { error: 'cwd_relative' });
  // A long Korean folder still fits.
  assert.ok(reopenLink({ cwd: `/home/사용자/${'프로젝트'.repeat(20)}`, id: '11111111-aaaa-4bbb-8ccc-000000000001' }).url);
});

test('reopening: a link too long is always the folder\'s — the prompt is the tower\'s, and nobody can cut it (cwd_too_long)', () => {
  const id = '11111111-aaaa-4bbb-8ccc-000000000001';
  const resumeLen = encodeURIComponent(resumePrompt(id)).length;
  const base = `${PREFIX}%2F&q=`.length;
  const roomFor = (n) => `/${'a'.repeat(DEEP_LINK_MAX_URL - base - n)}`;
  assert.equal(reopenLink({ cwd: roomFor(resumeLen), id }).url.length, DEEP_LINK_MAX_URL, 'exactly the cap');
  assert.ok(reopenLink({ cwd: `/work/${'폴더'.repeat(106)}`, id }).url, 'a folder of 212 Korean characters still fits');
  // The folder leaves room for some prompt, but not for /resume <id>: still the folder, never a count of characters.
  for (const cwd of [roomFor(resumeLen - 1), roomFor(10), roomFor(0), `/work/${'폴더'.repeat(120)}`, `/work/${'폴더'.repeat(107)}`]) {
    assert.deepEqual(reopenLink({ cwd, id }), { error: 'cwd_too_long' }, cwd.slice(0, 16));
  }
});

test('the module is pure and in the forms the snapshot bundler takes (CLAUDE.md rule 9)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'web/js/deeplink.js'), 'utf8');
  assert.doesNotThrow(() => transformModule(src, './deeplink.js', (s) => s));
  assert.doesNotMatch(src, /^import /m, 'it imports nothing');
  assert.doesNotMatch(src, /\b(?:window|document|navigator|location|fetch|localStorage)\b/, 'and touches no browser state');
});

// ── whether a terminal link is drawn at all: one predicate for the page and the cockpit (D89, lesson 7) ──
const { LAUNCH_WHY, LAUNCH_WORDS, REFUSAL_WORDS, launchWhy, systemOf } = await import('../../web/js/deeplink.js');

/** The tower's health as P9a gives it (I4, assumed until it merges): loopback, its system, the handler, the policy. */
const LAUNCH = { local: true, platform: 'linux', handler: 'registered', off: false };
const CLOSED = { status: { state: 'your_turn', reason: 'turn_done' }, alive: false, headless: false, entrypoint: 'cli', hooked: true };
const viewer = { sameComputer: true, platform: 'linux' };

test('launchWhy: a link only where the tower says it may launch, the viewer said "same computer", and the session is closed', () => {
  assert.equal(launchWhy(LAUNCH, { ...viewer, session: CLOSED }), null, 'a closed session on the tower\'s own computer: a link');
  assert.equal(launchWhy(LAUNCH, viewer), null, 'a new session (the pool): no session to ask about');
  const rows = [
    ['no launch in the health (a snapshot, an older tower)', undefined, viewer, CLOSED, 'none'],
    ['null launch', null, viewer, CLOSED, 'none'],
    ['the policy is off', { ...LAUNCH, off: true }, viewer, CLOSED, 'off'],
    ['the policy is off, the switch off too: the policy says it', { ...LAUNCH, off: true }, { platform: 'linux' }, CLOSED, 'off'],
    ['the viewer did not turn the switch on (off by default)', LAUNCH, { platform: 'linux' }, CLOSED, 'switch'],
    ['the switch is something else than true', LAUNCH, { sameComputer: 'yes', platform: 'linux' }, CLOSED, 'switch'],
    ['not a loopback request', { ...LAUNCH, local: false }, viewer, CLOSED, 'remote'],
    ['local not said', { ...LAUNCH, local: undefined }, viewer, CLOSED, 'remote'],
    ['a Windows browser and a Linux tower (WSL, a container): another computer', LAUNCH, { sameComputer: true, platform: 'win32' }, CLOSED, 'remote'],
    ['a browser whose system is not known: the switch decides', LAUNCH, { sameComputer: true, platform: null }, CLOSED, null],
    ['a tower whose system is not said: the switch decides', { ...LAUNCH, platform: undefined }, { sameComputer: true, platform: 'darwin' }, CLOSED, null],
    ['headless', LAUNCH, viewer, { ...CLOSED, headless: true }, 'headless'],
    ['opened in the Claude app', LAUNCH, viewer, { ...CLOSED, entrypoint: 'remote' }, 'app'],
    ['its process lives: type in its terminal', LAUNCH, viewer, { ...CLOSED, alive: true }, 'open'],
    ['not known whether it lives: no link', LAUNCH, viewer, { ...CLOSED, alive: null }, 'open'],
    ['an older tower\'s row with live only, true', LAUNCH, viewer, { ...CLOSED, alive: undefined, live: true }, 'open'],
    ['an older tower\'s row with live only, false: not known', LAUNCH, viewer, { ...CLOSED, alive: undefined, live: false }, 'open'],
    ['the handler is not registered on the tower\'s computer', { ...LAUNCH, handler: 'missing' }, viewer, CLOSED, 'missing'],
    ['the handler was turned off', { ...LAUNCH, handler: 'disabled' }, viewer, CLOSED, 'disabled'],
    ['the handler not known (reg.exe failed): a link, said with doubt', { ...LAUNCH, handler: 'unknown' }, viewer, CLOSED, null],
    ['a live session with no handler: open first — no words about a handler no link needs', { ...LAUNCH, handler: 'missing' }, viewer, { ...CLOSED, alive: true }, 'open'],
  ];
  for (const [name, launch, who, session, want] of rows) assert.equal(launchWhy(launch, { ...who, session }), want, name);
  for (const [, launch, who, session] of rows) assert.ok([null, ...LAUNCH_WHY].includes(launchWhy(launch, { ...who, session })));
});

test('launchWhy: every reason is a listed word; the ones the screen says have their words by an explicit map, the rest draw nothing (D80)', () => {
  assert.deepEqual([...LAUNCH_WHY].sort(), ['app', 'disabled', 'headless', 'missing', 'none', 'off', 'open', 'remote', 'switch']);
  assert.deepEqual(Object.keys(LAUNCH_WORDS).sort(), ['app', 'disabled', 'headless', 'missing', 'off', 'remote']);
  for (const key of Object.values(LAUNCH_WORDS)) assert.match(key, /^launch\.why\.[a-z]+$/);
  // Every refusal of a link has its words, named whole (no key is built from the word: C7).
  assert.deepEqual(Object.keys(REFUSAL_WORDS).sort(), [...DEEP_LINK_REFUSALS].sort());
  for (const key of Object.values(REFUSAL_WORDS)) assert.match(key, /^launch\.[a-z]+(?:\.[a-z]+)?$/);
});

test('systemOf: the browser\'s system as the tower names its own (os.platform), or null when it cannot be told', () => {
  const rows = [
    [{ userAgentData: { platform: 'Windows' } }, 'win32'], [{ userAgentData: { platform: 'macOS' } }, 'darwin'], [{ userAgentData: { platform: 'Linux' } }, 'linux'],
    [{ platform: 'Win32' }, 'win32'], [{ platform: 'MacIntel' }, 'darwin'], [{ platform: 'Linux x86_64' }, 'linux'],
    [{ userAgentData: { platform: '' }, platform: 'Win32' }, 'win32'],
    [{ platform: 'iPhone' }, null], [{ platform: '' }, null], [{}, null], [null, null], [undefined, null],
  ];
  for (const [agent, want] of rows) assert.equal(systemOf(agent), want, JSON.stringify(agent));
});
