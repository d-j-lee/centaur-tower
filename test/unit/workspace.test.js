// The workspace reader against a hostile tree (src/store/workspace.js): what it opens, what it refuses and why,
// that a FIFO or a socket never stalls the tower, that a secret is masked before any cut, and that a job's output is
// read only from Claude Code's task folder of that session.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, load, tmpDir, wideFileIds } from '../helpers.js';
import { cwdAt } from '../../src/core/session.js';
import { buildStory } from '../../src/core/story.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { changedRowsOf } from '../../src/core/flow.js';
import { editsAfterCheck } from '../../src/cli/cockpit/overlays/files.js';
import { buildWorkspace, swapForFifo, KEY, KEY_LINES, TOKEN } from '../fixtures/workspace/build.js';
import { redact } from '../../src/core/redact.js';
import { list, placeFiles, read, readTouched, rootsOf, samePlace, touched, outputOf, tail } from '../../src/store/workspace.js';
import { routes } from '../../src/server/routes/workspace.js';

const WIN = process.platform === 'win32';

const POSIX = process.platform !== 'win32';
const ESC = String.fromCharCode(27);

let ws;
test.before(async () => { ws = await buildWorkspace(tmpDir('centaur-ws-')); });
test.after(async () => { await ws?.close(); });

/**
 * How the time of an async `run` grows from a small input to a large one: the same rule as helpers.js growth(), for
 * work that awaits the disk. Four times the input may cost at most `slack` × 4 the time; a few milliseconds are noise.
 */
async function growthAsync(large, small, run, { noiseMs = 40, slack = 3 } = {}) {
  const best = async (input, tries) => {
    let ms = Infinity;
    for (let i = 0; i < tries; i += 1) { const t0 = performance.now(); await run(input); ms = Math.min(ms, performance.now() - t0); }
    return ms;
  };
  const largeMs = await best(large, 3);
  if (largeMs < noiseMs) return { ok: true, detail: `${Math.round(largeMs)} ms` };
  const smallMs = Math.max(await best(small, 3), noiseMs / 4);
  const limit = slack * (large.n / small.n);
  return { ok: largeMs <= limit * smallMs, detail: `${Math.round(largeMs)} ms for ${large.n} against ${Math.round(smallMs)} ms for ${small.n} (limit ${limit.toFixed(1)}x)` };
}

// ── reading ─────────────────────────────────────────────────────────────────────────────────────
test('read: a markdown file, a text file, a UTF-16 file, an image and a binary one', async () => {
  const md = await read(ws.root, 'README.md');
  assert.equal(md.kind, 'markdown');
  assert.equal(md.path, 'README.md');
  assert.equal(md.text, '# Project\n\nSee [the docs](docs/a.md).\n');
  assert.equal(md.truncated, false);
  assert.deepEqual(md.masked, { values: 0, patterns: 0 });
  assert.equal(md.nlink, 1);
  assert.ok(md.size > 0 && md.mtime > 0);
  const nested = await read(ws.root, 'docs\\a.md');
  assert.equal(nested.path, 'docs/a.md');
  assert.equal((await read(ws.root, '..notes.md')).kind, 'markdown', 'a name that starts with ".." is not a way out');
  const utf16 = await read(ws.root, 'utf16.txt');
  assert.equal(utf16.kind, 'text');
  assert.equal(utf16.text, 'PowerShell 출력\r\n');
  const png = await read(ws.root, 'pic.png');
  assert.equal(png.kind, 'image');
  assert.match(png.dataUrl, /^data:image\/png;base64,iVBORw0KGgo/);
  assert.equal(png.text, undefined);
  const bin = await read(ws.root, 'blob.bin');
  assert.equal(bin.kind, 'binary');
  assert.equal(bin.why, 'not_text');
  assert.equal(bin.text, undefined);
});

test('read: every refusal is named', async () => {
  const cases = [
    ['../outside/notes.txt', 'traversal'], ['/etc/passwd', 'absolute'], ['C:/Windows/win.ini', 'drive'], ['\\\\server\\share\\x', 'unc'],
    ['README.md:stream', 'stream'], ['nul.txt', 'device'], ['.env.', 'trailing'], ['PROGRA~1/x', 'short_name'],
    ['id_rsa', 'secret'], ['secrets/server.pem', 'secret'], ['.git/config', 'secret_dir'], ['.ssh/config', 'secret_dir'],
    ['missing.md', 'missing'], ['docs', 'not_file'], ['huge.log', 'too_large'],
  ];
  // Read as a tower on Windows reads them, on every OS; off Windows, POSIX names are plain (the colon test below).
  for (const [rel, why] of cases) {
    const got = await read(ws.root, rel, { env: { win: true } });
    assert.equal(got.kind, 'refused', rel);
    assert.equal(got.why, why, rel);
    assert.equal(got.text, undefined, rel);
  }
});

test('read: links — one inside is followed, one out of the workspace and a loop are refused', async (t) => {
  if (!ws.links) { t.skip('symlinks cannot be made here'); return; }
  const inside = await read(ws.root, 'link-in');
  assert.equal(inside.kind, 'markdown');
  assert.equal(inside.path, 'docs/a.md');              // shown under the path it really has
  for (const rel of ['link-out', 'dir-out/notes.txt', 'etc-link']) assert.deepEqual([rel, (await read(ws.root, rel)).why], [rel, 'link_outside']);
  assert.equal((await read(ws.root, 'loop-a')).why, 'loop');
});

test('read: a FIFO and a Unix socket are refused, and the tower keeps running meanwhile', { skip: !POSIX && 'no FIFO or Unix socket on Windows' }, async (t) => {
  assert.ok(ws.fifo, 'the fixture made a FIFO');
  // Only a socket path past the platform's limit (a long TMPDIR) excuses a missing socket, and says so.
  assert.ok(ws.socket || ws.socketTooLong, 'the fixture made a socket');
  if (!ws.socket) t.diagnostic('no socket: its path is past the platform\'s limit (a shorter TMPDIR makes one)');
  let fired = false;
  const timer = setTimeout(() => { fired = true; }, 300);
  const hang = new Promise((resolve) => setTimeout(() => resolve('hung'), 5000).unref());
  const fifo = await Promise.race([read(ws.root, 'notes.fifo.md'), hang]);
  assert.notEqual(fifo, 'hung', 'reading a FIFO must not wait for a writer');
  assert.deepEqual([fifo.kind, fifo.why], ['refused', 'not_file']);
  if (ws.socket) {
    const sock = await Promise.race([read(ws.root, 'agent.sock'), hang]);
    assert.deepEqual([sock.kind, sock.why], ['refused', 'not_file']);
  }
  await new Promise((resolve) => setTimeout(resolve, 400));
  clearTimeout(timer);
  assert.ok(fired, 'a 300 ms timer fired while the reader was refusing');
});

test('read: a file swapped for a FIFO between the listing and the read is refused', { skip: !POSIX && 'no FIFO on Windows' }, async () => {
  const listed = await list(ws.root, '');
  assert.equal(listed.entries.find((e) => e.name === 'swap.md')?.kind, 'file');
  assert.ok(swapForFifo(path.join(ws.root, 'swap.md')));
  const got = await read(ws.root, 'swap.md');
  assert.deepEqual([got.kind, got.why], ['refused', 'not_file']);
});

test('read: a hard link to a key is shown with nlink 2, and the key in it is masked', async (t) => {
  if (!ws.hardlink) { t.skip('no hard links here'); return; }
  const got = await read(ws.root, 'notes.txt');
  assert.equal(got.nlink, 2);
  assert.equal(got.kind, 'text');
  for (const line of KEY_LINES) assert.ok(!got.text.includes(line), 'no line of the key is shown');
  assert.ok(got.masked.patterns >= 1);
});

test('read: env-style files are masked, case folded, examples too; known secret shapes are counted', async () => {
  const env = await read(ws.root, '.env');
  // redact() runs first and knows both names as credentials; the value masker then finds nothing left to hide.
  assert.equal(env.text, '# local\nDB_PASSWORD=‹redacted›\nexport API_KEY = "‹redacted›"\n');
  assert.deepEqual(env.masked, { values: 0, patterns: 2 });
  const upper = await read(ws.root, 'upper/.ENV');
  assert.ok(!upper.text.includes('very-secret'));
  // redact() takes SECRET_VALUE= for a secret and hides its value first; the value masker then finds it hidden.
  assert.equal(upper.text, 'SECRET_VALUE=‹redacted›\n');
  assert.deepEqual(upper.masked, { values: 0, patterns: 1 });
  // ".env*" is every name that starts with ".env": an example can hold a real value pasted by mistake.
  const example = await read(ws.root, '.env.example');
  assert.equal(example.text, 'DB_PASSWORD=\nAPI_KEY=‹redacted›\nPORT=‹redacted›\n');
  assert.deepEqual(example.masked, { values: 2, patterns: 0 });
  const tokens = await read(ws.root, 'tokens.md');
  assert.ok(!tokens.text.includes('ghp_') && !tokens.text.includes('AKIA'), tokens.text);
  assert.equal(tokens.masked.patterns, 2);
});

