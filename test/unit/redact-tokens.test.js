// Tokens that say by their first characters what they are, written bare in a text with no name in front of them: each
// goes whole, wherever a token may start (D20), and what only looks like such a head stays as written.
import test from 'node:test';
import assert from 'node:assert/strict';
import { growth } from '../helpers.js';
import { redact, redactDeep, MASK } from '../../src/core/redact.js';

// Token-shaped fixtures are assembled from pieces, so that this file holds no contiguous token.
const glue = (...parts) => parts.join('');
const MIXED = 'Qx7Jk2Vw9Zp4Bq8Lm3Rt6Yn5Hd1Gf0Sc';
const of = (chars, n) => chars.repeat(Math.ceil(n / chars.length)).slice(0, n);
const mixed = (n) => of(MIXED, n);
const hex = (n) => of('3f9a07c4e1b85d26', n);
const upper = (n) => of('Q7JK2VWZ4BXLM3RT', n);

/** One made-up token of each shape, as its issuer writes it. */
const TOKENS = {
  'Google access token': glue('ya', '29.', mixed(120)),
  'Google access token of a service account': glue('ya', '29.c.', mixed(90)),
  'Google access token in parts': glue('ya', '29.', mixed(40), '.', mixed(30), '.', mixed(8)),
  'Google refresh token': glue('1/', '/0', mixed(100)),
  'Google client secret': glue('GOC', 'SPX-', mixed(28)),
  'PyPI': glue('py', 'pi-AgE', 'IcHlwaS5vcmc', mixed(150)),
  'TestPyPI': glue('py', 'pi-AgE', 'NdGVzdC5weXBpLm9yZw', mixed(150)),
  'Groq': glue('gs', 'k_', mixed(52)),
  'xAI': glue('xa', 'i-', mixed(80)),
  'Perplexity': glue('pp', 'lx-', mixed(48)),
  'Replicate': glue('r', '8_', mixed(37)),
  'Docker, a person\'s': glue('dck', 'r_pat_', mixed(27)),
  'Docker, an organization\'s': glue('dck', 'r_oat_', mixed(32)),
  'Databricks': glue('da', 'pi', hex(32)),
  'Databricks, numbered': glue('da', 'pi', hex(32), '-2'),
  'Vault service token': glue('hv', 's.', mixed(95)),
  'Vault service token, short': glue('hv', 's.', mixed(24)),
  'Vault batch token': glue('hv', 'b.', mixed(140)),
  'Vault recovery token': glue('hv', 'r.', mixed(28)),
  'Notion': glue('nt', 'n_', '12345678901', mixed(35)),
  'Atlassian': glue('ATA', 'TT3', 'xFfGF0', mixed(170), '=', upper(8)),
  'Figma': glue('fi', 'gd_', mixed(20), '-_', mixed(18)),
  'Sentry, an organization\'s': glue('sn', 'trys_', 'eyJpYXQiOjE3', mixed(90), '==_', mixed(43)),
  'Sentry, with a sign early in it': glue('sn', 'trys_', 'eyJpYX+/QiOjE3', mixed(90)),
  'Sentry, a person\'s': glue('sn', 'tryu_', hex(64)),
  'Linear': glue('li', 'n_api_', mixed(40)),
  'Shopify': glue('sh', 'pat_', hex(32)),
  'Shopify, a custom app\'s': glue('sh', 'pca_', hex(32)),
  'Shopify, a private app\'s': glue('sh', 'ppa_', hex(32)),
  'Shopify, an app\'s shared secret': glue('sh', 'pss_', hex(32)),
  'Square access token': glue('sq', '0atp-', mixed(22)),
  'Square application secret': glue('sq', '0csp-', mixed(43)),
  'Grafana': glue('gl', 'sa_', mixed(32), '_', hex(8)),
  'Supabase': glue('sb', 'p_', hex(40)),
  'Vercel, a person\'s': glue('vc', 'p_', mixed(56)),
  'Vercel, an API key': glue('vc', 'k_', mixed(56)),
  'Vercel, an integration\'s': glue('vc', 'i_', mixed(56)),
  'Vercel, an app\'s access token': glue('vc', 'a_', mixed(56)),
  'Vercel, an app\'s refresh token': glue('vc', 'r_', mixed(56)),
  'Doppler, a person\'s': glue('dp', '.pt.', mixed(43)),
  'Doppler, a service\'s': glue('dp', '.st.dev_backend.', mixed(43)),
  'New Relic': glue('NR', 'AK-', upper(27)),
  'Telegram bot': glue('48395', '74813:A', 'A', mixed(33)),
  'age secret key': glue('AGE-SEC', 'RET-KEY-1', upper(58)),
  'age secret key, post-quantum': glue('AGE-SEC', 'RET-KEY-PQ-1', upper(58)),
  'AWS temporary key id': glue('AS', 'IA', upper(16)),
  'Slack app': glue('xa', 'pp-1-', 'A012ABCD3EF-', '1234567890123-', hex(64)),
  'SendGrid': glue('S', 'G.', mixed(22), '.', mixed(43)),
};

