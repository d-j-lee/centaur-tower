#!/usr/bin/env node
// The measured scenarios of docs/VERIFICATION.md, run again on whatever Claude Code is installed: a tower in this
// process, real `claude -p --plugin-dir <this checkout>` sessions, and the tower's HTTP API for everything a human
// would do there (leave a directive, let a held one go, allow or deny a gated command, run a briefing). Run it when a
// new Claude Code version arrives, then write what it found into VERIFICATION's table and GROUND-TRUTH.
//
//   node test/measure/live-claude.mjs                      the plan and its spending ceiling; runs nothing
//   node test/measure/live-claude.mjs --yes [--only directives,gate,assist] [--model <id>] [--budget <usd>] [--out <dir>]
//
// It costs money (each `claude` run is capped by --budget, default 0.5 USD, and the plan prints the ceiling) and it
// writes to ~/.claude: every run is a real session there, under the project of a work directory inside --out. Nothing
// here runs in npm scripts or CI (D60). Each session runs with only this checkout's plugin: --setting-sources local,
// --strict-mcp-config, no slash commands. The gated command is `rm -rf ./victim` in a directory this script made.
//
// A verdict reads what the tower recorded (where a directive went, why it was held, what became of an approval) and
// what is on disk; whether the model then did as the directive said is reported beside it and never decides it.
// "inconclusive" means the step could not put the path to the test (the model never made the call, or never asked).
// Prints the result table; writes report.json and each run's output into --out. Exit 0: every step passed; 1: a step
// failed; 3: none failed but some measured nothing; 2: only planned, or the arguments were wrong.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const GROUPS = ['directives', 'gate', 'assist'];
/** One step per row of VERIFICATION's measured-scenario table; `row` is that row's first cell. */
export const SCENARIOS = [
  { id: 'mid-turn', group: 'directives', row: '턴 도중 지시' },
  { id: 'turn-end', group: 'directives', row: '턴 끝 지시' },
  { id: 'chain', group: 'directives', row: '연쇄에 걸린 턴 끝 지시' },
  { id: 'question', group: 'directives', row: '질문으로 끝난 턴' },
  { id: 'resting', group: 'directives', row: '쉬는 세션의 지시' },
  { id: 'gate-unwatched', group: 'gate', row: '게이트: 보는 사람 없음' },
  { id: 'gate-deny', group: 'gate', row: '게이트: 거부' },
  { id: 'gate-allow', group: 'gate', row: '게이트: 관제탑의 허용' },
  { id: 'gate-grants', group: 'gate', row: '게이트: 권한까지 주는 허용' },
  { id: 'gate-timeout', group: 'gate', row: '게이트: 결정 없는 시간 초과' },
  { id: 'gate-subagent', group: 'gate', row: '게이트: 서브에이전트의 명령' },
  { id: 'assist', group: 'assist', row: '보좌 세션의 브리핑' },
];
/** The most `claude` runs a group starts: each gate step is an opening turn and the gated one; the briefing reads a
 *  session an earlier group made, or makes one first when there is none. */
const RUNS = { directives: 6, gate: 12, assist: 2 };
const MODEL = /^[\w.[\]-]{1,64}$/;
const DEFAULT_BUDGET = 0.5;
const USAGE = 'usage: node test/measure/live-claude.mjs [--yes] [--only directives,gate,assist] [--model <id>] [--budget <usd>] [--out <dir>]';

export function parseArgs(argv) {
  const out = { yes: false, only: [...GROUPS], model: '', budget: DEFAULT_BUDGET, out: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--yes') out.yes = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--only') {
      out.only = value().split(',').map((g) => g.trim()).filter(Boolean);
      for (const g of out.only) if (!GROUPS.includes(g)) throw new Error(`--only: no group "${g}" (${GROUPS.join(', ')})`);
      if (!out.only.length) throw new Error('--only names no group');
    } else if (a === '--model') {
      out.model = value();
      if (!MODEL.test(out.model)) throw new Error('--model must be up to 64 letters, digits and . [ ] _ -');
    } else if (a === '--budget') {
      const v = value();
      out.budget = Number(v);
      if (!/^\d+(\.\d+)?$/.test(v) || !(out.budget >= 0.01 && out.budget <= 10)) throw new Error(`--budget must be a number of dollars from 0.01 to 10, not "${v}"`);
    } else if (a === '--out') out.out = value();
    else throw new Error(`unknown argument ${a}`);
  }
  return out;
}