test('read: redact() runs before the values are masked — a key kept as a multi-line value is hidden whole; other env names', async () => {
  const dir = path.join(ws.root, 'masking');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.env'), `APP=demo\nGITHUB_APP_PRIVATE_KEY="${KEY}"\nOTHER=1\n`);
  const got = await read(ws.root, 'masking/.env');
  for (const line of KEY_LINES) assert.ok(!got.text.includes(line.slice(0, 20)), 'no line of the key');
  assert.ok(!got.text.includes('END OPENSSH'), got.text);
  assert.equal(got.text, 'APP=‹redacted›\nGITHUB_APP_PRIVATE_KEY="‹redacted›"\nOTHER=‹redacted›\n');
  assert.deepEqual(got.masked, { values: 2, patterns: 1 });
  // The same key in a value no rule of redact() recognises as a key (its BEGIN line missing): masked as a value, every line.
  fs.writeFileSync(path.join(dir, '.env.local'), `PART="${KEY_LINES.join('\n')}"\n`);
  const part = await read(ws.root, 'masking/.env.local');
  for (const line of KEY_LINES) assert.ok(!part.text.includes(line.slice(0, 20)), part.text);
  for (const name of ['.envrc', '.env-production', '.env_local', 'prod.env']) {
    fs.writeFileSync(path.join(dir, name), 'export SESSION_KEY=hunter2-signing\nDB_SIGNING_KEY="hunter2-db"\n');
    const r = await read(ws.root, `masking/${name}`);
    assert.ok(!r.text.includes('hunter2'), `${name}: ${r.text}`);
    assert.equal(r.masked.values, 2, name);
  }
  fs.writeFileSync(path.join(dir, 'appsettings.json'), '{"Jwt": {"SigningKeys": ["q7Zr9vLx2Wm4Pn8Ks3Td", "h5Bv1Yc6Ju0Re4Wq9Lp2"]}, "Db": "Server=x"}');
  const json = await read(ws.root, 'masking/appsettings.json');
  assert.ok(!/q7Zr|h5Bv|Server=x/.test(json.text), json.text);
  assert.equal(json.masked.values, 3);
});

test('read: a YAML value on its own line under its key, a list item and a flow sequence are hidden whole', async () => {
  const dir = path.join(ws.root, 'masking-yaml');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.yarnrc.yml'), 'npmScopes:\n  corp:\n    npmAuthIdent:\n      ZGVwbG95OnMzY3IzdC1wYXNzd29yZA==\n    npmAlwaysAuth: true\n');
  fs.writeFileSync(path.join(dir, '.env.yaml'), 'deploy_tokens:\n  - c2VjcmV0LXRva2VuLW9uZQ==\n  - c2VjcmV0LXRva2VuLXR3bw==\nflow:\n  [ "live-secret-flow" ]\n');
  const yarn = await read(ws.root, 'masking-yaml/.yarnrc.yml');
  assert.equal(yarn.text, 'npmScopes:\n  corp:\n    npmAuthIdent:\n      ‹redacted›\n    npmAlwaysAuth: ‹redacted›\n');
  assert.deepEqual(yarn.masked, { values: 2, patterns: 0 });
  const env = await read(ws.root, 'masking-yaml/.env.yaml');
  assert.equal(env.text, 'deploy_tokens:\n  ‹redacted›\n  ‹redacted›\nflow:\n  ‹redacted›\n');
  assert.deepEqual(env.masked, { values: 3, patterns: 0 });
});

test('read: a YAML compact sequence — items at the key\'s own indent — hides the value under a bare "-" and an item\'s next line whole', async () => {
  const dir = path.join(ws.root, 'masking-compact');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.yarnrc.yml'), 'deploy_tokens:\n-\n  c2VjcmV0LXRva2VuLW9uZQ==\nnpmAuthTokens:\n- first-half-of-the-token\n  dXNlcjpwYXNzd29yZC1zZWNyZXQ=\n');
  fs.writeFileSync(path.join(dir, '.env.yaml'), 'environment:\n-\n  API_KEY=sk-live-0123456789abcdef\n- DB_URL=postgres://app:hunter2@db\nport: 5432\n');
  const yarn = await read(ws.root, 'masking-compact/.yarnrc.yml');
  assert.ok(!/c2VjcmV0|first-half|dXNlcjpw/.test(yarn.text), yarn.text);
  assert.equal(yarn.text, 'deploy_tokens:\n-\n  ‹redacted›\nnpmAuthTokens:\n‹redacted›\n  ‹redacted›\n');
  assert.deepEqual(yarn.masked, { values: 3, patterns: 0 });
  // redact() knows API_KEY= and hides its value first; the line is then hidden whole as the item's value.
  const env = await read(ws.root, 'masking-compact/.env.yaml');
  assert.ok(!/API_KEY|sk-live|DB_URL|hunter2/.test(env.text), env.text);
  assert.equal(env.text, 'environment:\n-\n  ‹redacted›\n‹redacted›\nport: ‹redacted›\n');
  assert.equal(env.masked.values, 3);
});

test('read: a big file shows its head; a key across the 256 KiB cut is never partly shown', async () => {
  const big = await read(ws.root, 'big.log');
  assert.equal(big.truncated, true);
  assert.ok(Buffer.byteLength(big.text) <= 256 * 1024);
  assert.ok(big.text.endsWith('\n'), 'cut at a line break');
  const straddle = await read(ws.root, 'straddle.log');
  assert.equal(straddle.truncated, true);
  assert.ok(Buffer.byteLength(straddle.text) <= 256 * 1024);
  for (const line of KEY_LINES) assert.ok(!straddle.text.includes(line.slice(0, 20)), 'no line of the key, not even its start');
  assert.ok(!straddle.text.includes('BEGIN OPENSSH'));
  assert.ok(straddle.masked.patterns >= 1);
  // On a line with no break near the cut, a token across it: cut first and masked after, its head would show.
  const json = await read(ws.root, 'straddle.json');
  assert.equal(json.truncated, true);
  assert.ok(!json.text.includes('ghp_'), 'no piece of the token');
  assert.ok(json.text.endsWith('","note":"'), 'the text ends where the two maskings part');
  assert.equal(json.masked.patterns, 0, 'the token is not in what is shown');
  const raw = fs.readFileSync(path.join(ws.root, 'straddle.json')).subarray(0, 256 * 1024).toString('utf8');
  assert.ok(redact(raw).includes('ghp_'), 'the fixture is one where cutting before masking would show the head of the token');
  assert.ok(raw.includes(TOKEN.slice(0, 8)) && !raw.includes(TOKEN));
  // The policy's limit: a smaller whole-file size cuts sooner.
  const small = await read(ws.root, 'README.md', { maxKiB: 64 });
  assert.equal(small.truncated, false);
  const cut = await read(ws.root, 'big.log', { maxKiB: 64 });
  assert.ok(Buffer.byteLength(cut.text) <= 64 * 1024 && cut.truncated);
});