test('named tokens: each shape goes whole — alone, in a sentence, between quotes, after = and after "_"', () => {
  for (const [name, token] of Object.entries(TOKENS)) {
    const rows = [
      [token, MASK],
      [`I used ${token} for it.`, `I used ${MASK} for it.`],
      [`It is ${token}.`, `It is ${MASK}.`],
      [`{"v":"${token}"}`, `{"v":"${MASK}"}`],
      [`run --x=${token}, then '${token}'`, `run --x=${MASK}, then '${MASK}'`],
      [`mcp__srv__${token}`, `mcp__srv__${MASK}`],
      [`첫 줄\n${token}\n둘째 줄`, `첫 줄\n${MASK}\n둘째 줄`],
    ];
    for (const [text, want] of rows) {
      assert.equal(redact(text), want, name);
      assert.equal(redact(want), want, `${name}: masking twice changes nothing`);
    }
  }
});

test('named tokens: a Telegram token is masked in the address its API is called at too', () => {
  const token = TOKENS['Telegram bot'];
  assert.equal(redact(`curl https://api.telegram.org/bot${token}/getMe`), `curl https://api.telegram.org/bot${MASK}/getMe`);
  assert.equal(redact(`robot${token}`), `robot${token}`, 'inside a word it is a word');
});

test('named tokens: the head of one inside a word is a word, and a head with too little after it is a mention of one', () => {
  for (const [name, token] of Object.entries(TOKENS)) {
    assert.equal(redact(`x${token}`), `x${token}`, `${name} after a letter`);
    if (name !== 'Telegram bot') assert.equal(redact(`7${token}`), `7${token}`, `${name} after a digit`);      // there a digit more is a longer id
    if (!/service|TestPyPI/.test(name)) assert.equal(redact(token.slice(0, 15)), token.slice(0, 15), `${name}, cut to its head`);
  }
});

test('named tokens: prose, code, names and hashes that begin like one are left as written', () => {
  const kept = [
    'tokens that start with ya29., GOCSPX-, 1//0, pypi-, gsk_, xai-, pplx-, r8_, dckr_pat_, dapi, hvs., ntn_, ATATT3, figd_, sntrys_, lin_api_, shpat_, sq0atp-, glsa_, sbp_, vcp_, dp.pt., NRAK-, AGE-SECRET-KEY-1, ASIA, xapp- and SG.',
    'pypi-publish-action-with-a-very-long-name-that-goes-on-and-on-and-on-for-a-while', 'gh-action-pypi-publish@release/v1', 'actions/pypi-attestations-verify-provenance-of-every-artifact',
    'pplx-70b-online and pplx-embed-context-v1-0.6b', 'pplx-embed-context-v1-late-interaction-preview', 'xai-grok-beta-with-a-long-model-name-2026-12-01-preview', 'XAI_BASE_URL=https://api.x.ai/v1',
    `r8_${hex(40)}.txt`, `r8_${hex(32)}`, `r8_${hex(64)}`, 'r8_mapping_file_for_the_release_build_variant_2', 'gsk_theme_selector_changed_callback_handler_type_registration_v2',
    'await dapiDataGetTopLongShortPositionRatio(params)', 'hvs.close()', 'hvb.example.com', 'dp.st.x', 'dp.pt.example.com', 'dp.audit.log(entry)',
    'final x = 1//0;', 'x = 1//0  # ZeroDivisionError', '1//0----------------------------------------'.slice(0, 20), 'https://h.example/a/1//0/b',
    'ASIAPACIFICSOUTHEAST', 'region ASIAPACIFICNORTHEAST_1', `ASIA${upper(24)}`, `dapi${hex(40)}`, `48395748:AA${mixed(50)}`, 'ASIA-PACIFIC-SOUTHEAST-REGION', 'EURASIA1234567890ABCDEF', 'ASIA_TIMEZONE_DEFAULT_OFFSET',
    'MSG.somethingLongEnoughToBe22.andAnotherPartThatIsFortyThreeCharactersLongX', 'SG.Tests.Unit', 'xapp-1-symbolic.svg', 'xapp-symbolic-icons-for-the-desktop-1.2.3',
    'SG.Platform-Services-Core.IntegrationTests_Billing_InvoiceCreated_Should_Succeed', ...[[19, 43], [25, 43], [22, 38], [22, 51]].map(([a, b]) => glue('S', 'G.', mixed(a), '.', mixed(b))),
    'vcr_checkout_flow_with_an_expired_card_and_a_retry_after_failure_is_recorded', 'vci_deployment_status_changed_event_handler_registration_callback_function', ...[55, 57].map((n) => glue('vc', 'p_', mixed(n))),
    'figd_config', 'sbp_mean_arterial_pressure_over_the_whole_observation_window', 'vcr_cassettes/user_can_sign_in.yml', 'vcp_total', 'shpat_tests', 'sq0idp-Qx7Jk2Vw9Zp4Bq8Lm3Rt6Y',
    'glsa_202612-01', 'GLSA 202612-01', 'ntn_config_value', 'lin_api_client.request', 'dckr_pat_', 'src/core/redact.js:123456:AAA', '12:34:56:AA:BB:CC:DD:EE:FF',
    `age1${'q'.repeat(58)}`, `sha256:${hex(64)}`, hex(40), '3f9a07c4-e1b8-4d26-83f9-a07c4e1b85d2', '.btn-primary--large__icon-wrapper--active-state', 'release-notes-4-20251101',
  ];
  for (const text of kept) assert.equal(redact(text), text, text);
});

