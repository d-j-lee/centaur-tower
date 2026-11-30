// Centaur's state directory: the part of it that both sides touch.
// Hooks (AI side) only append telemetry and read small flags here. Everything a human authored —
// directives, pinned north stars, approval decisions — is owned by the tower's Desk and reaches
// hooks over loopback, so editing these files cannot put words in the human's mouth.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
export const HEARTBEAT_STALE_MS = 20_000;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

export const DEFAULT_CONFIG = {
  northStar: { everyPrompts: 5, onCompact: true, onResume: true },
  directives: { midTurn: true, onStop: true },
  gate: { enabled: true, timeoutSec: 120, whenUnwatched: 'ask', approveGrants: false, disable: [], extraRules: [] },
};

export const isSafeId = (id) => typeof id === 'string' && SAFE_ID.test(id) && !id.includes('..');

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: DIR_MODE });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text, { mode: FILE_MODE });
  // On Windows a rename can fail for a moment while a scanner or another reader holds the target.
  for (let attempt = 0; ; attempt += 1) {
    try { fs.renameSync(tmp, file); return; } catch (err) {
      if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) { try { fs.unlinkSync(tmp); } catch { /* leave it */ } throw err; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
    }
  }
}
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

export class State {
  /** @param {string} home state directory @param {() => number} [clock] */
  constructor(home, clock = Date.now) {
    this.home = home;
    this.clock = clock;
  }

  sessionDir(sessionId) {
    if (!isSafeId(sessionId)) throw new Error(`invalid session id: ${JSON.stringify(sessionId)}`);
    return path.join(this.home, 'sessions', sessionId);
  }

  /** Session ids that have any tower-side state. */
  sessionIds() {
    try { return fs.readdirSync(path.join(this.home, 'sessions')).filter(isSafeId); } catch { return []; }
  }

  // ── configuration ─────────────────────────────────────────────────────────────────────────────
  configFile() { return path.join(this.home, 'config.json'); }
  config() {
    const user = readJson(this.configFile()) ?? {};
    return {
      northStar: { ...DEFAULT_CONFIG.northStar, ...user.northStar },
      directives: { ...DEFAULT_CONFIG.directives, ...user.directives },
      gate: { ...DEFAULT_CONFIG.gate, ...user.gate },
    };
  }
  /** Fingerprint of the policy file, so the tower can tell when it changes underneath it. */
  configHash() {
    try { return crypto.createHash('sha256').update(fs.readFileSync(this.configFile())).digest('hex').slice(0, 16); } catch { return 'default'; }
  }

  // ── tower presence ────────────────────────────────────────────────────────────────────────────
  writeTower(info, now = this.clock()) { writeAtomic(path.join(this.home, 'tower.json'), JSON.stringify({ ...info, heartbeatAt: now })); }
  clearTower() { try { fs.unlinkSync(path.join(this.home, 'tower.json')); } catch { /* already gone */ } }
  /** @returns the tower record if its heartbeat is fresh, else null */
  towerAlive(now = this.clock()) {
    const t = readJson(path.join(this.home, 'tower.json'));
    return t && now - t.heartbeatAt < HEARTBEAT_STALE_MS ? t : null;
  }

  // ── hook telemetry (append-only) ──────────────────────────────────────────────────────────────
  eventsFile(sessionId) { this.sessionDir(sessionId); return path.join(this.home, 'events', `${sessionId}.jsonl`); }
  appendEvent(sessionId, event) {
    const file = this.eventsFile(sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: DIR_MODE });
    fs.appendFileSync(file, `${JSON.stringify({ ts: this.clock(), ...event })}\n`, { mode: FILE_MODE });
  }

  // ── small per-session files ───────────────────────────────────────────────────────────────────
  read(sessionId, name) { return readJson(path.join(this.sessionDir(sessionId), `${name}.json`)); }
  write(sessionId, name, value) { writeAtomic(path.join(this.sessionDir(sessionId), `${name}.json`), JSON.stringify(value)); }

  /** Hook-side counters (how many prompts so far, whether a re-anchor is due). */
  meta(sessionId) { return this.read(sessionId, 'meta') ?? {}; }
  setMeta(sessionId, patch) { const next = { ...this.meta(sessionId), ...patch }; this.write(sessionId, 'meta', next); return next; }

  /** How many directives wait for this session — the only thing a hook reads before calling the tower. */
  inboxCount(sessionId) { return Number(this.read(sessionId, 'inbox')?.pending ?? 0); }
  setInboxCount(sessionId, pending) { this.write(sessionId, 'inbox', { pending }); }

  /** What the human has already looked at. */
  seen(sessionId) { return this.read(sessionId, 'seen')?.ts ?? 0; }
  markSeen(sessionId, ts) { this.write(sessionId, 'seen', { ts, at: this.clock() }); }

  appendLog(name, record) {
    const file = path.join(this.home, `${name}.jsonl`);
    fs.mkdirSync(this.home, { recursive: true, mode: DIR_MODE });
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`, { mode: FILE_MODE });
  }
  readLog(name, limit = 50) {
    try { return fs.readFileSync(path.join(this.home, `${name}.jsonl`), 'utf8').split('\n').filter(Boolean).slice(-limit).map((l) => JSON.parse(l)); } catch { return []; }
  }
}