test('read: the head is cut on the raw text at a line break, then masked — a text that masking shrinks shows no piece of a secret at the end of the read', async () => {
  const dir = path.join(ws.root, 'cutting');
  fs.mkdirSync(dir, { recursive: true });
  const LIMIT = 256 * 1024;
  const WANT = LIMIT + 8 * 1024;
  // Each 420-character bearer token is masked down to ‹redacted›; a GitHub token straddles the end of the 264 KiB read.
  const token = `ghp_${'Zq7Kp2Wx9R'.repeat(3)}abcdef`;
  let head = '';
  for (let i = 0; Buffer.byteLength(head) < WANT - 600; i += 1) head += `log: auth header Bearer ${String(i).padStart(6, '0')}${'Zq7Kp2Wx9'.repeat(46)}\n`;
  const at = WANT - 29;                                   // the read ends 29 characters into the token
  const line = `${'x'.repeat(at - Buffer.byteLength(head) - 1)} ${token}\n`;
  fs.writeFileSync(path.join(dir, 'server.log'), `${head}${line}${'tail line\n'.repeat(120_000)}`);
  const got = await read(ws.root, 'cutting/server.log');
  assert.equal(got.truncated, true);
  assert.ok(!got.text.includes('ghp_'), `no piece of the token: …${JSON.stringify(got.text.slice(-60))}`);
  assert.ok(Buffer.byteLength(got.text) <= LIMIT && got.text.endsWith('\n'));
  assert.ok(got.text.startsWith('log: auth header ‹redacted›\n'));
  assert.equal(got.masked.patterns, got.text.split('‹redacted›').length - 1, 'each token shown masked is counted, none that is not shown');
  assert.ok(got.masked.patterns > 500);
  // The same with no line break at all (minified): the cut falls inside a bearer token, and no piece of it shows.
  let mini = '{';
  for (let i = 0; Buffer.byteLength(mini) < WANT + 4096; i += 1) mini += `"h${i}":"Bearer ${String(i).padStart(6, '0')}${'Zq7Kp2Wx9'.repeat(46)}",`;
  fs.writeFileSync(path.join(dir, 'auth.min.json'), `${mini}"end":1}${' '.repeat(1100 * 1024)}`);
  const m = await read(ws.root, 'cutting/auth.min.json');
  assert.equal(m.truncated, true);
  assert.ok(Buffer.byteLength(m.text) <= LIMIT);
  assert.ok(!/Bearer|Zq7Kp2Wx9/.test(m.text), `no piece of a token: …${JSON.stringify(m.text.slice(-80))}`);
  assert.match(m.text, /‹redacted›(?:",)?$/, 'it ends on a whole mask');
});

test('read: a file named as an image is one only when its first bytes say so; anything else is read as text, every mask applied', async () => {
  const dir = path.join(ws.root, 'imgs');
  fs.mkdirSync(dir, { recursive: true });
  const w = (name, data) => { fs.writeFileSync(path.join(dir, name), data); return `imgs/${name}`; };
  // A key copied under an image name.
  const copied = await read(ws.root, w('diagram.png', `${KEY}\n`));
  assert.equal(copied.kind, 'text');
  assert.equal(copied.dataUrl, undefined);
  for (const line of KEY_LINES) assert.ok(!copied.text.includes(line), 'no line of the key');
  assert.equal(copied.masked.patterns, 1);
  // A masked name is never an image, whatever its bytes.
  const env = await read(ws.root, w('.env.png', 'DB_SIGNING_KEY=hunter2-db\n'));
  assert.deepEqual([env.kind, env.text, env.masked], ['text', 'DB_SIGNING_KEY=‹redacted›\n', { values: 1, patterns: 0 }]);
  // A real PNG under another image name: shown as what its bytes are.
  const png = fs.readFileSync(path.join(ws.root, 'pic.png'));
  const jpg = await read(ws.root, w('photo.jpg', png));
  assert.equal(jpg.kind, 'image');
  assert.match(jpg.dataUrl, /^data:image\/png;base64,/);
  const gif = await read(ws.root, w('anim.webp', Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1')));
  assert.match(gif.dataUrl, /^data:image\/gif;base64,/);
  // An image that carries a credential in its bytes (a key appended to a PNG) is not sent: it is not text either.
  const poly = await read(ws.root, w('poly.png', Buffer.concat([png, Buffer.from(`\n${KEY}\n`)])));
  assert.notEqual(poly.kind, 'image');
  assert.equal(poly.dataUrl, undefined);
  assert.ok(!(poly.text ?? '').includes(KEY_LINES[0]));
  const tok = await read(ws.root, w('tok.gif', Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(16), Buffer.from(TOKEN)])));
  assert.notEqual(tok.kind, 'image');
});

/**
 * Runs `fn` with fs.promises[name] doing `swap` once, just before the call that names `when` (the race of a check and
 * the open, made to happen every time).
 */
async function racing(name, when, swap, fn) {
  const original = fs.promises[name];
  let swapped = false;
  fs.promises[name] = async function (p, ...rest) {
    if (!swapped && String(p) === when) { swapped = true; swap(); }
    return original.call(this, p, ...rest);
  };
  try { return { got: await fn(), swapped: () => swapped }; } finally { fs.promises[name] = original; }
}

test('read and list: a folder swapped for a link between the check and the open is refused, never followed out', async (t) => {
  if (!ws.links) { t.skip('symlinks cannot be made here'); return; }
  const base = tmpDir('centaur-race-');
  const root = path.join(base, 'proj');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(root, 'sub', 'hosts.yml'), 'inside\n');
  fs.writeFileSync(path.join(outside, 'hosts.yml'), 'OUTSIDE\n');
  fs.writeFileSync(path.join(outside, 'only-outside.txt'), 'x\n');
  const real = fs.realpathSync.native(root);          // as the reader opens it: long names, not Windows' TEMP 8.3 spelling
  const swap = () => { fs.renameSync(path.join(root, 'sub'), path.join(root, 'sub-was')); fs.symlinkSync(outside, path.join(root, 'sub'), 'dir'); };
  const unswap = () => { fs.rmSync(path.join(root, 'sub')); fs.renameSync(path.join(root, 'sub-was'), path.join(root, 'sub')); };
  const env = { home: '/nonexistent-home', tmp: '/nonexistent-tmp' };

  const r = await racing('open', path.join(real, 'sub', 'hosts.yml'), swap, () => read(root, 'sub/hosts.yml', { env }));
  assert.ok(r.swapped(), 'the swap happened between the check and the open');
  assert.deepEqual([r.got.kind, r.got.why, r.got.text], ['refused', 'changed', undefined]);
  unswap();
  assert.equal((await read(root, 'sub/hosts.yml', { env })).text, 'inside\n', 'unswapped, the file reads');

  for (const name of ['open', 'opendir']) {
    const l = await racing(name, path.join(real, 'sub'), swap, () => list(root, 'sub', { env }));
    if (!l.swapped()) continue;                              // the listing did not go through this call
    unswap();
    assert.ok(!(l.got.entries ?? []).some((e) => e.name === 'only-outside.txt'), `${name}: the outside folder is not listed`);
    assert.equal(l.got.why, 'changed', name);
  }
  assert.deepEqual((await list(root, 'sub', { env })).entries.map((e) => e.name), ['hosts.yml']);
});

test('read and list: a file or folder swapped for another between the check and the open is refused where file ids pass 2^53, as NTFS gives them', async (t) => {
  const base = tmpDir('centaur-race-wide-');
  const root = path.join(base, 'proj');
  fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(root, 'other'), { recursive: true });
  fs.writeFileSync(path.join(root, 'a.txt'), 'checked\n');
  fs.writeFileSync(path.join(root, 'b.txt'), 'swapped in\n');
  fs.writeFileSync(path.join(root, 'other', 'only-other.txt'), 'x\n');
  const real = fs.realpathSync.native(root);
  const probe = await fs.promises.open(path.join(root, 'a.txt'));
  const handle = Object.getPrototypeOf(probe);
  await probe.close();
  wideFileIds(t, [[fs.promises, 'lstat'], [fs.promises, 'stat'], [handle, 'stat']]);
  const env = { home: '/nonexistent-home', tmp: '/nonexistent-tmp' };

  const swapFile = () => fs.renameSync(path.join(root, 'b.txt'), path.join(root, 'a.txt'));
  const r = await racing('open', path.join(real, 'a.txt'), swapFile, () => read(root, 'a.txt', { env }));
  assert.ok(r.swapped(), 'the swap happened between the check and the open');
  assert.deepEqual([r.got.kind, r.got.why, r.got.text], ['refused', 'changed', undefined]);

  const swapDir = () => { fs.renameSync(path.join(root, 'sub'), path.join(root, 'sub-was')); fs.renameSync(path.join(root, 'other'), path.join(root, 'sub')); };
  const unswapDir = () => { fs.renameSync(path.join(root, 'sub'), path.join(root, 'other')); fs.renameSync(path.join(root, 'sub-was'), path.join(root, 'sub')); };
  let tried = 0;
  for (const name of ['open', 'opendir']) {
    const l = await racing(name, path.join(real, 'sub'), swapDir, () => list(root, 'sub', { env }));
    if (!l.swapped()) continue;                              // the listing did not go through this call
    tried += 1;
    unswapDir();
    assert.equal(l.got.why, 'changed', name);
  }
  assert.ok(tried > 0, 'the folder was swapped at least once');
});

test('readTouched and tail: a folder on the way swapped for a link after the link check is refused', async (t) => {
  if (!ws.links) { t.skip('symlinks cannot be made here'); return; }
  const base = fs.realpathSync.native(tmpDir('centaur-race2-'));
  const dir = path.join(base, 'plans');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plan.md'), '# inside\n');
  fs.writeFileSync(path.join(outside, 'plan.md'), '# OUTSIDE\n');
  const swap = () => { fs.renameSync(dir, `${dir}-was`); fs.symlinkSync(outside, dir, 'dir'); };
  const unswap = () => { fs.rmSync(dir); fs.renameSync(`${dir}-was`, dir); };
  const file = path.join(dir, 'plan.md');
  const detail = { cwd: base, resume: { cwd: base }, files: [{ path: file, edits: 0, writes: 1 }] };
  const env = { home: '/nonexistent-home', tmp: '/nonexistent-tmp' };
  const r = await racing('open', file, swap, () => readTouched(detail, file, { env }));
  unswap();
  assert.ok(r.swapped());
  assert.deepEqual([r.got.kind, r.got.why], ['refused', 'changed']);
  assert.equal((await readTouched(detail, file, { env })).text, '# inside\n');

  const tasks = path.join(base, 'sid', 'tasks');
  const away = path.join(base, 'away');
  fs.mkdirSync(tasks, { recursive: true });
  fs.mkdirSync(away, { recursive: true });
  fs.writeFileSync(path.join(tasks, 'b1.output'), 'inside\n');
  fs.writeFileSync(path.join(away, 'b1.output'), 'OUTSIDE\n');
  const swapT = () => { fs.renameSync(tasks, `${tasks}-was`); fs.symlinkSync(away, tasks, 'dir'); };
  const o = await racing('open', path.join(tasks, 'b1.output'), swapT, () => tail(tasks, 'b1'));
  assert.ok(o.swapped());
  assert.deepEqual(o.got, { why: 'changed' });
});

// ── listing ─────────────────────────────────────────────────────────────────────────────────────
test('list: entries with kinds, sizes, reasons and heavy folders', async () => {
  const got = await list(ws.root, '');
  const by = Object.fromEntries(got.entries.map((e) => [e.name, e]));
  assert.equal(got.path, '');
  assert.equal(got.truncated, false);
  assert.equal(by.docs.kind, 'dir');
  assert.equal(by.node_modules.heavy, true);
  assert.equal(by['README.md'].kind, 'file');
  assert.equal(by['README.md'].size, fs.statSync(path.join(ws.root, 'README.md')).size);
  assert.equal(by.id_rsa.why, 'secret');
  assert.equal(by['.git'].why, 'secret_dir');
  assert.equal(by['.env'].mask, true);
  assert.equal(by['.env.example'].mask, true);        // ".env*": every name that starts with ".env"
  if (ws.links) {
    assert.equal(by['link-in'].kind, 'link');
    assert.equal(by['link-in'].target, 'docs/a.md');
    assert.equal(by['link-out'].why, 'link_outside');
    assert.equal(by['dir-out'].why, 'link_outside');
    assert.equal(by['loop-a'].why, 'loop');
  }
  if (ws.fifo) assert.deepEqual([by['notes.fifo.md'].kind, by['notes.fifo.md'].why], ['other', 'not_file']);
  if (ws.socket) assert.deepEqual([by['agent.sock'].kind, by['agent.sock'].why], ['other', 'not_file']);
  // Directories first, then names.
  const dirs = got.entries.filter((e) => e.kind === 'dir').length;
  assert.ok(got.entries.slice(0, dirs).every((e) => e.kind === 'dir'));
  assert.equal((await list(ws.root, 'docs')).entries.map((e) => e.name).join(), 'a.md');
  assert.equal((await list(ws.root, '.git')).why, 'secret_dir');
  assert.equal((await list(ws.root, '../outside')).why, 'traversal');
  assert.equal((await list(ws.root, 'README.md')).why, 'not_dir');
  if (ws.links) assert.equal((await list(ws.root, 'dir-out')).why, 'link_outside');
});

