// A hostile workspace, made at test time (the explorer's viewers/ws/proj, plus what cannot be committed: a FIFO, a
// Unix socket, a hard link, a symlink loop). Links, FIFOs and sockets are made where the platform allows them; what
// was made is reported, so a test skips what this machine cannot hold (no FIFO on Windows; symlinks there need
// Developer Mode or an administrator).
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** A private key as `ssh-keygen` writes one (the material is filler: it only has to look like a key to redact()). */
export const KEY = ['-----BEGIN OPENSSH PRIVATE KEY-----',
  ...Array.from({ length: 24 }, (_, i) => `b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW${String(i).padStart(2, '0')}`),
  '-----END OPENSSH PRIVATE KEY-----'].join('\n');
/** A token redact() knows (a GitHub personal token); its first ten characters alone it does not. */
export const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789AB';
/** Each line of the key's material, to look for in what was shown. */
export const KEY_LINES = KEY.split('\n').slice(1, -1);

const tryLink = (target, at, type) => { try { fs.symlinkSync(target, at, type); return true; } catch { return false; } };

/**
 * @param {string} base an empty directory
 * @returns {Promise<{root:string, outside:string, links:boolean, fifo:boolean, socket:boolean, hardlink:boolean, close:()=>Promise<void>}>}
 */
export async function buildWorkspace(base) {
  const root = path.join(base, 'proj');
  const outside = path.join(base, 'outside');
  const w = (rel, data) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'notes.txt'), 'outside the workspace\n');

  w('README.md', '# Project\n\nSee [the docs](docs/a.md).\n');
  w('docs/a.md', '# A\n\nText of A.\n');
  w('.env', '# local\nDB_PASSWORD=hunter2\nexport API_KEY = "abc123"\n');
  w('.env.example', 'DB_PASSWORD=\nAPI_KEY=<your-key>\nPORT=3000\n');
  w('.env.local', 'TOKEN=t0ps3cret\n');
  w('upper/.ENV', 'SECRET_VALUE=very-secret\n');
  w('id_rsa', `${KEY}\n`);
  w('secrets/server.pem', `${KEY}\n`);
  w('.git/config', '[remote "origin"]\n\turl = https://user:ghp_abcdefghijklmnopqrstuvwxyz0123456789AB@github.com/x/y\n');
  w('.ssh/config', 'Host x\n');
  w('node_modules/x/index.js', 'module.exports = 1;\n');
  w('blob.bin', Buffer.concat([Buffer.from('BIN'), Buffer.alloc(64, 0), Buffer.from('tail')]));
  w('pic.png', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
  w('utf16.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('PowerShell 출력\r\n', 'utf16le')]));
  w('tokens.md', 'a GitHub token ghp_abcdefghijklmnopqrstuvwxyz0123456789AB and an AWS key AKIAIOSFODNN7EXAMPLE here\n');
  w('swap.md', '# about to be swapped\n');
  w('..notes.md', 'a name that starts with two dots is inside\n');
  // 4 MB: over the whole-file limit, under the never-read one: its head is shown.
  w('big.log', `${'0123456789abcdef log line\n'.repeat(160_000)}`);
  // A private key across the 256 KiB cut: 255 KiB of text, the key, then more. Over 1 MiB, so only the head is read.
  const before = 'x'.repeat(99) + '\n';
  w('straddle.log', `${before.repeat(Math.floor((255 * 1024) / 100))}${KEY}\n${before.repeat(10_000)}`);
  // A token across the cut on a line with no break near it (minified JSON): the cut cannot fall between two lines.
  const words = 'lorem ipsum dolor sit amet '.repeat(Math.ceil((256 * 1024) / 27));
  w('straddle.json', `{"pad":"${words.slice(0, 256 * 1024 - 30)}","note":"${TOKEN}","more":"${words.repeat(4)}"}`);
  // 17 MiB, sparse: never read.
  fs.truncateSync(w('huge.log', ''), 17 * 1024 * 1024);

  const links = tryLink('docs/a.md', path.join(root, 'link-in'), 'file')
    && tryLink(path.join('..', 'outside', 'notes.txt'), path.join(root, 'link-out'), 'file')
    && tryLink(path.join('..', 'outside'), path.join(root, 'dir-out'), 'dir')
    && tryLink(process.platform === 'win32' ? 'C:\\Windows\\win.ini' : '/etc/passwd', path.join(root, 'etc-link'), 'file')
    && tryLink('loop-b', path.join(root, 'loop-a'), 'file') && tryLink('loop-a', path.join(root, 'loop-b'), 'file');

  let hardlink = false;
  try { fs.linkSync(path.join(root, 'id_rsa'), path.join(root, 'notes.txt')); hardlink = true; } catch { /* a file system without hard links */ }

  let fifo = false;
  if (process.platform !== 'win32') fifo = spawnSync('mkfifo', [path.join(root, 'notes.fifo.md')]).status === 0;

  let server = null;
  let socketTooLong = false;
  if (process.platform !== 'win32') {
    const at = path.join(root, 'agent.sock');
    server = net.createServer();
    // A socket path past the platform's limit (a long TMPDIR; 104 bytes on macOS, 108 on Linux) is cut there: it can listen
    // without the socket being there, or fail because the cut path is a folder that is. No socket then.
    await new Promise((resolve) => { server.once('error', () => { server = null; socketTooLong = Buffer.byteLength(at) >= 104; resolve(); }); server.listen(at, resolve); });
    if (server && !fs.existsSync(at)) { server.close(); server = null; socketTooLong = true; }
  }

  return {
    root, outside, links, fifo, hardlink, socket: !!server, socketTooLong,
    close: () => new Promise((resolve) => (server ? server.close(() => resolve()) : resolve())),
  };
}

/** Replaces a regular file by a FIFO of the same name (between a listing and a read). */
export function swapForFifo(file) {
  fs.rmSync(file);
  return spawnSync('mkfifo', [file]).status === 0;
}