test('named tokens: inside a longer credential, and around a shorter token, nothing of either is left (D27)', () => {
  const ghp = glue('gh', 'p_', mixed(36));
  // The tokens whose characters may hold "_" or "-": another token may start inside them.
  for (const token of [glue('ya', '29.', mixed(20), '_', ghp, '_', mixed(20)), glue('GOC', 'SPX-', mixed(8), '-', ghp), glue('sn', 'trys_', mixed(30), '_', ghp, '_', mixed(20)), glue('S', 'G.', mixed(22), '.', mixed(4), '-', ghp)]) {
    assert.equal(redact(`key ${token} end`), `key ${MASK} end`);
  }
  for (const [name, token] of Object.entries(TOKENS)) {
    assert.equal(redact(`password: "ab ${token} cd"`), `password: "${MASK}"`, name);
    if (!token.includes('/')) assert.equal(redact(`https://deploy:ab_${token}@git.example.com/x`), `https://deploy:${MASK}@git.example.com/x`, name);
    assert.equal(redact(`Authorization: Bearer ${token}`).includes(token.slice(-12)), false, name);
  }
});

test('named tokens: read after the other rules and the emails, so that what those mask stays masked', () => {
  for (const [name, token] of Object.entries(TOKENS)) assert.equal(redact(`to a@b.example: ${token}`, { emails: true }), `to ‹email›: ${MASK}`, name);
  // The value of the name goes on after the token. The rule that finds it needs "Bearer" and the token as written, not a mask there.
  assert.equal(redact(`api_key=Bearer ${TOKENS.Groq}$hunter2hunter2`), `api_key=${MASK}`);
  // A value that starts with a dash reads as another option. With the address in it masked it does not, and what follows the address goes as well.
  assert.equal(redact('sqlcmd -S db -P -a@b.example$x9 -Q "SELECT 1"', { emails: true }), `sqlcmd -S db -P ${MASK} -Q "SELECT 1"`);
});

test('named tokens: a key of an object is masked as its value would be; none is shorter than the keys passed over unread', () => {
  for (const [name, token] of Object.entries(TOKENS)) {
    assert.deepEqual(redactDeep({ [token]: [token] }), { [MASK]: [MASK] }, name);
    for (let n = 1; n <= 14; n += 1) assert.equal(redact(token.slice(0, n)), token.slice(0, n), `${name}: ${n} characters are no token`);
  }
});

test('named tokens: any text is read without a throw — lone surrogates, NUL, a very long line, pieces of tokens in any order', () => {
  const heads = Object.values(TOKENS).flatMap((t) => [t, t.slice(0, 8), t.slice(0, -1)]);
  const pieces = [...heads, '\ud800', '\udc00', '\0', '\n', '\r\n', ' ', '"', "'", '\\', '_', '-', '.', ':', '/', '=', '‹redacted›', '가', '😀', 'password=', 'a@b.example'];
  let seed = 20261225;
  const next = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % n; };
  for (let i = 0; i < 3000; i += 1) {
    const text = Array.from({ length: 1 + next(9) }, () => pieces[next(pieces.length)]).join('');
    // A rule that threw would leave the mask alone for the whole text (see redact()): what stands before the pieces is still there.
    for (const emails of [false, true]) assert.ok(redact(`ordinary line\n${text}`, { emails }).startsWith('ordinary line\n'), JSON.stringify(text));
  }
  const line = `${'x'.repeat(2_000_000)} ${TOKENS.Groq}`;
  assert.ok(redact(line) === `${'x'.repeat(2_000_000)} ${MASK}`, 'the token at the end of the line is masked, and only it');
});