test('list: what an entry is comes from lstat, not from the directory listing — a link the listing types as a file or a folder is still a link', async (t) => {
  if (!ws.links) { t.skip('symlinks cannot be made here'); return; }
  // Node 20 on Windows (CI, windows-latest) listed dir-out, a link out of the workspace, without link_outside; a read of
  // it was refused all the same. Here the listing lies the same way on any platform.
  const opendir = fs.promises.opendir;
  t.after(() => { fs.promises.opendir = opendir; });
  const lying = (d) => ({ name: d.name, parentPath: d.parentPath, isSymbolicLink: () => false, isDirectory: () => d.name === 'dir-out', isFile: () => d.name !== 'dir-out',
    isFIFO: () => false, isSocket: () => false, isBlockDevice: () => false, isCharacterDevice: () => false });
  fs.promises.opendir = async (...a) => {
    const dir = await opendir(...a);
    return { async *[Symbol.asyncIterator]() { for await (const d of dir) yield d.isSymbolicLink() ? lying(d) : d; } };
  };
  const by = Object.fromEntries((await list(ws.root, '')).entries.map((e) => [e.name, e]));
  assert.deepEqual([by['link-in'].kind, by['link-in'].target], ['link', 'docs/a.md']);
  assert.deepEqual([by['link-out'].kind, by['link-out'].why], ['link', 'link_outside']);
  assert.deepEqual([by['dir-out'].kind, by['dir-out'].why], ['link', 'link_outside']);
  assert.equal(by['dir-out'].heavy, undefined);
});

test('read and list: a credential folder is refused through a root above it, wherever its trail of folder names starts', async () => {
  // The root is a project (one folder below the broad ones, one above the browser's profile); what opens through it is
  // judged by its own real path, as a root would be.
  const base = fs.realpathSync(tmpDir('centaur-credp-'));
  const home = path.join(base, 'home', 'u');
  const env = { home, tmp: '/nonexistent-tmp', state: path.join(home, '.centaur'), claude: path.join(home, '.claude') };
  const SECRET = '{"os_crypt":{"encrypted_key":"RFBBUEkBAAAA0Iyd3wEV0RGMegDAT8KX6wEAAACRbrowserkey"}}\n';
  const cases = [
    ['Library/Application Support/Google', 'Chrome/Default/Preferences', 'Chrome'],
    ['AppData/Local/Google', 'Chrome/User Data/Default/Preferences', 'Chrome/User Data'],
    ['AppData/Local/Microsoft', 'Edge/User Data/Local State', 'Edge/User Data'],
    ['AppData/Local/Google/Chrome', 'User Data/Local State', 'User Data'],
    ['AppData/Roaming', 'GitHub CLI/hosts.yml', null],                        // broad itself: not browsed at all
    ['.config/gh/..', 'gh/hosts.yml', null],
    // The other release channels, under their own folder names.
    ['Library/Application Support/Google', 'Chrome Canary/Default/Preferences', 'Chrome Canary'],
    ['Library/Application Support/Google', 'Chrome Beta/Default/Preferences', 'Chrome Beta'],
    ['Library/Application Support/Google', 'Chrome Dev/Default/Preferences', 'Chrome Dev'],
    ['AppData/Local/Google', 'Chrome SxS/User Data/Default/Preferences', 'Chrome SxS/User Data'],
    ['AppData/Local/Google', 'Chrome Beta/User Data/Default/Preferences', 'Chrome Beta/User Data'],
    ['AppData/Local/Google', 'Chrome Dev/User Data/Default/Preferences', 'Chrome Dev/User Data'],
    ['AppData/Local/Microsoft', 'Edge Beta/User Data/Default/Preferences', 'Edge Beta/User Data'],
    ['AppData/Local/Microsoft', 'Edge Dev/User Data/Local State', 'Edge Dev/User Data'],
    ['AppData/Local/Microsoft', 'Edge SxS/User Data/Local State', 'Edge SxS/User Data'],
    ['snap', 'chromium/common/chromium/Default/Preferences', 'chromium'],     // Ubuntu's Chromium, a snap
    ['.config/google-chrome-beta', 'Default/Preferences', null],              // refused as a root
    ['.config/google-chrome-unstable', 'Default/Preferences', null],
    ['.config/microsoft-edge-beta', 'Default/Preferences', null],
    ['.config/microsoft-edge-dev', 'Default/Preferences', null],
    ['Library/Application Support/Microsoft Edge Canary', 'Default/Preferences', null],
    ['.mozilla/firefox', 'abcd1234.dev-edition-default/logins.json', null],
    ['Library/Application Support/Firefox', 'Profiles/abcd1234.default-nightly/logins.json', null],
    ['AppData/Roaming/Mozilla', 'Firefox/Profiles/abcd1234.default-nightly/logins.json', null],
  ];
  for (const [rootRel, fileRel, folder] of cases) {
    const root = path.join(home, rootRel);
    const file = path.join(root, fileRel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, SECRET);
    fs.writeFileSync(path.join(path.dirname(file), 'notes.md'), 'a note\n');
    const r = await read(root, fileRel, { env });
    assert.equal(r.kind, 'refused', `${rootRel} → ${fileRel}: ${JSON.stringify(r)}`);
    assert.ok(!JSON.stringify(r).includes('browserkey'));
    assert.equal((await read(root, `${path.dirname(fileRel)}/notes.md`, { env })).kind, 'refused', `${rootRel}: a note beside it`);
    assert.ok((await list(root, path.dirname(fileRel), { env })).why, `${rootRel}: its folder is not listed`);
    if (folder) {
      assert.equal(r.why, 'secret_dir', rootRel);
      // The folder above it is listed, and says the profile folder would not open.
      const above = await list(root, path.posix.dirname(folder).replace(/^\.$/, ''), { env });
      assert.equal(above.entries.find((e) => e.name === path.posix.basename(folder))?.why, 'secret_dir', `${rootRel}: ${JSON.stringify(above)}`);
      assert.equal((await list(root, folder, { env })).why, 'secret_dir', `${rootRel}: ${folder}`);
    }
  }
  // A link inside the root to the profile folder is refused as that folder, followed or listed.
  if (POSIX) {
    const root = path.join(home, 'Library/Application Support/Google');
    fs.symlinkSync('Chrome/Default', path.join(root, 'profile'));
    assert.equal((await read(root, 'profile/Preferences', { env })).why, 'secret_dir');
    assert.equal((await list(root, '', { env })).entries.find((e) => e.name === 'profile')?.why, 'secret_dir');
  }
});

test('read and list: a real path over 1,024 characters is refused as not_a_path, however short the path inside the root (fail-closed)', { skip: process.platform !== 'linux' && 'macOS and Windows cap a path lower' }, async () => {
  // A root of 900 characters, whatever the temp folder's own length.
  const base = fs.realpathSync(tmpDir('centaur-long-'));
  let root = base;
  while (root.length < 900 - 201) root = path.join(root, 'p'.repeat(200));
  root = path.join(root, 'q'.repeat(900 - root.length - 1));
  const relDir = ['src', 'a'.repeat(100), 'b'.repeat(100)].join('/');
  fs.mkdirSync(path.join(root, relDir), { recursive: true });
  fs.writeFileSync(path.join(root, relDir, 'notes.md'), '# hello\n');
  fs.writeFileSync(path.join(root, 'short.md'), '# short\n');
  assert.ok(path.join(root, relDir, 'notes.md').length > 1024 && path.join(root, 'short.md').length <= 1024);
  const env = { home: '/nonexistent-home', tmp: '/nonexistent-tmp', state: '/nonexistent-state', claude: '/nonexistent-claude' };
  assert.deepEqual([(await read(root, `${relDir}/notes.md`, { env })).why, (await list(root, relDir, { env })).why], ['not_a_path', 'not_a_path']);
  assert.equal((await read(root, 'short.md', { env })).kind, 'markdown');
});

test('list: 20,000 entries are cut at 2,000, and listing them costs what listing 2,000 does', async () => {
  const make = (n) => {
    const dir = tmpDir('centaur-ws-many-');
    for (let i = 0; i < n; i += 1) fs.writeFileSync(path.join(dir, `f${String(i).padStart(5, '0')}.txt`), '');
    return { dir, n };
  };
  const large = make(20_000);
  const small = make(5_000);
  const got = await list(large.dir, '');
  assert.equal(got.entries.length, 2000);
  assert.equal(got.truncated, true);
  const g = await growthAsync(large, small, (x) => list(x.dir, ''), { slack: 1 });   // capped: 4x the entries, not 4x the time
  assert.ok(g.ok, g.detail);
});

// ── roots and the files a session wrote ─────────────────────────────────────────────────────────
const ENV = { home: '/home/user', tmp: '/tmp', state: '/home/user/.centaur', claude: '/home/user/.claude' };

test('rootsOf: the start and current directories, each with its kind', () => {
  const detail = { id: 's1', cwd: '/home/user', resume: { cwd: '/home/user/shop-api' } };
  assert.deepEqual(rootsOf(detail, ENV), [
    { path: '/home/user/shop-api', kind: 'project', why: null },
    { path: '/home/user', kind: 'broad', why: 'broad_root' },
  ]);
  assert.deepEqual(rootsOf({ cwd: '/', resume: { cwd: '/' } }, ENV), [{ path: '/', kind: 'broad', why: 'broad_root' }]);
  assert.deepEqual(rootsOf({ cwd: '/home/user/.ssh' }, ENV), [{ path: '/home/user/.ssh', kind: 'refused', why: 'refused_root' }]);
  assert.deepEqual(rootsOf({}, ENV), []);
});

test('touched: files the session changed, absolute, with what they are', () => {
  const detail = {
    cwd: '/work/shop-api', resume: { cwd: '/work/shop-api' },
    files: [
      { path: 'src/a.ts', reads: 1, edits: 2, writes: 0, last: 3, cwd: '/work/shop-api' },
      { path: '/tmp/claude-0/x/scratchpad/plan.md', reads: 0, edits: 0, writes: 1, last: 2 },
      { path: '/work/other/b.ts', reads: 0, edits: 1, writes: 0, last: 1 },
      { path: 'README.md', reads: 4, edits: 0, writes: 0, last: 9, cwd: '/work/shop-api' },          // only read: not here
    ],
  };
  assert.deepEqual(touched(detail, ENV), [
    { path: '/work/shop-api/src/a.ts', edits: 2, writes: 0, scratch: false, outside: false },
    { path: '/tmp/claude-0/x/scratchpad/plan.md', edits: 0, writes: 1, scratch: true, outside: true },
    { path: '/work/other/b.ts', edits: 1, writes: 0, scratch: false, outside: true },
  ]);
  const many = { cwd: '/w', files: Array.from({ length: 900 }, (_, i) => ({ path: `f${i}.md`, edits: 1, writes: 0, last: i, cwd: '/w' })) };
  assert.equal(touched(many, ENV).length, 500);
});

