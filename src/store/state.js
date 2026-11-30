// Centaur's own state directory — the meeting point between the tower (human side) and the hooks
// (AI side). Everything is a small file; queues use one file per item and atomic renames, so no locks.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
export const HEARTBEAT_STALE_MS = 20_000;

export const DEFAULT_CONFIG = {
  northStar: { everyPrompts: 5, onCompact: true, onResume: true },
  directives: { midTurn: true, onStop: true },
  gate: {
    enabled: true,
    timeoutSec: 120,
    rules: [
      { id: 'force-push', tool: 'Bash', pattern: 'git\\s+push\\b[^|;&]*(--force\\b|--force-with-lease\\b|\\s-f\\b)', why: '원격 이력을 덮어씁니다' },
      { id: 'hard-reset', tool: 'Bash', pattern: 'git\\s+(reset\\s+--hard|clean\\s+-[a-z]*f)', why: '커밋하지 않은 변경이 사라집니다' },
      { id: 'recursive-delete', tool: 'Bash', pattern: '\\brm\\s+-[a-zA-Z]*r[a-zA-Z]*f|\\brm\\s+-[a-zA-Z]*f[a-zA-Z]*r|Remove-Item\\b.*-Recurse', why: '파일을 되돌릴 수 없게 지웁니다' },
      { id: 'merge-pr', tool: 'Bash', pattern: 'gh\\s+pr\\s+merge\\b', why: '기본 브랜치에 병합합니다' },
      { id: 'publish', tool: 'Bash', pattern: '\\b(npm|pnpm|yarn)\\s+publish\\b|\\bcargo\\s+publish\\b|\\btwine\\s+upload\\b', why: '패키지를 외부에 공개합니다' },
      { id: 'drop-data', tool: 'Bash', pattern: '\\b(DROP\\s+(TABLE|DATABASE)|TRUNCATE\\s+TABLE)\\b', flags: 'i', why: '데이터를 삭제합니다' },
    ],
  },
};

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const listJson = (dir) => {
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((n) => n.endsWith('.json')).sort().map((n) => readJson(path.join(dir, n))).filter(Boolean);
};
const newId = (now) => `${now.toString(36)}-${crypto.randomBytes(4).toString('hex')}`;

export class State {
  /** @param {string} home state directory @param {() => number} [clock] */
  constructor(home, clock = Date.now) {
    this.home = home;
    this.clock = clock;
  }

  sessionDir(sessionId) {
    if (typeof sessionId !== 'string' || !SAFE_ID.test(sessionId) || sessionId.includes('..')) throw new Error(`invalid session id: ${JSON.stringify(sessionId)}`);
    return path.join(this.home, 'sessions', sessionId);
  }

  // ── configuration ─────────────────────────────────────────────────────────────────────────────
  config() {
    const user = readJson(path.join(this.home, 'config.json')) ?? {};
    return {
      northStar: { ...DEFAULT_CONFIG.northStar, ...user.northStar },
      directives: { ...DEFAULT_CONFIG.directives, ...user.directives },
      gate: { ...DEFAULT_CONFIG.gate, ...user.gate, rules: user.gate?.rules ?? DEFAULT_CONFIG.gate.rules },
    };
  }

  // ── tower presence ────────────────────────────────────────────────────────────────────────────
  writeTower(info, now = this.clock()) { writeAtomic(path.join(this.home, 'tower.json'), JSON.stringify({ ...info, heartbeatAt: now })); }
  clearTower() { try { fs.unlinkSync(path.join(this.home, 'tower.json')); } catch { /* already gone */ } }
  /** @returns the tower record if its heartbeat is fresh, else null */
  towerAlive(now = this.clock()) {
    const t = readJson(path.join(this.home, 'tower.json'));
    return t && now - t.heartbeatAt < HEARTBEAT_STALE_MS ? t : null;
  }

