// What masking mail addresses ({ emails: true }) covers: the assist session's digest, question and memos (D114), the
// autopilot journal's text heads, and the snapshot's --redact-emails all read the same rule (src/core/redact.js).
// A name or a domain in any script, an @ spelled another way, a quoted name and a bracketed address go whole; what is
// not an address of that shape (a package version, a host with no dot) is left as written.
import test from 'node:test';
import assert from 'node:assert/strict';
import { growth } from '../helpers.js';
import { redact, redactDeep, EMAIL_MASK } from '../../src/core/redact.js';

const masked = (text) => redact(text, { emails: true });

test('mail masking: a name or a domain in any script goes whole — letters, marks and digits of every script, decomposed accents too', () => {
  const addresses = [
    'josé@exemple.fr', 'josé.garcía@exemple.fr', 'jose@bücher.de', '홍길동@회사.kr', 'user@例え.jp', '담당@회사.한국', 'пётр@почта.рф',
    'jose\u0301@exemple.fr', 'ａｌｉｃｅ@corp.example', 'kim_lee+ops@corp.example', 'аlice@corp.example', 'alice@corp.еxample', 'user@xn--bcher-kva.de',
  ];
  for (const address of addresses) {
    assert.equal(masked(address), EMAIL_MASK, address);
    assert.equal(masked(`mail ${address} now`), `mail ${EMAIL_MASK} now`, address);
  }
});

test('mail masking: a name with any character RFC 5322 lets a name hold — \' # = ! & * / ? ^ ` { | } ~ $ as well — goes whole: a VERP or SRS address, o\'brien, jang#min', () => {
  const addresses = [
    "o'brien@corp.com", 'kim#lee@corp.com', 'jang#min@corp.example.com', 'kim.lee=corp.com@gmail.com', 'bounce+park.ji=corp.com@lists.example.org',
    'SRS0=HHH=TT=corp.com=kim@forwarder.example', 'yoon=kim@corp.com', 'a!b@corp.com', 'a&b@corp.com', 'a*b@corp.com', 'a/b@corp.com', 'a?b@corp.com',
    'a^b@corp.com', 'a`b@corp.com', 'a{b}c@corp.com', 'a|b@corp.com', 'a~b@corp.com', 'a$b@corp.com', "o'brien＠corp.com",
  ];
  for (const address of addresses) {
    assert.equal(masked(address), EMAIL_MASK, address);
    assert.equal(masked(`mail ${address} now`), `mail ${EMAIL_MASK} now`, address);
    assert.equal(masked(`"${address}"`), `"${EMAIL_MASK}"`, address);
  }
  // Those characters before a name are not taken for its start: a quote, a code span or a brace around an address stays.
  assert.equal(masked("'kim@corp.com'"), `'${EMAIL_MASK}'`);
  assert.equal(masked('`kim@corp.com`'), `\`${EMAIL_MASK}\``);
  assert.equal(masked('{kim@corp.com}'), `{${EMAIL_MASK}}`);
  assert.equal(masked('|kim@corp.com|'), `|${EMAIL_MASK}|`);
  // URL-encoded (%40), a name is what encodeURIComponent leaves of one: a query's = and & are not part of it.
  assert.equal(masked("https://app.example/invite?email=o'brien%40corp.example&x=1"), `https://app.example/invite?email=${EMAIL_MASK}&x=1`);
  assert.equal(masked('to=a!b*c~d%40corp.example'), `to=${EMAIL_MASK}`);
});