test('touched: a relative path is placed in the directory it was written from, not where the session is now', async () => {
  // The lead session's shape: an edit made in a worktree, kept as "src/cli/watch.js"; the session is in the main checkout now.
  const detail = {
    id: 's1', cwd: '/home/user/centaur-tower', resume: { cwd: '/home/user/centaur-tower' },
    files: [
      { path: 'src/cli/watch.js', edits: 3, writes: 0, last: 5, lastLine: 40 },
      { path: 'docs/notes.md', edits: 1, writes: 0, last: 6, lastLine: 90 },
      { path: 'lost.md', edits: 1, writes: 0, last: 1, lastLine: 7 },              // its record names no directory
      { path: '/abs/kept.md', edits: 1, writes: 0, last: 2, lastLine: 8 },
    ],
  };
  const asked = [];
  const cwdAt = async (line) => { asked.push(line); return { 40: '/home/user/centaur-tower/.claude/worktrees/watch', 90: '/home/user/centaur-tower' }[line] ?? null; };
  const placed = await placeFiles(detail, cwdAt);
  assert.deepEqual(asked.sort((a, b) => a - b), [7, 40, 90], 'only the relative paths are asked about');
  assert.deepEqual(touched(placed, ENV).map((f) => f.path), [
    '/home/user/centaur-tower/.claude/worktrees/watch/src/cli/watch.js', '/home/user/centaur-tower/docs/notes.md', '/abs/kept.md',
  ]);
  assert.deepEqual(touched(detail, ENV).map((f) => f.path), ['/abs/kept.md'], 'a relative path with no known directory is not listed');
  // The same file kept twice — relative while the session was in its folder, absolute from elsewhere — is listed once.
  const twice = { ...detail, files: [...detail.files, { path: '/home/user/centaur-tower/.claude/worktrees/watch/src/cli/watch.js', edits: 0, writes: 1, last: 9, lastLine: 95 }] };
  const merged = touched(await placeFiles(twice, cwdAt), ENV);
  assert.deepEqual(merged.filter((f) => f.path.endsWith('watch.js')).map((f) => [f.edits, f.writes]), [[3, 1]]);
  // A failing lookup places nothing and throws nothing.
  assert.deepEqual(touched(await placeFiles(detail, async () => { throw new Error('gone'); }), ENV).map((f) => f.path), ['/abs/kept.md']);
});

test('touched: an edited file is placed where its last edit was written from, a read of the same relative path since or not (E14)', async () => {
  const detail = { id: 's1', cwd: '/work/shop', resume: { cwd: '/work/shop/pkg' }, files: [{ path: 'src/a.js', edits: 1, writes: 0, reads: 1, last: 5, lastLine: 9, editCwd: '/work/shop' }] };
  const asked = [];
  const placed = await placeFiles(detail, async (line) => { asked.push(line); return '/work/shop/pkg'; });
  assert.deepEqual([asked, touched(placed, ENV).map((f) => f.path)], [[], ['/work/shop/src/a.js']]);
  // The session itself: an edit in /work/shop, a `cd pkg`, a read of pkg's src/a.js. The page and the cockpit's w window
  // name one file, the one edited.
  const f = fake({ cwd: '/work/shop' }).prompt('고쳐').tool('Edit', { file_path: '/work/shop/src/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' });
  f.tool('Bash', { command: 'cd pkg' }, { text: '' });
  f.cwd = '/work/shop/pkg';
  f.tool('Read', { file_path: '/work/shop/pkg/src/a.js' }, { text: 'x' }).end('봤습니다.');
  const s = load(f);
  const d = { id: f.id, cwd: s.cwd, resume: { cwd: s.cwdNow }, files: [...s.files.values()], story: buildStory(s), evidenceDetail: evidenceFor(s) };
  const page = touched(await placeFiles(d, async (line) => cwdAt(s, line)), ENV).map((x) => x.path);
  const cockpit = editsAfterCheck(d).files.map((x) => x.abs);
  assert.deepEqual([page, cockpit], [['/work/shop/src/a.js'], ['/work/shop/src/a.js']]);
});

test('readTouched: only a file the session wrote, never through a link, never a key', async (t) => {
  const plan = path.join(ws.outside, 'plan.md');
  fs.writeFileSync(plan, '# Plan\n');
  const detail = { cwd: ws.root, resume: { cwd: ws.root }, files: [{ path: plan, edits: 0, writes: 1 }, { path: path.join(ws.root, 'id_rsa'), edits: 1, writes: 0 }] };
  const env = { home: '/nonexistent-home', tmp: '/nonexistent-tmp' };
  const got = await readTouched(detail, plan, { env });
  assert.equal(got.kind, 'markdown');
  assert.equal(got.text, '# Plan\n');
  assert.equal((await readTouched(detail, path.join(ws.outside, 'notes.txt'), { env })).why, 'not_touched');
  assert.equal((await readTouched(detail, path.join(ws.root, 'id_rsa'), { env })).why, 'secret');
  if (!ws.links) { t.skip('symlinks cannot be made here'); return; }
  const through = path.join(ws.root, 'dir-out', 'plan.md');
  const linked = { ...detail, files: [{ path: through, edits: 0, writes: 1 }] };
  assert.equal((await readTouched(linked, through, { env })).why, 'link');
});

test('off Windows, a project whose path has a colon and files named aux.c or con.h are read like any other', { skip: !POSIX && 'such names cannot be made on Windows' }, async () => {
  const tb = fs.realpathSync.native(tmpDir('centaur-posix-'));
  const root = path.join(tb, 'runs', '2024-01-01T10:00:00');
  fs.mkdirSync(root, { recursive: true });
  const aux = path.join(root, 'aux.c');
  fs.writeFileSync(aux, 'int main(void) { return 0; }\n');
  fs.writeFileSync(path.join(root, 'con.h'), '#pragma once\n');
  const env = { home: '/nonexistent-home', tmp: '/nonexistent-tmp' };
  const listed = await list(root, '', { env });
  assert.equal(listed.why, undefined, JSON.stringify(listed).slice(0, 200));
  assert.deepEqual(listed.entries.map((e) => [e.name, e.kind === 'refused' ? e.why : 'ok']).sort(), [['aux.c', 'ok'], ['con.h', 'ok']]);
  assert.equal((await read(root, 'aux.c', { env })).text, 'int main(void) { return 0; }\n');
  const detail = { cwd: root, resume: { cwd: root }, files: [{ path: aux, edits: 1, writes: 0 }] };
  assert.equal((await readTouched(detail, aux, { env })).text, 'int main(void) { return 0; }\n');
});