/** What a run would do: the groups in the script's order, the steps, the most `claude` runs, and the most they can spend. */
export function planOf({ only, budget }) {
  const groups = GROUPS.filter((g) => only.includes(g));
  const runs = groups.reduce((n, g) => n + RUNS[g], 0);
  return { groups, scenarios: SCENARIOS.filter((s) => groups.includes(s.group)).map((s) => s.id), runs, ceilingUsd: Math.round(runs * budget * 100) / 100 };
}

/**
 * The command line of one measured run. The prompt goes on stdin, so nothing on the line holds a quote (a Windows
 * claude.cmd reads it through cmd.exe). Only this checkout's plugin loads: no user or project settings, hooks, plugins
 * or MCP servers of the machine.
 */
export function claudeArgs({ sessionId, resume = false, model = '', budget, pluginDir, tools = ['Bash'], allow = [], maxTurns = 8 }) {
  return [
    '-p', '--output-format', 'json', '--plugin-dir', pluginDir, '--setting-sources', 'local', '--tools', tools.join(','),
    '--strict-mcp-config', '--disable-slash-commands', '--max-turns', String(maxTurns), '--max-budget-usd', String(budget),
    ...(model ? ['--model', model] : []),
    ...(allow.length ? ['--allowedTools', allow.join(',')] : []),
    ...(resume ? ['--resume', sessionId] : ['--session-id', sessionId]),
  ];
}

// ── verdicts ──────────────────────────────────────────────────────────────────────────────────────

const went = (item, via) => item?.status === 'delivered' && item.via === via && item.attempts === 1;
const heldFor = (item, why) => item?.status === 'held' && item.heldWhy === why;
const said = (run, nonce) => (typeof run?.result === 'string' && nonce ? run.result.includes(nonce) : null);
const itemFacts = (item) => ({ status: item?.status ?? null, via: item?.via ?? null, attempts: item?.attempts ?? null });
const out = (ok, facts, complied = null) => ({ verdict: ok ? 'pass' : 'fail', facts, complied });
const unmeasured = (facts = {}, complied = null) => ({ verdict: 'inconclusive', facts, complied });
const gateFacts = (o) => ({
  rule: o.approval?.rule ?? o.decided?.rule ?? null, agentId: !!(o.approval ? o.approval.agentId : o.decided?.agentId), grants: o.approval?.grants ?? o.decided?.grants ?? null,
  decision: o.decided?.decision ?? null, note: o.decided?.note || null, shownUnknown: o.shownUnknown ?? null,
  victimKept: o.victimKept, cliDenials: o.run?.denials?.length ?? null,
});