test('mail masking: a domain dotted with the fullwidth full stop (U+FF0E), the ideographic full stop (U+3002) or the halfwidth one (U+FF61) goes whole — as an IME writes it — where its last label after that dot is 2 to 63 Latin letters, or punycode as after .', () => {
  for (const address of ['ｋｉｍ＠ｃｏｒｐ．ｃｏｍ', 'ｐａｒｋ＠ｃｏｒｐ．ＣＯＭ', 'kim＠corp．com', 'kim@corp．co．kr', 'kim@corp。com', 'kim@corp｡com', 'user@例え。jp', '홍길동＠회사。한국。kr', `kim@corp。${'a'.repeat(63)}`,
    'kim@corp。xn--3e0b707e', 'kim@corp．xn--3e0b707e', 'kim@corp｡XN--3E0B707E', '홍길동＠회사。xn--3e0b707e']) {
    assert.equal(masked(address), EMAIL_MASK, address);
    assert.equal(masked(`메일 ${address} 확인`), `메일 ${EMAIL_MASK} 확인`, address);
  }
  assert.equal(masked('mail kim@corp.com。'), `mail ${EMAIL_MASK}。`, 'a full stop that ends a sentence is not the domain\'s');
  assert.equal(masked('mail kim@corp．com．'), `mail ${EMAIL_MASK}．`);
  assert.equal(masked('メールは kim@corp.com。よろしく'), `メールは ${EMAIL_MASK}。よろしく`, 'a word in another script after the full stop is not a top-level domain');
  // No address at all: an @ or ＠ in Chinese or Japanese prose (a name and a department, a price, a time and a place),
  // and the sentence's full stop after it — what comes after that stop is no Latin top-level domain.
  for (const prose of ['田中＠営業部です。よろしくお願いします。', '明日10時＠本社。資料を持参するよう全員に伝えて', '単価＠１００円。合計', '张三@销售部。谢谢。',
    '佐藤＠経理部です。請求書の件、確認お願いします。', '担当：鈴木＠品質保証。今週はテスト強化', '田中＠営業部．資料', '鈴木＠本社｡会議']) {
    assert.equal(masked(prose), prose, prose);
  }
  // What that costs: an address whose last label after such a dot is not Latin letters is not one (with . it is).
  assert.equal(masked('홍길동＠회사。한국'), '홍길동＠회사。한국');
  assert.equal(masked('홍길동＠회사.한국'), EMAIL_MASK);
  assert.equal(masked(`kim@corp。${'a'.repeat(64)}`).startsWith(EMAIL_MASK), true, 'a longer run of letters is masked up to 63 of them');
});

test('mail masking: an @ spelled another way — URL-encoded %40, fullwidth ＠ (U+FF20), small ﹫ (U+FE6B) — is an @', () => {
  assert.equal(masked('https://app.example/invite?email=kim%40corp.example&x=1'), `https://app.example/invite?email=${EMAIL_MASK}&x=1`);
  assert.equal(masked('mailto:kim%40corp.example'), `mailto:${EMAIL_MASK}`);
  assert.equal(masked('alice＠corp.example'), EMAIL_MASK);
  assert.equal(masked('alice﹫corp.example'), EMAIL_MASK);
  assert.equal(masked('메일은 홍길동＠회사.kr 로'), `메일은 ${EMAIL_MASK} 로`);
});

test('mail masking: a quoted name ("kim lee"@…) and a bracketed address (@[192.168.0.1], @[IPv6:…]) go whole, the quotes and the brackets with them', () => {
  assert.equal(masked('"kim lee"@corp.example'), EMAIL_MASK);
  assert.equal(masked('reply to "kim lee"@corp.example today'), `reply to ${EMAIL_MASK} today`);
  assert.equal(masked('{"text":"write to \\"kim lee\\"@corp.example"}'), `{"text":"write to ${EMAIL_MASK}"}`, 'escaped quotes, as inside JSON, go with it');
  assert.equal(masked('alice@[192.168.0.1]'), EMAIL_MASK);
  assert.equal(masked('alice@[IPv6:2001:db8::1] and bob@[ipv6:::1]'), `${EMAIL_MASK} and ${EMAIL_MASK}`);
});

test('mail masking: no piece of an address is left — not the start of a name in another script, not a domain\'s end', () => {
  for (const text of ['josé.garcía@exemple.fr', 'kim%40corp.example', '"kim lee"@corp.example', 'alice@corp.exаmple', 'user@domain.xn--p1ai']) {
    const out = masked(`[${text}]`);
    assert.equal(out, `[${EMAIL_MASK}]`, text);
  }
});