test('readTouched: another spelling of a path is judged as the path it opens — //, \\\\?\\, a stream, a trailing dot, an 8.3 name', async () => {
  const tb = fs.realpathSync.native(tmpDir('centaur-tb-'));
  const settings = path.join(tb, 'home', '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, '{"note": "CLAUDE-DIR-CONTENT"}\n');
  const plan = path.join(tb, 'work', 'plan.md');
  fs.mkdirSync(path.dirname(plan), { recursive: true });
  fs.writeFileSync(plan, '# plan\n');
  const env = { home: path.join(tb, 'home'), tmp: '/nonexistent-tmp', claude: path.join(tb, 'home', '.claude') };
  // "//x" is "/x" on POSIX only; on Windows it begins a share name, and "\\?\C:\x" is "C:\x".
  const other = WIN ? `\\\\?\\${settings}` : `/${settings}`;
  const planTwin = WIN ? `\\\\?\\${plan}` : `//${plan}`;
  const spelled = [other, planTwin, 'C:\\proj\\.env::$DATA', 'C:\\proj\\.git.\\config', 'C:\\Users\\u\\SSH~1\\config', '\\\\?\\C:\\proj\\.env', '\\\\.\\pipe\\x'];
  const detail = { cwd: tb, resume: { cwd: tb }, files: spelled.map((p) => ({ path: p, edits: 1, writes: 0 })) };
  const why = async (p) => (await readTouched(detail, p, { env })).why;
  assert.equal(await why(other), 'secret_dir', 'the Claude directory, however it is spelled');
  assert.equal(await why(settings), 'secret_dir');
  assert.equal(await why('C:\\proj\\.env::$DATA'), 'stream');
  assert.equal(await why('C:\\proj\\.git.\\config'), 'trailing');
  // An 8.3 name is kept as written (Windows puts them in TEMP) and judged again as its real path, in long names; here
  // nothing is there. That "SSH~1" is ".ssh" is known only to the disk: see the samePlace test.
  assert.equal(await why('C:\\Users\\u\\SSH~1\\config'), 'missing');
  assert.equal(await why('\\\\.\\pipe\\x'), 'unc');
  // "\\?\C:\proj\.env" is "C:\proj\.env": masked, as that name is (here it does not exist).
  assert.equal(await why('\\\\?\\C:\\proj\\.env'), 'missing');
  // A plain file written under another spelling opens under its one spelling.
  const got = await readTouched(detail, planTwin, { env });
  assert.deepEqual([got.kind, got.text], ['markdown', '# plan\n']);
  assert.equal((await readTouched(detail, plan, { env })).text, '# plan\n');
  assert.ok(touched(detail, env).some((f) => f.path === plan), 'listed as its one spelling');
});

test('samePlace: a real path is the checked one when only 8.3 names (Windows) or case differ, never a link\'s target', () => {
  const tmp = 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\w\\plan.md';
  assert.ok(samePlace('C:\\Users\\runneradmin\\AppData\\Local\\Temp\\w\\plan.md', tmp, true), 'TEMP of a long user name');
  assert.ok(samePlace('C:\\Users\\me\\.claude\\settings.json', 'C:\\Users\\me\\CLAUDE~1\\settings.json', true), 'then judged as .claude');
  assert.ok(samePlace('c:\\proj\\Plan.md', 'C:\\proj\\plan.md', true));
  assert.ok(!samePlace('C:\\Users\\me\\.ssh\\config', 'C:\\proj\\docs\\config', true), 'a link to elsewhere');
  assert.ok(!samePlace('C:\\elsewhere\\x\\plan.md', 'C:\\proj\\plan.md', true), 'a junction one level deeper');
  assert.ok(!samePlace('C:\\proj\\other.md', 'C:\\proj\\PLAN~1.MD', false), 'off Windows an 8.3 name is a name');
  assert.equal(samePlace('/proj/Plan.md', '/proj/plan.md', false), WIN || process.platform === 'darwin', 'case is one where the file system folds it');
  // On a mapped network drive (H: → \\srv\share) or a SUBST drive (X: → C:\target), libuv's realpath names the drive's
  // target. Given the drive's own real path, only that part may differ.
  assert.ok(samePlace('\\\\srv\\share\\proj\\plan.md', 'H:\\proj\\plan.md', true, '\\\\srv\\share\\'), 'a mapped network drive');
  assert.ok(samePlace('C:\\target\\proj\\plan.md', 'X:\\proj\\plan.md', true, 'C:\\target'), 'a SUBST drive');
  assert.ok(samePlace('\\\\SRV\\Share\\Proj\\PLAN~1.MD', 'h:\\proj\\PLAN~1.MD', true, '\\\\srv\\share'), 'case and 8.3 names as before');
  assert.ok(!samePlace('\\\\srv\\share\\other\\plan.md', 'H:\\proj\\plan.md', true, '\\\\srv\\share\\'), 'a link below the drive');
  assert.ok(!samePlace('\\\\srv\\share\\x\\proj\\plan.md', 'H:\\proj\\plan.md', true, '\\\\srv\\share\\'), 'one level deeper');
  assert.ok(!samePlace('\\\\srv\\share\\proj\\plan.md', 'H:\\proj\\plan.md', true), 'without the drive\'s real path');
  assert.ok(!samePlace('\\\\srv\\share\\proj\\plan.md', 'H:\\proj\\plan.md', false, '\\\\srv\\share\\'), 'off Windows');
});

/**
 * A job output whose last 72 KiB (the window tail() reads) begins `into` bytes inside `secret`, followed by `after`
 * repeated until the file ends exactly there.
 */
function windowInside(dir, name, secret, into, after) {
  const head = `${'x'.repeat(100 * 1024)}\n`;
  const rest = 72 * 1024 - (Buffer.byteLength(secret) - into);
  let tailPart = '';
  while (Buffer.byteLength(tailPart) + Buffer.byteLength(after) <= rest - 2) tailPart += after;
  tailPart += `${'y'.repeat(rest - Buffer.byteLength(tailPart) - 1)}\n`;
  fs.writeFileSync(path.join(dir, `${name}.output`), head + secret + tailPart);
}

test('tail: a window that starts inside a secret shows no piece of it, even when masking or cleaning leaves under 64 KiB', async () => {
  const tasks = path.join(tmpDir('centaur-tail-'), 'sid', 'tasks');
  fs.mkdirSync(tasks, { recursive: true });
  // Inside a private key (the 10th line of its body), then bearer tokens that redact() shrinks to a word each.
  const jwt = `Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.${'QUJD'.repeat(175)}.${'c2ln'.repeat(10)}\n`;
  windowInside(tasks, 'k1', `${KEY}\n`, 36 + 9 * 73 + 30, jwt);
  const k = await tail(tasks, 'k1');
  assert.equal(k.truncated, true);
  assert.ok(Buffer.byteLength(k.text) < 64 * 1024, 'masking left less than the window');
  for (const line of KEY_LINES) assert.ok(!k.text.includes(line.slice(-24)), `no piece of ${line.slice(0, 12)}…`);
  assert.ok(!k.text.includes('-----END'), 'the END line goes with the key');
  assert.ok(!k.text.includes('eyJ'), 'the tokens after it are masked');
  // Inside a token (a piece redact() cannot know), then coloured lines that cleaning shrinks.
  windowInside(tasks, 't1', `token: ${TOKEN}\n`, 7 + 10, '\u001b[32m\u001b[1mPASS\u001b[0m \u001b[2mtest/a.js\u001b[0m\n');
  const t = await tail(tasks, 't1');
  assert.ok(Buffer.byteLength(t.text) < 64 * 1024, 'cleaning left less than the window');
  assert.ok(!t.text.includes(TOKEN.slice(10, 30)), 'the piece of the token is dropped with its line');
  assert.ok(t.text.startsWith('PASS test/a.js\n'), 'the text starts at a whole line');
});

// ── a job's output ──────────────────────────────────────────────────────────────────────────────
test('outputOf and tail: only <session>/tasks/<taskId>.output, its last 64 KiB, colours dropped, controls marked', async (t) => {
  const sid = '0000aaaa-1111-4222-8333-444455556666';
  const tasks = path.join(tmpDir('centaur-tasks-'), sid, 'tasks');
  fs.mkdirSync(tasks, { recursive: true });
  const out = path.join(tasks, 'b7x2k9.output');
  fs.writeFileSync(out, `${'early line\n'.repeat(10_000)}${ESC}[32mPASS${ESC}[0m test/a.js\r\nsecret ghp_abcdefghijklmnopqrstuvwxyz0123456789AB\n${ESC}]0;title${String.fromCharCode(7)}\n[exited with code 0]\n`);
  const detail = { id: sid, jobs: { shells: [
    { taskId: 'b7x2k9', outputPath: out },
    { taskId: 'bad1', outputPath: path.join(tasks, 'other.output') },
    { taskId: 'bad2', outputPath: path.join(path.dirname(tasks), 'bad2.output') },
    { taskId: 'bad3', outputPath: path.join(tmpDir('centaur-tasks-'), 'not-the-session', 'tasks', 'bad3.output') },
  ] } };
  const at = outputOf(detail, 'b7x2k9');
  assert.deepEqual(at, { tasksDir: tasks });
  const got = await tail(at.tasksDir, 'b7x2k9');
  assert.equal(got.truncated, true);
  assert.ok(Buffer.byteLength(got.text) <= 64 * 1024);
  assert.ok(got.text.startsWith('early line\n'), 'cut at a line break');
  assert.ok(got.text.includes('PASS test/a.js\n'));
  assert.ok(got.text.includes('⟨U+001B⟩]0;title⟨U+0007⟩'));
  assert.ok(!got.text.includes(ESC));
  assert.ok(!got.text.includes('ghp_'));
  assert.ok(got.text.endsWith('[exited with code 0]\n'));
  assert.equal(got.size, fs.statSync(out).size);
  assert.deepEqual(outputOf(detail, 'bad1'), { why: 'bad_output' });
  assert.deepEqual(outputOf(detail, 'bad2'), { why: 'bad_output' });
  assert.deepEqual(outputOf(detail, 'bad3'), { why: 'bad_output' });
  assert.deepEqual(outputOf(detail, 'nope'), { why: 'no_output' });
  assert.deepEqual(outputOf(detail, '../x'), { why: 'no_output' });
  assert.deepEqual(outputOf({ id: sid }, 'b7x2k9'), { why: 'no_output' });          // before the jobs data exists
  assert.deepEqual(await tail(tasks, '../../etc/passwd'), { why: 'bad_output' });
  assert.deepEqual(await tail(tasks, 'missing1'), { why: 'missing' });
  if (POSIX) {
    spawnFifo(path.join(tasks, 'fifo1.output'));
    assert.deepEqual(await tail(tasks, 'fifo1'), { why: 'not_file' });
  }
  if (!ws.links) { t.skip('symlinks cannot be made here'); return; }
  fs.symlinkSync(path.join(ws.root, 'README.md'), path.join(tasks, 'agent1.output'));   // an agent's output is a link to its transcript
  assert.deepEqual(await tail(tasks, 'agent1'), { why: 'link' });
});

function spawnFifo(file) {
  fs.writeFileSync(file, '');
  assert.ok(swapForFifo(file));
}

// ── the routes ──────────────────────────────────────────────────────────────────────────────────
class FakeHttpError extends Error {
  constructor(status, message, { close, ...said } = {}) { super(message); this.status = status; this.said = said; }
}
const SID = '0000bbbb-1111-4222-8333-444455556666';
/** A route context as the door builds one (D31), over one session. */
function ctxFor(detail, policy = {}) {
  return {
    index: { detail: async (id) => (id === detail.id ? detail : null) },
    state: { home: '/nonexistent-state' }, policy: () => policy, HttpError: FakeHttpError, actor: { kind: 'page', id: 'page', label: '페이지' },
    requireSession: (id) => { if (id !== detail.id) throw new FakeHttpError(404, 'unknown session', { code: 'unknown_session' }); return id; },
  };
}
async function call(name, ctx, params, query = {}) {
  const route = routes().find((r) => r.name === name);
  try { return { status: 200, ...(await route.run(ctx, { params, query: new URLSearchParams(query), headers: {} })) }; } catch (err) {
    assert.ok(err instanceof FakeHttpError, `${name} threw ${err.stack}`);
    return { status: err.status, body: { error: err.message, ...err.said } };
  }
}

test('every reason a refusal can give, and every refusal code, is worded in Korean and English', async () => {
  const { t, setLang, getLang } = await import('../../web/js/i18n.js');
  const was = getLang();
  const WHYS = ['not_a_path', 'absolute', 'drive', 'unc', 'stream', 'bad_char', 'trailing', 'device', 'short_name', 'traversal', 'outside', 'link_outside', 'link', 'loop',
    'secret', 'secret_dir', 'not_file', 'not_dir', 'missing', 'unreadable', 'broad_root', 'refused_root', 'unknown_root', 'not_touched', 'too_large', 'not_text', 'no_output', 'bad_output', 'changed'];
  // Every word the reader can say comes from these modules; each must be in the list above.
  const src = ['src/core/pathpolicy.js', 'src/store/workspace.js', 'src/server/routes/workspace.js'].map((f) => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')).join('\n');
  const said = new Set([...src.matchAll(/\bwhy: '([a-z_]+)'/g), ...src.matchAll(/return '([a-z_]+)';/g), ...src.matchAll(/why === '([a-z_]+)'/g)].map((m) => m[1]));
  for (const w of said) if (!['project', 'broad', 'refused', 'refuse', 'mask', 'show', 'markdown', 'image', 'text', 'env', 'json'].includes(w)) assert.ok(WHYS.includes(w), `"${w}" is not worded`);
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const w of WHYS) assert.notEqual(t(`ws.why.${w}`), `ws.why.${w}`, `${lang}: ws.why.${w}`);
    for (const code of ['workspace_off', 'path_refused', 'too_large', 'not_text', 'output_refused']) assert.notEqual(t(`err.code.${code}`), `err.code.${code}`, `${lang}: ${code}`);
  }
  setLang(was);
});