test('an address with a password in it: the scheme before :// is looked for backwards, and starts where a token may', () => {
  const pw = 'hunter2hunter2';
  for (const scheme of ['https', 'ab', 'git+ssh', 'x-http.v2', 'SMTP', 'x'.repeat(31), 'mcp__https', '첫https', '(postgres']) {
    assert.equal(redact(`to ${scheme}://me:${pw}@h.example/x`), `to ${scheme}://me:${MASK}@h.example/x`, scheme);
    assert.equal(redact(`${scheme}://me:${pw}@h ${scheme}://:${pw}@@h`), `${scheme}://me:${MASK}@h ${scheme}://:${MASK}@h`, `${scheme}, twice`);
  }
  for (const text of [`://me:${pw}@h`, `a://me:${pw}@h`, `7https://me:${pw}@h`, `${'x'.repeat(32)}://me:${pw}@h`, `https:/me:${pw}@h`, `https://h/me:${pw}@h`, `https://me:${pw}/h`]) assert.equal(redact(text), text, text);
});

test('a text too long for a pattern to be read through is masked whole: no text makes masking throw', () => {
  // V8 gives a pattern so much room to go back over what it matched, and a run of millions of characters takes more.
  for (const text of [`sk-${'a'.repeat(12_000_000)}`, `gsk_${'a'.repeat(12_000_000)}`, `vault login ${'-a '.repeat(8_000_000)}x1`]) {
    const out = redact(text);
    assert.ok(typeof out === 'string' && !out.includes('aaaaaaaa'), text.slice(0, 12));
  }
});

test('a JWT goes whole however long its header is, and a run that only begins like one is left', () => {
  const jwt = (n) => glue('ey', 'J', mixed(n), '.', mixed(400), '.', mixed(43));
  for (const n of [8, 200, 3000, 40_000]) assert.ok(redact(`token is ${jwt(n)} here`) === `token is ${MASK} here`, `a header of ${n} characters`);      // an x5c certificate chain is thousands long
  for (const before of ['-', '_', glue('ey', 'J', mixed(20), '-'), glue('a_ey', 'J', mixed(9), '.x.')]) assert.equal(redact(`x ${before}${jwt(30)}.`), before.startsWith('eyJ') ? `x ${MASK}.` : `x ${before}${MASK}.`, before);
  for (const text of [glue('ey', 'J', mixed(60)), glue('ey', 'J', mixed(60), '.', mixed(30)), glue('ey', 'J', mixed(7), '.', mixed(30), '.', mixed(30)), glue('ey', 'J', mixed(20), '.', mixed(7), '.', mixed(30)), glue('ey', 'J', mixed(20), '.', mixed(20), '.', mixed(7))]) assert.equal(redact(text), text);
});

test('named tokens: hostile input stays linear — heads with nothing after them, again and again, and tails that never end', () => {
  const shapes = {};
  for (const [name, token] of Object.entries(TOKENS)) {
    const head = /^(?:.*?[_.-]|1\/\/0|dapi|ATATT3|ASIA|\d+:AA)/.exec(token)[0];
    shapes[`${name}: its head again and again`] = (n) => head.repeat(n / head.length);
    shapes[`${name}: cut short, again and again`] = (n) => `${token.slice(0, -4)}-`.repeat(n / token.length);
    shapes[`${name}: one with no end`] = (n) => `${token}${'a1_'.repeat(n / 3)}`;
  }
  Object.assign(shapes, {
    'separators': (n) => '_'.repeat(n), 'dots': (n) => 'a.'.repeat(n / 2), 'digits': (n) => '1'.repeat(n), 'digits, then :AA': (n) => '1234567890:AA'.repeat(n / 13),
    'a head once, then separators': (n) => `gsk_${mixed(40)} ${'_a1b2c3d4e5f6g7h8'.repeat(n / 17)}`,
    'JWT heads one after another, after a dash': (n) => glue('-ey', 'J').repeat(n / 4), 'JWT heads one after another, after "_"': (n) => glue('_ey', 'J').repeat(n / 4), 'JWT heads with a little after each': (n) => glue('ey', 'J', 'aaaaaaaa-').repeat(n / 12),
    'JWT heads with one dot each': (n) => glue('-ey', 'J', 'aaaaaaaa.').repeat(n / 13), 'a JWT head, then heads with no dot': (n) => `${glue('ey', 'J', mixed(20), '.', mixed(20), '.')}${glue('-ey', 'J').repeat(n / 4)}`,
    'Doppler heads one after another': (n) => `dp.st.${'dp.st.a'.repeat(n / 7)}`,
  });
  for (const [name, make] of Object.entries(shapes)) {
    const g = growth(make(100_000), make(25_000), (text) => { redact(text); });
    assert.ok(g.ok, `${name}: ${g.detail}`);
  }
});