test('mail masking: a word written right after an address in Korean, Japanese or Chinese stays — an ASCII top-level domain ends where those scripts start', () => {
  assert.equal(masked('kim@corp.com으로 보내 줘'), `${EMAIL_MASK}으로 보내 줘`);
  assert.equal(masked('kim.lee@example.co.kr에게'), `${EMAIL_MASK}에게`);
  assert.equal(masked('user@corp.jpです'), `${EMAIL_MASK}です`);
  assert.equal(masked('user@corp.com的'), `${EMAIL_MASK}的`);
  assert.equal(masked('mail kim@corp.com.'), `mail ${EMAIL_MASK}.`, 'the full stop that ends a sentence is not the domain\'s');
});

test('mail masking: an address written right after another, with name characters between them, is masked with it — no second name is left', () => {
  assert.equal(masked('kim@corp.com이랑lee@corp.com'), EMAIL_MASK);
  assert.equal(masked('a@b.com.c@d.com and e@f.com1g@h.com'), `${EMAIL_MASK} and ${EMAIL_MASK}`);
  assert.equal(masked('a@[10.0.0.1]b@c.com'), EMAIL_MASK);
});

test('mail masking: an @ and a domain right after an address are masked with it — where the first domain took the next name\'s letters, no second domain is left', () => {
  assert.equal(masked('a@b.cd@e.fg'), EMAIL_MASK);
  assert.equal(masked('a@회사.한국kim@corp.com'), EMAIL_MASK);
  assert.equal(masked('-@.xZ@x.Zb.가 aa가'), `${EMAIL_MASK}.가 aa가`);
  assert.equal(masked('a@b.cd@'), `${EMAIL_MASK}@`, 'an @ with no domain after it is not a domain');
});

test('mail masking: what is not an address of that shape is left as written — a host with no dot, a package version, a git ref, a digest, a bracket that holds no address', () => {
  const kept = [
    'root@localhost', 'ssh admin@buildbox', 'npm i lodash@4.17.21 @types/node@20.1.0', 'pkg@1.2.3-rc.1', 'git reflog HEAD@{1}', 'stash@{0}',
    'image@sha256:0123abcd', 'ping root@10.0.0.1', 'note@[todo]', '@channel 확인', 'a @ corp.example', 'NSArray *a = @[@"x"];', '"quoted" @corp.example', 'user@host',
  ];
  for (const text of kept) assert.equal(masked(text), text, text);
});

test('mail masking: user@host shapes that are not mail are masked as well — the safe side (an SSH remote, a deploy target)', () => {
  assert.equal(masked('git clone git@github.com:acme/shop-api.git'), `git clone ${EMAIL_MASK}:acme/shop-api.git`);
  assert.equal(masked('ssh deploy@prod.example.com uptime'), `ssh ${EMAIL_MASK} uptime`);
});

test('mail masking: a domain with an empty label — a typo such as corp..example or @.corp.com — still names someone and goes whole, as before', () => {
  for (const address of ['kim@corp..example', 'a@.corp.com', 'a@b..com', '홍길동@회사..kr']) {
    assert.equal(masked(address), EMAIL_MASK, address);
    assert.equal(masked(`to ${address} now`), `to ${EMAIL_MASK} now`, address);
  }
  assert.equal(masked('-._%%@..Zx@__-@'), `${EMAIL_MASK}@__-@`);
  assert.equal(masked('pkg@1..2'), 'pkg@1..2', 'still no letter at the end: no address');
});