test('routes: four reads, read-sensitive, loopback only unless workspace.remote, for the page and the terminals', () => {
  const list = routes();
  assert.deepEqual(list.map((r) => [r.name, r.method, r.path]), [
    ['workspace.roots', 'GET', '/api/sessions/:id/workspace'],
    ['workspace.list', 'GET', '/api/sessions/:id/workspace/list'],
    ['workspace.file', 'GET', '/api/sessions/:id/workspace/file'],
    ['workspace.output', 'GET', '/api/sessions/:id/jobs/:taskId/output'],
  ]);
  for (const r of list) {
    assert.equal(r.scope, 'read-sensitive');
    assert.equal(r.remote, 'workspace.remote');
    assert.deepEqual(r.actors, ['page', 'console', 'terminal']);
  }
});

test('routes: what a page asks and what it is told — files, refusals with code and reason, the policy', async () => {
  const plan = path.join(ws.outside, 'route-plan.md');
  fs.writeFileSync(plan, '# Route plan\n');
  const detail = { id: SID, cwd: ws.root, resume: { cwd: ws.root }, files: [{ path: plan, edits: 0, writes: 1 }] };
  const ctx = ctxFor(detail);
  const p = { id: SID };

  const roots = await call('workspace.roots', ctx, p);
  assert.equal(roots.status, 200);
  assert.deepEqual(roots.body.roots, [{ path: ws.root, kind: 'project', why: null }]);
  assert.deepEqual(roots.body.touched.map((f) => f.path), [plan]);
  assert.equal(roots.body.maxFileKiB, 1024);

  const listed = await call('workspace.list', ctx, p, { root: ws.root, path: 'docs' });
  assert.equal(listed.status, 200);
  assert.deepEqual([listed.body.root, listed.body.path, listed.body.entries.map((e) => e.name)], [ws.root, 'docs', ['a.md']]);
  assert.deepEqual((await call('workspace.list', ctx, p, { root: '/', path: '' })).body, { error: 'this path is not opened (unknown_root)', code: 'path_refused', why: 'unknown_root' });
  assert.equal((await call('workspace.list', ctx, p, { root: ws.root, path: '.git' })).body.why, 'secret_dir');

  const file = await call('workspace.file', ctx, p, { root: ws.root, path: 'README.md' });
  assert.equal(file.status, 200);
  assert.equal(file.body.kind, 'markdown');
  const cases = [
    [{ path: 'id_rsa' }, 403, 'path_refused', 'secret'],
    [{ path: '../outside/notes.txt' }, 403, 'path_refused', 'traversal'],
    [{ path: 'missing.md' }, 404, 'path_refused', 'missing'],
    [{ path: 'huge.log' }, 413, 'too_large', 'too_large'],
    [{ path: 'blob.bin' }, 415, 'not_text', 'not_text'],
  ];
  for (const [q, status, code, why] of cases) {
    const got = await call('workspace.file', ctx, p, { root: ws.root, ...q });
    assert.deepEqual([q.path, got.status, got.body.code, got.body.why, got.body.text], [q.path, status, code, why, undefined]);
  }
  assert.equal((await call('workspace.file', ctx, p, { root: ws.root, path: 'blob.bin' })).body.size, fs.statSync(path.join(ws.root, 'blob.bin')).size);

  const t = await call('workspace.file', ctx, p, { touched: plan });
  assert.deepEqual([t.status, t.body.touched, t.body.text], [200, plan, '# Route plan\n']);
  assert.equal((await call('workspace.file', ctx, p, { touched: path.join(ws.root, 'README.md') })).body.why, 'not_touched');

  // The policy: a smaller whole-file size, and the viewer off.
  const small = await call('workspace.file', ctxFor(detail, { workspace: { maxFileKiB: 64 } }), p, { root: ws.root, path: 'big.log' });
  assert.ok(small.body.truncated && Buffer.byteLength(small.body.text) <= 64 * 1024);
  const off = ctxFor(detail, { workspace: { enabled: false } });
  for (const name of ['workspace.roots', 'workspace.list', 'workspace.file', 'workspace.output']) {
    const got = await call(name, off, { id: SID, taskId: 'b1' }, { root: ws.root, path: 'README.md' });
    assert.deepEqual([name, got.status, got.body.code], [name, 403, 'workspace_off']);
  }
  assert.equal((await call('workspace.roots', ctx, { id: 'other' })).status, 404);
});

test('routes: a file the session wrote from another directory is listed and opened where it was written', async () => {
  const wt = path.join(ws.outside, 'worktree');
  fs.mkdirSync(path.join(wt, 'src'), { recursive: true });
  fs.mkdirSync(path.join(ws.root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'src', 'w.js'), 'the worktree file\n');
  fs.writeFileSync(path.join(ws.root, 'src', 'w.js'), 'the main checkout file\n');
  // The model keeps "src/w.js" (relative to the worktree it was in then); the session is in the main checkout now.
  const detail = { id: SID, cwd: ws.root, resume: { cwd: ws.root }, files: [{ path: 'src/w.js', edits: 2, writes: 0, last: 1, lastLine: 12 }] };
  const ctx = ctxFor(detail);
  const asked = [];
  ctx.index.raw = async (id, range) => {
    asked.push([id, range.from, range.to]);
    return id === SID && range.from === 12 ? [{ line: 12, record: { type: 'assistant', cwd: wt, timestamp: '2026-01-01T00:00:00Z', message: { role: 'assistant', content: [] } } }] : [];
  };
  const roots = await call('workspace.roots', ctx, { id: SID });
  assert.deepEqual(asked, [[SID, 12, 12]]);
  assert.deepEqual(roots.body.touched.map((f) => f.path), [path.join(wt, 'src', 'w.js')]);
  const got = await call('workspace.file', ctx, { id: SID }, { touched: path.join(wt, 'src', 'w.js') });
  assert.deepEqual([got.status, got.body.text], [200, 'the worktree file\n']);
  assert.equal((await call('workspace.file', ctx, { id: SID }, { touched: path.join(ws.root, 'src', 'w.js') })).body.why, 'not_touched');
});

test('routes: a broad or refused directory is not browsed, and says why', async () => {
  const detail = { id: SID, cwd: '/', resume: { cwd: '/' }, files: [] };
  assert.equal((await call('workspace.list', ctxFor(detail), { id: SID }, { root: '/', path: 'etc' })).body.why, 'broad_root');
  assert.equal((await call('workspace.file', ctxFor(detail), { id: SID }, { root: '/', path: 'etc/passwd' })).body.why, 'broad_root');
  const keys = { id: SID, cwd: path.join(ws.root, '.ssh'), files: [] };
  assert.equal((await call('workspace.list', ctxFor(keys), { id: SID }, { root: keys.cwd, path: '' })).body.why, 'refused_root');
  // A directory that is a link to a broad one is broad.
  if (ws.links) {
    const home = tmpDir('centaur-home-link-');
    const linked = path.join(home, 'looks-like-a-project');
    fs.symlinkSync(path.parse(home).root, linked, 'dir');
    const d2 = { id: SID, cwd: linked, resume: { cwd: linked }, files: [] };
    assert.equal((await call('workspace.list', ctxFor(d2), { id: SID }, { root: linked, path: '' })).body.why, 'broad_root');
  }
});

test('routes: a job output, and what is not one', async () => {
  const tasks = path.join(tmpDir('centaur-tasks-'), SID, 'tasks');
  fs.mkdirSync(tasks, { recursive: true });
  fs.writeFileSync(path.join(tasks, 'b9.output'), `${ESC}[31mFAIL${ESC}[0m\n`);
  const detail = { id: SID, cwd: ws.root, jobs: { shells: [{ taskId: 'b9', outputPath: path.join(tasks, 'b9.output') }, { taskId: 'b8', outputPath: path.join(tasks, 'x.output') }] } };
  const ctx = ctxFor(detail);
  const ok = await call('workspace.output', ctx, { id: SID, taskId: 'b9' });
  assert.deepEqual([ok.status, ok.body.taskId, ok.body.text, ok.body.truncated], [200, 'b9', 'FAIL\n', false]);
  assert.deepEqual((await call('workspace.output', ctx, { id: SID, taskId: 'b8' })).body, { error: 'this output is not opened (bad_output)', code: 'output_refused', why: 'bad_output' });
  assert.equal((await call('workspace.output', ctx, { id: SID, taskId: 'nope' })).status, 404);
});