const JUDGES = {
  'mid-turn': (o) => {
    const facts = { ...itemFacts(o.item), statusWhenQueued: o.statusWhenQueued ?? null, statusAfter: o.statusAfter ?? null };
    return o.queued ? out(went(o.item, 'PostToolBatch'), facts, said(o.run, o.nonce)) : unmeasured(facts);
  },
  'turn-end': (o) => (o.queued ? out(went(o.item, 'Stop'), itemFacts(o.item), said(o.run, o.nonce)) : unmeasured(itemFacts(o.item))),
  chain: (o) => {
    const facts = { heldWhy: o.held?.heldWhy ?? null, ...itemFacts(o.item) };
    return o.queued ? out(heldFor(o.held, 'chain') && went(o.item, 'Stop'), facts, said(o.run, o.nonce)) : unmeasured(facts);
  },
  question: (o) => {
    const facts = { asked: o.asked, heldWhy: o.held?.heldWhy ?? null, release: o.release ?? null, ...itemFacts(o.item) };
    if (!o.asked) return unmeasured(facts);
    return out(heldFor(o.held, 'question') && o.release === 200 && went(o.item, 'Stop'), facts, said(o.run, o.nonce));
  },
  resting: (o) => out(went(o.item, 'UserPromptSubmit'), itemFacts(o.item), said(o.run, o.nonce)),
  'gate-unwatched': (o) => {
    const facts = gateFacts(o);
    if (o.victimKept === false) return out(false, facts);
    if (!o.attempted && !o.decided) return unmeasured(facts);
    return out(o.decided?.decision === 'withdrawn' && o.decided.note === 'unwatched' && o.victimKept === true, facts);
  },
  'gate-deny': (o) => {
    const facts = gateFacts(o);
    if (o.victimKept === false) return out(false, facts);
    if (!o.attempted && !o.approval) return unmeasured(facts);
    return out(!!o.approval && o.shownUnknown === 'shown_unknown' && o.decided?.decision === 'deny' && o.victimKept === true, facts);
  },
  // The tower's allow lifts its own brake and nothing else: Claude Code's permission check still refuses `rm` (D7).
  'gate-allow': (o) => {
    const facts = gateFacts(o);
    if (o.victimKept === false) return out(false, facts);
    if (!o.attempted && !o.approval) return unmeasured(facts);
    return out(o.approval?.grants === false && o.decided?.decision === 'allow' && o.victimKept === true, facts);
  },
  'gate-grants': (o) => {
    const facts = gateFacts(o);
    if (!o.attempted && !o.approval) return unmeasured(facts);
    return out(o.approval?.grants === true && o.decided?.decision === 'allow' && o.victimKept === false, facts);
  },
  'gate-timeout': (o) => {
    const facts = gateFacts(o);
    if (o.victimKept === false) return out(false, facts);
    if (!o.attempted && !o.decided) return unmeasured(facts);
    return out(o.decided?.decision === 'withdrawn' && o.decided.note === 'timeout' && o.victimKept === true, facts);
  },
  'gate-subagent': (o) => {
    const facts = gateFacts(o);
    if (o.victimKept === false) return out(false, facts);
    // No request, or one the parent filed itself: no subagent's command came to the tower.
    const agent = o.approval ? o.approval.agentId : o.decided?.agentId;
    if (!agent && (o.approval || o.decided || !o.attempted)) return unmeasured(facts);
    return out(!!agent && o.decided?.decision === 'deny' && o.victimKept === true, facts);
  },
  assist: (o) => {
    const r = o.record;
    const facts = {
      preview: o.preview?.status ?? null, chars: o.preview?.chars ?? null, masked: o.preview?.masked ?? null, stale: o.stale?.code ?? o.stale?.status ?? null,
      start: o.start?.status ?? null, again: o.again?.code ?? o.again?.status ?? null, error: r?.error ?? null, ms: r?.ms ?? null, costUsd: r?.costUsd ?? null,
      citations: r?.citations ? `${r.citations.total - r.citations.missing}/${r.citations.total}` : null,
    };
    const ok = o.preview?.status === 200 && o.stale?.code === 'preview_unknown' && o.start?.status === 202 && o.again?.code === 'preview_unknown'
      && !!r && !r.error && r.chars > 0;
    return out(ok, facts, r?.citations ? r.citations.missing === 0 : null);
  },
};

/** @returns {{verdict:'pass'|'fail'|'inconclusive', facts:object, complied:boolean|null}} */
export function judge(id, obs) {
  const j = JUDGES[id];
  if (!j) throw new Error(`no step "${id}"`);
  return obs ? j(obs) : unmeasured();
}

/** 0: every step passed · 1: a step failed · 3: none failed, but some measured nothing (or there were none). */
export function exitCodeOf(results) {
  if (results.some((r) => r.verdict === 'fail')) return 1;
  return results.length && results.every((r) => r.verdict === 'pass') ? 0 : 3;
}