test('mail masking: a quoted name does not reach across JSON\'s ":" or "," — a decorator, a handle or a package in raw JSON stays readable; a real quoted name is still masked', () => {
  const kept = [
    '{"pattern":"@app.route"}', '{"twitter":"@john.doe"}', '{"decorator":"@pytest.mark.parametrize"}', 'curl -d \'{"handle":"@kim.lee"}\'',
    '{"":"@x.yy"}', '[" ","@x.yy"]', '{"a":"b ", "c":"@d.ee"}', 'tsx ":"@foo.bar',
  ];
  for (const text of kept) assert.equal(masked(text), text, text);
  assert.equal(masked('"kim lee"@corp.example'), EMAIL_MASK);
  assert.equal(masked('reply to "kim lee"@corp.example'), `reply to ${EMAIL_MASK}`);
  assert.equal(masked('{"to":"\\"kim lee\\"@corp.example"}'), `{"to":"${EMAIL_MASK}"}`, 'an escaped quoted name at the start of a JSON string');
  assert.equal(masked('"123"@corp.example'), EMAIL_MASK);
});

test('mail masking: a text with no @ in any spelling (@, ＠, ﹫, %40) is not read by the mail rule at all — Korean prose costs what it did before the rule read every script', () => {
  const exec = RegExp.prototype.exec;
  let reads = 0;
  RegExp.prototype.exec = function (text) { if (this.source.includes('﹫')) reads += 1; return exec.call(this, text); };
  try {
    masked('a@b.example');                      // the rule exists from here on
    reads = 0;
    const prose = '이 함수는 입력을 받아 두 배로 만든 뒤 거짓인 값을 걸러 낸다. 日本語のテキスト。 password=hunter2hunter2 ';
    assert.equal(masked(prose), prose.replace('hunter2hunter2', '‹redacted›'));
    assert.deepEqual(redactDeep({ 본문: prose, 목록: ['가나다', 'x.y.z'] }, { emails: true }).목록, ['가나다', 'x.y.z']);
    assert.equal(reads, 0, 'no @ anywhere: the rule never ran');
    for (const at of ['@', '＠', '﹫', '%40']) {
      reads = 0;
      assert.equal(masked(`보낼 곳 kim${at}corp.example 확인`), `보낼 곳 ${EMAIL_MASK} 확인`, at);
      assert.ok(reads > 0, `${at}: the rule ran`);
    }
  } finally {
    RegExp.prototype.exec = exec;
  }
});

test('mail masking: the snapshot\'s --redact-emails reads the same rule — keys and values alike', () => {
  assert.deepEqual(redactDeep({ 'josé@exemple.fr': ['kim%40corp.example', '"kim lee"@corp.example'] }, { emails: true }), { [EMAIL_MASK]: [EMAIL_MASK, EMAIL_MASK] });
  assert.equal(redact('josé@exemple.fr'), 'josé@exemple.fr', 'without emails nothing changes');
});

test('mail masking: loading the module builds no mail rule — the hook loads it for sha256 alone, on every call — and the first masking with emails builds it, once', async () => {
  const Native = globalThis.RegExp;
  const built = [];
  globalThis.RegExp = new Proxy(Native, { construct(target, args, newTarget) { built.push(String(args[0])); return Reflect.construct(target, args, newTarget); } });
  try {
    const fresh = await import(`../../src/core/redact.js?lazy=${process.hrtime.bigint()}`);
    const mailRules = () => built.filter((source) => source.includes('%40'));
    assert.deepEqual(mailRules(), [], 'nothing built at load');
    fresh.sha256('x');
    fresh.redact('token=abcdefgh1234');
    assert.deepEqual(mailRules(), [], 'nor by sha256 or masking without emails');
    assert.equal(fresh.redact('a@b.example and c@d.example', { emails: true }), `${EMAIL_MASK} and ${EMAIL_MASK}`);
    fresh.redact('e@f.example', { emails: true });
    assert.equal(mailRules().length, 1);
  } finally {
    globalThis.RegExp = Native;
  }
});