test('touched: a file under "~" is listed once and as it was written, wherever the session stood', async () => {
  const listed = async (f, theirs = []) => {
    const s = load(f);
    const d = { id: f.id, cwd: s.cwd, resume: { cwd: s.cwdNow }, files: [...s.files.values()], filesOwn: changedRowsOf(s).own, filesByAgents: theirs };
    return touched(await placeFiles(d, async (line) => cwdAt(s, line)), ENV).map((x) => [x.path, x.edits, x.scratch, x.outside]);
  };
  const edit = (cwd, ...files) => files.reduce((f, file_path) => f.tool('Edit', { file_path, old_string: 'a', new_string: 'b' }, { text: 'ok' }), fake({ cwd }).prompt('go')).end('끝');
  for (const cwd of ['C:\\Repo', '\\\\srv\\share\\repo', '/work/shop']) assert.deepEqual(await listed(edit(cwd, '~/Notes.md')), [['~/Notes.md', 1, false, true]], `counted, from ${cwd}`);
  const by = [{ path: '~/notes.md', abs: '~/notes.md', edits: 2, writes: 0, added: 2, removed: 2, last: 5, agents: 1 }];
  assert.deepEqual(await listed(edit('C:\\Repo', '~/Notes.md'), by), [['~/Notes.md', 3, false, true]], 'on a drive its case tells no two files apart, a subagent\'s spelling either');
  assert.deepEqual(await listed(edit('/work/shop', '~/Notes.md'), by), [['~/notes.md', 2, false, true], ['~/Notes.md', 1, false, true]], 'on POSIX it does');
  // A scratch file is not counted: it comes from the session's own list, and no directory places it either.
  for (const cwd of ['C:\\Repo', '/work/shop']) assert.deepEqual(await listed(edit(cwd, '~/.claude/x.md')), [['~/.claude/x.md', 1, true, true]], `scratch, from ${cwd}`);
  // A folder of the session's directory whose name begins with "~" is its own: that list keeps its path cut short.
  assert.deepEqual(await listed(edit('/work/shop', '/work/shop/~x/.claude/a.md')), [['/work/shop/~x/.claude/a.md', 1, true, false]]);
  // One whose name is "~" alone is cut short to what a path of the home directory is: the count says which it was.
  for (const [cwd, file] of [['/work/shop', '/work/shop/~/notes.md'], ['C:\\Repo', 'C:\\Repo\\~\\Notes.md'], ['\\\\srv\\share\\repo', '\\\\srv\\share\\repo\\~\\Notes.md']]) {
    assert.deepEqual(await listed(edit(cwd, file)), [[file, 1, false, false]], `in a folder "~" of ${cwd}`);
  }
  assert.deepEqual((await listed(edit('/work/shop', '/work/shop/~/notes.md', '~/notes.md'))).sort(), [['/work/shop/~/notes.md', 1, false, false], ['~/notes.md', 1, false, true]], 'both: two files, a row each');
});

test('routes: through the tower — the registry loads them, a request without credentials gets 401, the page reads a file', async (t) => {
  const { runTower } = await import('../../src/cli/tower.js');
  const { FakeSession, writeTree } = await import('../../src/demo/fabricate.js');
  const claude = tmpDir('centaur-claude-');
  const s = new FakeSession({ id: SID, cwd: ws.root, start: Date.now() - 60_000 });
  s.prompt('문서를 정리해 줘').tool('Write', { file_path: path.join(ws.root, 'docs', 'a.md'), content: '# A\n' }).end('정리했습니다.');
  writeTree(claude, [s]);
  const app = await runTower({ root: [claude], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  const base = `http://127.0.0.1:${app.port}`;
  const q = new URLSearchParams({ root: ws.root, path: 'README.md' });
  const anon = await fetch(`${base}/api/sessions/${SID}/workspace/file?${q}`);
  assert.equal(anon.status, 401);
  const res = await fetch(`${base}/api/sessions/${SID}/workspace/file?${q}`, { headers: { 'x-centaur-token': app.token } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal((await res.json()).kind, 'markdown');
  const key = await fetch(`${base}/api/sessions/${SID}/workspace/file?${new URLSearchParams({ root: ws.root, path: 'id_rsa' })}`, { headers: { 'x-centaur-token': app.token } });
  assert.deepEqual([key.status, (await key.json()).code], [403, 'path_refused']);
  const roots = await (await fetch(`${base}/api/sessions/${SID}/workspace`, { headers: { 'x-centaur-token': app.token } })).json();
  assert.deepEqual(roots.touched.map((f) => f.path), [path.join(ws.root, 'docs', 'a.md')]);
});

test('touched lists the files only subagents changed, and opens them under the same refusals', async () => {
  const write = (name, text = 'x\n') => { const p = path.join(ws.root, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
  const mine = write('src/mine.js');
  const theirs = write('src/theirs.js', 'theirs\n');
  const env = { home: '/nonexistent-home', tmp: '/nonexistent-tmp', claude: path.join(ws.root, '.claude') };
  const by = (abs, edits = 1) => ({ path: path.relative(ws.root, abs), abs, edits, writes: 0, added: 1, removed: 1, last: 5, agents: 1 });
  const own = [{ abs: mine, edits: 1, writes: 1, last: 4, line: 3 }];
  const refused = [write('id_rsa'), write('.ssh/config'), write('.claude/worktrees/w/a.js')];
  const detail = { cwd: ws.root, resume: { cwd: ws.root }, files: [{ path: mine, edits: 1, writes: 1, last: 4 }], filesOwn: own, filesByAgents: [by(mine), by(theirs), ...refused.map((p) => by(p))] };
  const rows = touched(detail, env);
  assert.deepEqual(rows.filter((x) => !refused.includes(x.path)), [
    { path: mine, edits: 2, writes: 1, scratch: false, outside: false },
    { path: theirs, edits: 1, writes: 0, scratch: false, outside: false, byAgents: true },
  ], 'one the session changed too is its own row, the counts together');
  assert.equal((await readTouched(detail, theirs, { env })).text, 'theirs\n');
  assert.deepEqual(await Promise.all(refused.map(async (p) => (await readTouched(detail, p, { env })).why)), ['secret', 'secret_dir', 'secret_dir']);
  assert.equal((await readTouched(detail, path.join(ws.root, 'README.md'), { env })).why, 'not_touched');
  if (!ws.links) return;
  const through = path.join(ws.root, 'dir-out', 'notes.txt');
  assert.equal((await readTouched({ ...detail, filesByAgents: [by(through)] }, through, { env })).why, 'link');
});

test('the roots route says how many files there are where the list is cut', async () => {
  const detail = { id: SID, cwd: ws.root, resume: { cwd: ws.root }, files: [], filesOwn: [], filesByAgents: Array.from({ length: 620 }, (_, i) => ({ path: `f${i}.js`, abs: path.join(ws.root, `f${i}.js`), edits: 1, writes: 0, added: 1, removed: 0, last: i, agents: 1 })) };
  const { body } = await call('workspace.roots', ctxFor(detail), { id: SID });
  assert.deepEqual([body.touched.length, body.touchedTotal], [500, 620]);
});

test('a file only a subagent wrote opens where the session stands in a broad folder, and what the page says of that folder, of a file not listed and of a snapshot names the subagents too', async () => {
  const theirs = path.join(ws.root, 'docs', 'a.md');
  const env = { home: ws.root, tmp: '/nonexistent-tmp', state: path.join(ws.root, '.centaur'), claude: path.join(ws.root, '.claude') };
  const detail = { cwd: ws.root, resume: { cwd: ws.root }, files: [], filesOwn: [], filesByAgents: [{ path: 'docs/a.md', abs: theirs, edits: 1, writes: 0, added: 1, removed: 1, last: 5, agents: 1 }] };
  assert.deepEqual(rootsOf(detail, env).map((r) => r.kind), ['broad']);
  assert.equal((await readTouched(detail, theirs, { env })).kind, 'markdown');
  assert.equal((await readTouched(detail, path.join(ws.root, 'README.md'), { env })).why, 'not_touched');
  const { t, setLang, getLang } = await import('../../web/js/i18n.js');
  const was = getLang();
  const [ko, en] = ['ko', 'en'].map((lang) => { setLang(lang); return ['ws.root.broad', 'ws.why.not_touched', 'wsv.snapshot'].map((k) => t(k)); });
  setLang(was);
  assert.deepEqual(ko, [
    '너무 넓은 폴더 — 이 세션과 서브에이전트가 쓴 파일만 엽니다',
    '이 세션과 서브에이전트가 만진 파일의 목록에 없습니다',
    '스냅샷에는 작업 공간 보기가 없습니다 — 세션이 읽고 바꾼 파일과 서브에이전트가 바꾼 파일의 목록만 있습니다.',
  ]);
  assert.deepEqual(en, [
    'Too broad a folder — only files this session and its subagents wrote open',
    'Not on the list of files this session and its subagents touched',
    'A snapshot has no workspace viewer — only the list of files the session read and changed and those its subagents changed.',
  ]);
});

test('one file\'s edits say that the turn of a subagent\'s call is inferred, and the session\'s own as they did', async () => {
  // The page's modules, drawn without a browser: a template keeps what it was given, and its words are read back.
  const noop = () => {};
  globalThis.window ??= {
    preact: { h: noop, render: noop }, htm: { bind: () => (strings, ...values) => ({ strings: [...strings], values }) },
    preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop }, addEventListener: noop,
  };
  globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
  globalThis.location ??= { hash: '' };
  globalThis.document ??= { addEventListener: noop };
  const { Call } = await import('../../web/js/workspace.js');
  const { setLang, getLang } = await import('../../web/js/i18n.js');
  const textOf = (node) => (Array.isArray(node) ? node.map(textOf).join('') : Array.isArray(node?.strings) ? node.strings.map((s, i) => s + textOf(node.values[i])).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : '');
  const turn = (c) => /<span>([^<]*)<\/span>/.exec(textOf(Call({ c: { tool: 'Edit', line: 4, ...c }, plan: { folded: true, edits: 1, key: '4' } })))?.[1] ?? null;
  const was = getLang();
  for (const [lang, own, theirs] of [['ko', '턴 2', '턴 2 (추정)'], ['en', 'turn 2', 'turn 2 (inferred)']]) {
    setLang(lang);
    assert.deepEqual([turn({ turn: 2 }), turn({ turn: 2, turnBy: 'time', agentId: 'a1' }), turn({ turn: null, agentId: 'a1' })], [own, theirs, null], lang);
  }
  setLang(was);
});