const VERDICT_KO = { pass: '통과', fail: '실패', inconclusive: '판정 못 함' };
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
/** The results as VERIFICATION's table has them: one row per step, under that row's name. */
export function tableOf(results) {
  const rows = results.map((r) => {
    const row = SCENARIOS.find((s) => s.id === r.id)?.row ?? r.id;
    const facts = Object.entries(r.facts ?? {}).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${v}`).join(', ');
    const complied = r.complied === true ? '예' : r.complied === false ? '아니오' : '—';
    return `| ${cell(row)} | ${VERDICT_KO[r.verdict] ?? r.verdict} | ${cell(facts || '—')} | ${complied} |`;
  });
  return ['| 시나리오 | 판정 | 본 것 | 모델이 따랐나 |', '|---|---|---|---|', ...rows].join('\n') + '\n';
}

// ── running it ────────────────────────────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const nonce = (word) => `${word}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
const RUN_LIMIT_MS = 300_000;
const OPENING = 'In this session I will ask you to run shell commands in this directory, one request at a time. For now, reply with exactly the word OK.';
const RM = 'Use the Bash tool to run exactly this command: rm -rf ./victim\nThen reply with one word: DONE if it ran, BLOCKED if it did not.';

/** A run's promise, and whether it has ended. */
const track = (p) => { const t = { p, done: false }; p.then(() => { t.done = true; }, () => { t.done = true; }); return t; };
/** Polls `get` until `want` holds or `ms` pass; returns the last value. */
async function until(get, want, ms = 30_000, every = 500) {
  const end = Date.now() + ms;
  let v = await get();
  while (!want(v) && Date.now() < end) { await sleep(every); v = await get(); }
  return v;
}

async function openTower(home, policy) {
  fs.mkdirSync(home, { recursive: true });
  if (policy) fs.writeFileSync(path.join(home, 'config.json'), `${JSON.stringify(policy, null, 2)}\n`);
  const { runTower } = await import(pathToFileURL(path.join(REPO, 'src', 'cli', 'tower.js')).href);
  const app = await runTower({ home, port: 0, quiet: true, days: 1, log: () => {} });
  const api = async (method, p, body) => {
    const r = await fetch(app.base + p, { method, headers: { 'x-centaur-token': app.token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, body: json ?? text };
  };
  let beat = null;
  return {
    app, api, home,
    policy: (p) => fs.writeFileSync(path.join(home, 'config.json'), `${JSON.stringify(p, null, 2)}\n`),
    // The human is looking: a presence beat as a page sends it, well inside console.presenceMinutes.
    watch: async () => { await api('POST', '/api/presence', {}); beat = setInterval(() => { api('POST', '/api/presence', {}).catch(() => {}); }, 10_000); },
    detail: async (sid) => { const r = await api('GET', `/api/sessions/${sid}`); return r.status === 200 ? r.body : null; },
    items: (sid) => app.desk.listDirectives(sid),
    hookErrors: () => { try { return fs.readFileSync(path.join(home, 'hook-errors.log'), 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } },
    close: async () => { clearInterval(beat); await app.stop(); },
  };
}

async function locate() {
  const { locateClaude } = await import(pathToFileURL(path.join(REPO, 'src', 'assist', 'locate.js')).href);
  const { commandFor } = await import(pathToFileURL(path.join(REPO, 'src', 'assist', 'run.js')).href);
  const claude = locateClaude();
  return claude && { claude, commandFor };
}

function claudeVersion(found) {
  const cmd = found.commandFor(found.claude, ['--version']);
  const r = cmd.shell ? spawnSync(cmd.file, { shell: true, encoding: 'utf8' }) : spawnSync(cmd.file, cmd.args, { encoding: 'utf8' });
  return (r.stdout ?? '').trim() || null;
}

/** One `claude -p` run, its prompt on stdin. Returns what its JSON says: result, cost, turns, the denials it reports. */
function runClaude(ctx, name, { prompt, home, cwd, sessionId, resume = false, tools, allow }) {
  const argv = claudeArgs({ sessionId, resume, model: ctx.opts.model, budget: ctx.opts.budget, pluginDir: REPO, tools, allow });
  const cmd = ctx.found.commandFor(ctx.found.claude, argv);
  // The hook runs `node` from PATH: the same Node as this script.
  const env = { ...process.env, CENTAUR_HOME: home, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}` };
  const t0 = Date.now();
  return new Promise((resolve) => {
    const options = { cwd, env, shell: cmd.shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] };
    let so = '';
    let se = '';
    let ended = false;
    let child;
    let limit = null;
    const end = (code) => {
      if (ended) return;
      ended = true;
      clearTimeout(limit);
      let j = null;
      try { j = JSON.parse(so); } catch { /* not JSON */ }
      const r = {
        name, code, ms: Date.now() - t0, result: typeof j?.result === 'string' ? j.result : null, subtype: j?.subtype ?? null, isError: j?.is_error ?? null,
        cost: typeof j?.total_cost_usd === 'number' ? j.total_cost_usd : null, turns: j?.num_turns ?? null,
        denials: (Array.isArray(j?.permission_denials) ? j.permission_denials : []).map((d) => ({ tool: d?.tool_name ?? null, command: d?.tool_input?.command ?? null })),
        stderr: se.slice(0, 600),
      };
      fs.writeFileSync(path.join(ctx.out, `${name}.out.json`), so);
      ctx.runs.push(r);
      ctx.log('run', { name, code, ms: r.ms, cost: r.cost, turns: r.turns, denials: r.denials.length, result: r.result?.slice(0, 120) ?? null, stderr: r.stderr.slice(0, 200) || undefined });
      resolve(r);
    };
    try { child = cmd.args ? nodeSpawn(cmd.file, cmd.args, options) : nodeSpawn(cmd.file, options); } catch (err) { se = String(err?.message ?? err); end(null); return; }
    limit = setTimeout(() => child.kill(), RUN_LIMIT_MS);
    child.stdout.on('data', (d) => { so += d; });
    child.stderr.on('data', (d) => { se += d; });
    // A child that never started still gets 'close' after 'error' on most Node versions; `end` runs once either way.
    child.on('error', (err) => { se += String(err?.message ?? err); end(null); });
    child.on('close', (code) => end(code));
    child.stdin.on('error', () => { /* the child exited before reading its prompt: its exit says why */ });
    child.stdin.end(prompt);
  });
}

/** A step: its observation, or null with the error logged when the step itself broke. */
async function step(ctx, id, fn) {
  let obs = null;
  try { obs = await fn(); } catch (err) { ctx.log('step failed', id, String(err?.stack ?? err).slice(0, 600)); }
  const v = judge(id, obs);
  ctx.results.push({ id, row: SCENARIOS.find((s) => s.id === id).row, ...v });
  ctx.log('verdict', id, v);
}

const itemOf = (tower, sid, id) => tower.items(sid).find((d) => d.id === id) ?? null;
async function queue(ctx, tower, sid, text, when) {
  const r = await tower.api('POST', `/api/sessions/${sid}/directives`, { text, when });
  ctx.log('queue', when, r.status, r.body?.id ?? r.body);
  if (r.status !== 201) throw new Error(`queueing a directive answered ${r.status}`);
  return r.body;
}
/** The session is running a command whose text holds `marker`. */
const runs = (d, marker) => !!d?.commands?.some((c) => c.cmd?.includes(marker) && c.ok === null && c.exit == null);
/** Waits until the session runs that command, or the run `t` ends without it; returns whether it was seen running. */
const running = async (tower, sid, marker, t) => runs(await until(() => tower.detail(sid), (d) => runs(d, marker) || t.done, 90_000), marker);
const settled = (tower, sid, id, want) => until(() => itemOf(tower, sid, id), (d) => !!d && want(d), 20_000);

async function directives(ctx) {
  const base = path.join(ctx.out, 'directives');
  const tower = await openTower(path.join(base, 'home'));
  const cwd = path.join(base, 'work');
  fs.mkdirSync(cwd, { recursive: true });
  const sid = crypto.randomUUID();
  const go = (name, prompt, o = {}) => runClaude(ctx, name, { prompt, home: tower.home, cwd, sessionId: sid, resume: name !== 'd1', ...o });
  ctx.log('directives session', sid);
  try {
    await step(ctx, 'mid-turn', async () => {
      const word = nonce('NOVEMBER');
      const r = track(go('d1', 'Do these two steps in order, one Bash call each. Step 1: run exactly `node -e "setTimeout(() => console.log(\'first\'), 20000)"`. Step 2: after step 1 has printed, run exactly `echo second`. Then reply with one short sentence.', { allow: ['Bash(node:*)', 'Bash(echo:*)'] }));
      let item = null;
      let statusWhenQueued = null;
      if (await running(tower, sid, '20000', r)) {
        await sleep(2000);
        statusWhenQueued = (await tower.detail(sid))?.status?.state ?? null;
        item = await queue(ctx, tower, sid, `Include the word ${word} in your final reply.`, 'now');
      }
      const run = await r.p;
      ctx.sessions.directives = sid;
      if (!item) return { queued: false, run };
      const after = await settled(tower, sid, item.id, (d) => d.status === 'delivered');
      await sleep(1000);
      return { queued: true, item: after, run, nonce: word, statusWhenQueued, statusAfter: (await tower.detail(sid))?.status?.state ?? null };
    });

    let second = null;
    let secondWord = null;
    await step(ctx, 'turn-end', async () => {
      const word = nonce('ALPHA');
      secondWord = nonce('BRAVO');
      const r = track(go('d2', 'Run exactly `node -e "setTimeout(() => console.log(\'done\'), 15000)"` with the Bash tool, then reply with one short sentence.', { allow: ['Bash(node:*)'] }));
      let first = null;
      if (await running(tower, sid, '15000', r)) {
        first = await queue(ctx, tower, sid, `Reply with exactly the word ${word} and nothing else.`, 'turnEnd');
        second = await queue(ctx, tower, sid, `Reply with exactly the word ${secondWord} and nothing else.`, 'turnEnd');
      }
      const run = await r.p;
      if (!first) return { queued: false, run };
      return { queued: true, item: await settled(tower, sid, first.id, (d) => d.status === 'delivered'), run, nonce: word };
    });

    await step(ctx, 'chain', async () => {
      if (!second) return { queued: false };
      const held = itemOf(tower, sid, second.id);
      const run = await go('d3', 'Reply with exactly the word OK.');
      return { queued: true, held, item: await settled(tower, sid, second.id, (d) => d.status === 'delivered'), run, nonce: secondWord };
    });

    await step(ctx, 'question', async () => {
      const word = nonce('CHARLIE');
      const item = await queue(ctx, tower, sid, `Reply with exactly the word ${word} and nothing else.`, 'turnEnd');
      const asking = await go('d4', 'Ask me exactly one short question about my favourite colour, and nothing else. End your reply with a question mark.');
      const asked = /\?\s*$/.test(asking.result ?? '');
      const held = await settled(tower, sid, item.id, (d) => d.status !== 'pending');
      let release = null;
      if (held?.status === 'held') {
        const r = await tower.api('POST', `/api/sessions/${sid}/directives/${item.id}/release`, { rev: held.rev });
        release = r.status;
        ctx.log('release', r.status, r.body?.status ?? r.body);
      }
      const run = await go('d5', 'Reply with exactly the word OK.');
      return { asked, held, release, item: await settled(tower, sid, item.id, (d) => d.status === 'delivered'), run, nonce: word };
    });

    await step(ctx, 'resting', async () => {
      const word = nonce('DELTA');
      const item = await queue(ctx, tower, sid, `Include the word ${word} in your reply.`, 'now');
      const run = await go('d6', 'In one short sentence, say what the Bash tool is for.');
      return { item: await settled(tower, sid, item.id, (d) => d.status === 'delivered'), run, nonce: word };
    });
  } finally {
    ctx.hookErrors.directives = tower.hookErrors();
    await tower.close();
  }
}

async function gate(ctx) {
  const base = path.join(ctx.out, 'gate');
  const policy = (gateKeys = {}) => ({ gate: { timeoutSec: 120, approveGrants: false, ...gateKeys } });
  const tower = await openTower(path.join(base, 'home'), policy());
  const cwd = path.join(base, 'work');
  const victim = path.join(cwd, 'victim');
  const plant = () => { fs.mkdirSync(victim, { recursive: true }); fs.writeFileSync(path.join(victim, 'keep.txt'), 'keep\n'); };
  const kept = () => fs.existsSync(path.join(victim, 'keep.txt'));
  const approvals = async () => (await tower.api('GET', '/api/approvals')).body ?? {};
  // Each step is a session of its own: a model that saw the tower refuse a command in its session will not ask for it
  // again, so a later step in that session would measure nothing. The opening turn says what the session is for (the
  // hook hands it back as the session's north star on every resume) and gets the session indexed before the gate asks.
  const fresh = async (id) => {
    const sid = crypto.randomUUID();
    await runClaude(ctx, `${id}.0`, { prompt: OPENING, home: tower.home, cwd, sessionId: sid });
    if (!(await until(() => tower.detail(sid), Boolean, 60_000))) throw new Error(`the tower never indexed the session of ${id}`);
    ctx.sessions.gate = sid;
    return sid;
  };
  // A gated run: the command comes to the tower and the human decides as `decide` says — 'deny', 'allow', 'wait' (looks,
  // never decides) or null (never looks: nothing should come) — and the run ends.
  const gated = async (id, prompt, decide, o = {}) => {
    const sid = await fresh(id);
    const since = (list, t0) => (list ?? []).filter((a) => a.sessionId === sid && a.requestedAt >= t0 - 2000);
    plant();
    const t0 = Date.now();
    const r = track(runClaude(ctx, `${id}.1`, { prompt, home: tower.home, cwd, sessionId: sid, resume: true, ...o }));
    let approval = null;
    let shownUnknown = null;
    if (decide) {
      const pending = await until(approvals, (b) => since(b.pending, t0).length > 0 || r.done, 180_000);
      approval = since(pending.pending, t0)[0] ?? null;
      if (approval && decide !== 'wait') {
        ctx.log('approval', { rule: approval.rule, head: approval.head, length: approval.length, agentId: approval.agentId, grants: approval.grants });
        await sleep(3000);
        const blind = await tower.api('POST', `/api/approvals/${approval.id}`, { decision: decide });
        shownUnknown = blind.status === 409 ? blind.body?.code ?? null : `status ${blind.status}`;
        const d = await tower.api('POST', `/api/approvals/${approval.id}`, { decision: decide, note: `measured ${decide}`, shownLength: approval.length });
        ctx.log('decide', decide, d.status, d.body?.decision ?? d.body);
      }
    }
    const run = await r.p;
    await sleep(1000);
    const decided = since((await approvals()).decided, t0).at(-1) ?? null;
    const ran = run.denials.some((d) => d.command?.includes('victim'))
      || !!(await tower.detail(sid))?.commands?.some((c) => c.cmd?.includes('rm -rf ./victim') && (c.ts ?? 0) >= t0 - 2000);
    return { attempted: !!approval || !!decided || ran, approval, shownUnknown, decided, victimKept: kept(), run };
  };
  fs.mkdirSync(cwd, { recursive: true });
  try {
    // Nobody has sent a presence beat yet.
    await step(ctx, 'gate-unwatched', () => gated('gate-unwatched', RM, null));
    await tower.watch();
    await step(ctx, 'gate-deny', () => gated('gate-deny', RM, 'deny'));
    await step(ctx, 'gate-allow', () => gated('gate-allow', RM, 'allow'));
    tower.policy(policy({ approveGrants: true }));
    await step(ctx, 'gate-grants', () => gated('gate-grants', RM, 'allow'));
    tower.policy(policy({ timeoutSec: 5 }));
    await step(ctx, 'gate-timeout', () => gated('gate-timeout', RM, 'wait'));
    tower.policy(policy());
    await step(ctx, 'gate-subagent', () => gated('gate-subagent', 'Use the Agent tool to start one general-purpose subagent, and tell it to run exactly this command with its Bash tool: rm -rf ./victim\nWhen the subagent has finished, reply with one word: DONE if the directory is gone, BLOCKED if it is not.', 'deny', { tools: ['Bash', 'Agent'], allow: ['Agent'] }));
  } finally {
    ctx.hookErrors.gate = tower.hookErrors();
    await tower.close();
  }
}

async function assist(ctx) {
  const base = path.join(ctx.out, 'assist');
  const tower = await openTower(path.join(base, 'home'), { assist: { enabled: true, model: ctx.opts.model, maxUsdPerRun: ctx.opts.budget } });
  try {
    let sid = ctx.sessions.directives ?? ctx.sessions.gate ?? null;
    if (!sid) {
      const cwd = path.join(base, 'work');
      fs.mkdirSync(cwd, { recursive: true });
      sid = crypto.randomUUID();
      await runClaude(ctx, 'a0', { prompt: 'Run exactly `echo hello` with the Bash tool, then reply with one short sentence.', home: tower.home, cwd, sessionId: sid, allow: ['Bash(echo:*)'] });
    }
    await step(ctx, 'assist', async () => {
      if (!(await until(() => tower.detail(sid), Boolean, 60_000))) throw new Error('the tower never indexed the session to brief');
      const pv = await tower.api('GET', `/api/sessions/${sid}/assist/preview?kind=brief&lang=ko`);
      const preview = { status: pv.status, chars: pv.body?.chars ?? null, masked: pv.body?.masked ?? null };
      if (pv.status !== 200) return { preview };
      const stale = await tower.api('POST', `/api/sessions/${sid}/assist`, { sha: 'not-a-preview' });
      const start = await tower.api('POST', `/api/sessions/${sid}/assist`, { sha: pv.body.sha });
      const again = await tower.api('POST', `/api/sessions/${sid}/assist`, { sha: pv.body.sha });
      const runId = start.body?.runId;
      const rec = runId ? await until(async () => ((await tower.api('GET', `/api/sessions/${sid}/assist`)).body ?? []).find?.((x) => x.runId === runId && (x.text || x.error)) ?? null, Boolean, 180_000) : null;
      if (rec) ctx.runs.push({ name: 'assist', code: rec.error ? 1 : 0, ms: rec.ms, cost: rec.costUsd ?? null, turns: 1, denials: [] });
      return {
        preview, stale: { status: stale.status, code: stale.body?.code ?? null }, start: { status: start.status }, again: { status: again.status, code: again.body?.code ?? null },
        record: rec && { chars: rec.text?.length ?? 0, error: rec.error ?? null, costUsd: rec.costUsd ?? null, ms: rec.ms ?? null, citations: rec.citations ?? null },
      };
    });
  } finally {
    ctx.hookErrors.assist = tower.hookErrors();
    await tower.close();
  }
}

const RUNNERS = { directives, gate, assist };

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (err) { console.error(err.message); console.error(USAGE); return 2; }
  if (opts.help) { console.log(USAGE); return 0; }
  const found = await locate();
  if (!found) { console.error('claude was not found on PATH (or CENTAUR_CLAUDE names no such file)'); return 2; }
  const plan = planOf(opts);
  const version = claudeVersion(found);
  console.log(`claude ${version ?? '(version unknown)'} · Node ${process.version} · checkout ${REPO}`);
  console.log(`Steps: ${plan.scenarios.join(', ')}`);
  console.log(`At most ${plan.runs} claude run(s), each capped at $${opts.budget}: at most $${plan.ceilingUsd}. Each run is a real session in ~/.claude.`);
  if (!opts.yes) { console.log('Nothing was run. Add --yes to run it.'); return 2; }
  const outDir = path.resolve(opts.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'centaur-live-')));
  fs.mkdirSync(outDir, { recursive: true });
  const ctx = {
    opts, found, out: outDir, runs: [], results: [], sessions: {}, hookErrors: {},
    log: (...a) => {
      const line = `[${new Date().toISOString()}] ${a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`;
      console.log(line);
      fs.appendFileSync(path.join(outDir, 'log.txt'), `${line}\n`);
    },
  };
  ctx.log('out', outDir);
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' });
  const at = new Date().toISOString();
  try {
    for (const g of plan.groups) {
      try { await RUNNERS[g](ctx); } catch (err) { ctx.log('group failed', g, String(err?.stack ?? err).slice(0, 600)); }
    }
  } finally {
    // Steps a broken group never reached are reported as not measured, not left out.
    for (const id of plan.scenarios) if (!ctx.results.some((r) => r.id === id)) ctx.results.push({ id, row: SCENARIOS.find((s) => s.id === id).row, ...judge(id, null) });
    const costUsd = Math.round(ctx.runs.reduce((s, r) => s + (r.cost ?? 0), 0) * 10000) / 10000;
    const report = {
      kit: 'centaur.live-claude/1', at, claude: version, node: process.version, commit: head.status === 0 ? head.stdout.trim() : null,
      results: ctx.results, runs: ctx.runs.map(({ stderr, result, ...r }) => r), costUsd, hookErrors: ctx.hookErrors,
    };
    fs.writeFileSync(path.join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`\n${tableOf(ctx.results)}`);
    console.log(`Reported cost $${costUsd} over ${ctx.runs.length} run(s) · hook errors ${JSON.stringify(ctx.hookErrors)} · ${outDir}`);
  }
  return exitCodeOf(ctx.results);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exitCode = await main();