  // ── hook telemetry ────────────────────────────────────────────────────────────────────────────
  eventsFile(sessionId) { this.sessionDir(sessionId); return path.join(this.home, 'events', `${sessionId}.jsonl`); }
  appendEvent(sessionId, event) {
    const file = this.eventsFile(sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ ts: this.clock(), ...event })}\n`);
  }

  // ── north star ────────────────────────────────────────────────────────────────────────────────
  northStar(sessionId) { return readJson(path.join(this.sessionDir(sessionId), 'northstar.json')); }
  setNorthStar(sessionId, text, { source = 'human', ifAbsent = false } = {}) {
    const file = path.join(this.sessionDir(sessionId), 'northstar.json');
    if (ifAbsent && fs.existsSync(file)) return false;
    writeAtomic(file, JSON.stringify({ text, source, updatedAt: this.clock() }));
    return true;
  }

  // ── per-session counters used by hooks ────────────────────────────────────────────────────────
  meta(sessionId) { return readJson(path.join(this.sessionDir(sessionId), 'meta.json')) ?? {}; }
  setMeta(sessionId, patch) {
    const next = { ...this.meta(sessionId), ...patch };
    writeAtomic(path.join(this.sessionDir(sessionId), 'meta.json'), JSON.stringify(next));
    return next;
  }

  // ── directives (human → AI) ───────────────────────────────────────────────────────────────────
  queueDirective(sessionId, text) {
    const now = this.clock();
    const d = { id: newId(now), sessionId, text, queuedAt: now, status: 'pending' };
    writeAtomic(path.join(this.sessionDir(sessionId), 'directives', 'pending', `${d.id}.json`), JSON.stringify(d));
    return d;
  }

  /** Atomically takes every pending directive. A directive is returned to exactly one caller. */
  claimDirectives(sessionId, via) {
    const base = path.join(this.sessionDir(sessionId), 'directives');
    const claimed = [];
    for (const d of listJson(path.join(base, 'pending'))) {
      const from = path.join(base, 'pending', `${d.id}.json`);
      const to = path.join(base, 'delivered', `${d.id}.json`);
      try {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.renameSync(from, to);
      } catch { continue; }                      // someone else claimed it first
      const done = { ...d, status: 'delivered', via, deliveredAt: this.clock() };
      fs.writeFileSync(to, JSON.stringify(done));
      claimed.push(done);
    }
    return claimed;
  }

  cancelDirective(sessionId, id) {
    if (!SAFE_ID.test(id)) throw new Error('invalid directive id');
    try { fs.unlinkSync(path.join(this.sessionDir(sessionId), 'directives', 'pending', `${id}.json`)); return true; } catch { return false; }
  }

  listDirectives(sessionId) {
    const base = path.join(this.sessionDir(sessionId), 'directives');
    return [...listJson(path.join(base, 'pending')), ...listJson(path.join(base, 'delivered'))].sort((a, b) => a.queuedAt - b.queuedAt);
  }

  // ── seen marker (what the human has already looked at) ────────────────────────────────────────
  seen(sessionId) { return readJson(path.join(this.sessionDir(sessionId), 'seen.json'))?.ts ?? 0; }
  markSeen(sessionId, ts) { writeAtomic(path.join(this.sessionDir(sessionId), 'seen.json'), JSON.stringify({ ts, at: this.clock() })); }

  // ── approvals (AI → human) ────────────────────────────────────────────────────────────────────
  requestApproval(req) {
    this.sessionDir(req.sessionId);
    const now = this.clock();
    const id = newId(now);
    writeAtomic(path.join(this.home, 'approvals', 'pending', `${id}.json`), JSON.stringify({ id, requestedAt: now, status: 'pending', ...req }));
    return id;
  }
  pendingApprovals() { return listJson(path.join(this.home, 'approvals', 'pending')); }
  decidedApprovals(limit = 50) { return listJson(path.join(this.home, 'approvals', 'decided')).slice(-limit); }
  approvalDecision(id) { return SAFE_ID.test(id) ? readJson(path.join(this.home, 'approvals', 'decided', `${id}.json`)) : null; }

  /** @param {'allow'|'deny'|'expired'|'withdrawn'} decision */
  decideApproval(id, decision, note = '') {
    if (!SAFE_ID.test(id)) throw new Error('invalid approval id');
    const from = path.join(this.home, 'approvals', 'pending', `${id}.json`);
    const req = readJson(from);
    if (!req) throw new Error(`approval ${id} is not pending`);
    const to = path.join(this.home, 'approvals', 'decided', `${id}.json`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try { fs.renameSync(from, to); } catch { throw new Error(`approval ${id} is not pending`); }
    const done = { ...req, status: 'decided', decision, note, decidedAt: this.clock() };
    writeAtomic(to, JSON.stringify(done));
    return done;
  }
}