test('mail masking: hostile input does not make it crawl — every new way to write a name, an @ or a domain stays linear', () => {
  // Each shape at a size and at a quarter of it: what is asserted is how the time grows with the input, not how many
  // milliseconds this machine takes.
  const shapes = {
    'one name run with %40 in it again and again': (n) => 'a%40'.repeat(n),
    '%40 then dotted labels, again and again': (n) => `a%40${'b.'.repeat(40)}1`.repeat(n / 16),
    'a long dotted domain after %40': (n) => `a%40${'b.'.repeat(n)}`,
    'dotted labels in another script': (n) => `가@${'나.'.repeat(n)}`,
    'names in another script, no @': (n) => 'é'.repeat(n),
    'a long name, then an @ and nothing': (n) => `${'é'.repeat(n)}@`,
    'fullwidth @ again and again': (n) => 'a＠'.repeat(n),
    'small @ and a label, again and again': (n) => 'a﹫b.'.repeat(n),
    'quotes': (n) => '"'.repeat(n),
    'a quote and letters, again and again': (n) => '"a'.repeat(n),
    'escaped quotes': (n) => '\\"'.repeat(n),
    'a quote, then 63 letters, again and again': (n) => `"${'a'.repeat(63)}`.repeat(n / 16),
    'a quoted name with no @ after it, again and again': (n) => '"a b"x'.repeat(n),
    'brackets after @': (n) => 'a@['.repeat(n),
    'unfinished IPv4 literals': (n) => 'a@[1.2.3'.repeat(n),
    'unfinished IPv6 literals': (n) => `a@[IPv6:${':'.repeat(40)}`.repeat(n / 16),
    'an ASCII top-level domain, then Hangul, again and again': (n) => 'a@b.com가'.repeat(n),
    'a long ASCII label that is not followed by Hangul': (n) => `a@b.${'c'.repeat(n)}1`,
    'punycode-like labels': (n) => `a@b.${'xn--'.repeat(n)}`,
    'the shapes it always had': (n) => `a@${'a.'.repeat(n / 2)}${'a@'.repeat(n / 2)}`,
    'empty labels after @': (n) => `a@${'.'.repeat(n)}`,
    'empty labels, again and again': (n) => 'a@..'.repeat(n),
    'empty and full labels, then no top-level domain': (n) => `a@${'.b.'.repeat(n)}1`,
    'quotes after letters (a JSON key and its value)': (n) => '{"k":"@a.b"}'.repeat(n / 4),
    'quoted punctuation, again and again': (n) => '",":'.repeat(n),
    'an @ and a domain after an address, again and again': (n) => `a@b.cd${'@e.fg'.repeat(n)}`,
    'an @ after an address, again and again': (n) => `a@b.cd${'@'.repeat(n)}`,
    'every character a name may hold, again and again, no @': (n) => "a'#=!&*/?^`{|}~$".repeat(n / 16),
    'a long run of the characters a name may hold but not start with': (n) => "'".repeat(n),
    'that run, then a name and an @': (n) => `${"'".repeat(n)}a@`,
    'that run before a letter, again and again': (n) => `${"'".repeat(15)}a`.repeat(n / 16),
    'a name with = in it, then %40, again and again (a query)': (n) => 'a=b%40'.repeat(n / 6),
    'a name of what a URL leaves, then %40, again and again': (n) => "a'%40".repeat(n / 5),
    'fullwidth full stops after @': (n) => `a@${'b．'.repeat(n / 2)}`,
    'ideographic full stops after an address, again and again': (n) => 'a@b。'.repeat(n / 4),
    'halfwidth ideographic full stops, empty labels': (n) => `a@${'｡'.repeat(n)}`,
    'an @ in Japanese prose, then the full stop, again and again': (n) => '田中＠営業部です。よろしく'.repeat(n / 13),
    'a long label of Latin letters after an ideographic full stop': (n) => `a@b。${'c'.repeat(n)}`,
    'ideographic full stops between labels of Latin letters': (n) => `a@${'bc。'.repeat(n / 3)}1`,
    'punycode-like labels after an ideographic full stop': (n) => `a@b。${'xn--'.repeat(n / 4)}`,
    'ideographic full stops between punycode labels, then no top-level domain': (n) => `a@${'xn--b。'.repeat(n / 7)}1`,
  };
  for (const [name, make] of Object.entries(shapes)) {
    const g = growth(make(80_000), make(20_000), masked);
    assert.ok(g.ok, `${name}: ${g.detail}`);
  }
});
