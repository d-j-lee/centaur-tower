// core-11 — Search must reach the session you are in, look inside subagents, and say when it stopped.
//
//   node core-11.mjs <path-to-a-checkout>
//
// Finding (audit of 0851be3): search filled its 60-hit cap in discovery order and stopped silently,
// and never looked inside subagent transcripts. With an old session holding 80 `npm test` commands
// discovered before the current one — which has a failing `npm test` and a pending question that
// mentions it — "npm test" returned 60 hits, all from the old session, and the page printed only
// "60 result(s)". "terraform destroy", a command a subagent ran, returned nothing.
//
// What this script does: starts the checkout's real `centaur tower` on the old sessions, then writes
// the current sessions (so they are discovered after the old ones, as in the finding), waits until
// the tower has read them, and asks GET /api/search. Then a real browser (Playwright/Chromium) opens
// the tower, searches, and reads the result pane: the hits, and whatever the pane says besides the
// count and the hits — that is where a user would learn that more exist.
// Variations: three old sessions ahead of the current one; a current session with 30 matches of its
// own whose newest is its pending question; seven sessions with 12 matches each; a command run by a
// workflow subagent; a phrase only a subagent said. Controls on every tree: a word that occurs three
// times gives exactly those three hits and no "more" remark; a prompt of the old session is found.
// Nothing is timed: the script waits for the sessions to be listed and for a title record written
// after them to show, which only a later pass over the session can produce.
//
// Differences between the trees: GET /api/search answers an array on the audited tree and
// { hits, truncated } on the current one — both are read; an array cannot say that it stopped, so its
// `truncated` counts as "not said". The audited tree does not read subagents/workflows/. Trees with
// one-time tickets (D32) print a #ticket= link instead of #token=: the script claims it for the token
// and opens the page on a link minted for the browser.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// ── harness ─────────────────────────────────────────────────────────────────────────────────────
const root = path.resolve(process.argv[2] ?? '');
const load = (rel) => import(pathToFileURL(path.join(root, rel)).href);
let tmp = null;
const cleanups = [];
const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
let finished = false;
function done(verdict, text) {
  if (finished) return;
  finished = true;
  for (const fn of cleanups.splice(0)) { try { fn(); } catch { /* best effort */ } }
  try { if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best effort */ }
  const line = `${verdict}: ${String(text).replace(/\s*\n\s*/g, ' ')}\n`;
  try { fs.writeSync(1, line); } catch { process.stdout.write(line); }      // written before the process ends, whatever stdout is
  process.exit(EXIT[verdict]);
}
// A harness that hangs must not read as anything but "could not tell".
setTimeout(() => done('UNDECIDED', 'the script did not finish within 80 s'), 80_000).unref();
process.on('uncaughtException', (err) => done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`));
process.on('unhandledRejection', (err) => done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`));
/** A control: something that must hold on every tree. If it does not, the script proves nothing. */
const control = (ok, what) => { if (!ok) done('UNDECIDED', `control failed — ${what}`); };
let dirN = 0;
const newDir = (prefix) => { const d = path.join(tmp, `${prefix}-${++dirN}`); fs.mkdirSync(d, { recursive: true }); return d; };

// ── transcripts as Claude Code writes them (shapes: docs/GROUND-TRUTH.md; nothing here comes from the checkout) ──
const hex = (n, len) => n.toString(16).padStart(len, '0');
const encodeCwd = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-');
const T0 = Date.parse('2026-11-30T09:00:00.000Z');
let fakeN = 0;
class Fake {
  constructor(o = {}) {
    fakeN += 1;
    this.id = o.id ?? `${hex(fakeN, 8)}-aaaa-4bbb-8ccc-000000000000`;
    this.cwd = o.cwd ?? '/work/shop-api';
    this.clock = o.start ?? T0;
    this.model = o.model ?? 'claude-model-a';
    this.context = o.context ?? 21000;
    this.agentId = o.agentId ?? null;
    this.records = []; this.agents = []; this.registry = null; this.parent = null;
    this.n = o.n ?? 0; this.msgN = o.msgN ?? 0; this.toolN = o.toolN ?? 0; this.promptIndex = 0; this.openMsg = null;
  }
  tick(ms) { this.clock += ms; return this; }
  base(type) {
    this.n += 1;
    const uuid = `${this.id.slice(0, 8)}-${hex(this.n, 4)}-4000-8000-${hex(this.n, 12)}`;
    const r = { parentUuid: this.parent, isSidechain: !!this.agentId, type, uuid, timestamp: new Date(this.clock).toISOString(), userType: 'external', entrypoint: 'cli', cwd: this.cwd, sessionId: this.id, version: '2.1.332', gitBranch: 'main' };
    if (this.agentId) r.agentId = this.agentId;
    this.parent = uuid;
    return r;
  }
  /** A prompt typed by the human. */
  prompt(text) {
    this.openMsg = null; this.promptIndex += 1;
    const r = this.base('user');
    Object.assign(r, { message: { role: 'user', content: text }, origin: { kind: 'human' }, turnOrigin: 'human', promptSource: 'cli', permissionMode: 'default', turnPosition: { promptIndex: this.promptIndex, turnIndex: this.promptIndex } });
    this.records.push(r);
    return this.tick(900);
  }
  /** First record of a subagent transcript: the delegated prompt. */
  promptRaw(text) { const r = this.base('user'); r.message = { role: 'user', content: text }; this.records.push(r); return this.tick(600); }
  block(block, stop) {
    if (!this.openMsg) {
      this.msgN += 1;
      const grown = 600 + (this.msgN % 5) * 350;
      this.openMsg = { id: `msg_${this.id.slice(0, 6)}${hex(this.msgN, 6)}`, usage: { input_tokens: 14, output_tokens: 180 + (this.msgN % 7) * 95, cache_read_input_tokens: this.context, cache_creation_input_tokens: grown } };
      this.context += grown;
    }
    const m = this.openMsg;
    const r = this.base('assistant');
    r.message = { id: m.id, type: 'message', role: 'assistant', model: this.model, content: [block], stop_reason: stop, stop_sequence: null, usage: m.usage };
    r.requestId = `req_${m.id.slice(4)}`;
    this.records.push(r);
    return r;
  }
  /** Narration inside a turn (the model keeps going). */
  say(text) { this.block({ type: 'text', text }, 'tool_use'); return this.tick(700); }
  /** Final answer of a turn. */
  end(text) { this.openMsg = null; this.block({ type: 'text', text }, 'end_turn'); this.openMsg = null; return this.tick(500); }
  /** A tool_use and, unless res.pending, its tool_result. res: {text} | {error} | {pending:true}, plus {structured, ms}. */
  tool(name, input, res = {}) {
    this.toolN += 1;
    const id = `toolu_${this.id.slice(0, 6)}${hex(this.toolN, 8)}`;
    const use = this.block({ type: 'tool_use', id, name, input }, 'tool_use');
    this.openMsg = null;
    this.tick(res.ms ?? 900);
    if (res.pending) return this;
    const isError = res.error !== undefined;
    const r = this.base('user');
    r.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: isError ? res.error : (res.text ?? ''), is_error: isError }] };
    r.sourceToolAssistantUUID = use.uuid;
    if (res.structured) r.toolUseResult = res.structured;
    else if (name === 'Bash') r.toolUseResult = { stdout: isError ? '' : (res.text ?? ''), stderr: isError ? res.error : '', interrupted: false, isImage: false, noOutputExpected: false };
    this.records.push(r);
    return this.tick(300);
  }
  pending(name, input) { return this.tool(name, input, { pending: true }); }
  raw(record) { this.records.push(record); return this; }
  /** An Agent call plus the subagent's own transcript. o: {description, build(sub), background?: true|'auto', running?, tool?} — tool: the call's name when it is not "Agent" */
  agent(o) {
    const agentId = `a${hex(this.agents.length + 1, 4)}${this.id.slice(0, 11).replace(/-/g, '')}`;
    const sub = new Fake({ id: this.id, cwd: o.cwd ?? this.cwd, start: this.clock + 400, model: 'claude-model-c', agentId, context: 9000, n: 5000 + this.agents.length * 1000, msgN: 500 + this.agents.length * 100, toolN: 9000 + this.agents.length * 100 });
    sub.promptRaw(o.description);
    o.build(sub);
    const toolUseId = `toolu_${this.id.slice(0, 6)}${hex(this.toolN + 1, 8)}`;
    this.agents.push({ agentId, sub, meta: { agentType: 'general-purpose', description: o.description, toolUseId, spawnDepth: 1, model: sub.model } });
    // background 'auto': Claude Code sent the agent to the background itself — the call did not ask for it, the result says so.
    const input = { description: o.description, subagent_type: 'general-purpose', prompt: o.description, ...(o.background === true ? { run_in_background: true } : {}) };
    if (o.background) this.tool('Agent', input, { text: 'Async agent launched successfully.', structured: { agentId, status: 'async_launched', isAsync: true, description: o.description } });
    else if (o.running) this.pending(o.tool ?? 'Agent', input);
    else this.tool(o.tool ?? 'Agent', input, { text: 'Agent finished.', ms: Math.max(1500, sub.clock - this.clock), structured: { agentId, status: 'completed', isAsync: false, description: o.description } });
    return this;
  }
  /** Marks the session as a live process in sessions/<pid>.json. */
  live(status = 'busy', extra = {}) { this.registry = { status, ...extra }; return this; }
}
/** A transcript line given as text (for JSON that JSON.stringify cannot write, or that is not JSON at all). */
const rawLine = (text) => ({ __rawLine: text });
const jsonl = (records) => records.map((r) => (r && r.__rawLine !== undefined ? r.__rawLine : JSON.stringify(r))).join('\n') + '\n';
const fileOf = (claude, f) => path.join(claude, 'projects', encodeCwd(f.cwd), `${f.id}.jsonl`);
const agentFileOf = (claude, f, i = 0) => path.join(claude, 'projects', encodeCwd(f.cwd), f.id, 'subagents', `agent-${f.agents[i].agentId}.jsonl`);
/** Writes sessions into `claude` in Claude Code's on-disk layout: projects/<cwd>/<id>.jsonl, <id>/subagents/, sessions/<pid>.json. */
function writeTree(claude, sessions) {
  let pid = 4100;
  for (const s of sessions) {
    fs.mkdirSync(path.dirname(fileOf(claude, s)), { recursive: true });
    fs.writeFileSync(fileOf(claude, s), jsonl(s.records));
    s.agents.forEach((a, i) => {
      const file = agentFileOf(claude, s, i);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, jsonl(a.sub.records));
      fs.writeFileSync(file.replace(/\.jsonl$/, '.meta.json'), JSON.stringify(a.meta));
    });
    if (s.registry) {
      pid += 1;
      fs.mkdirSync(path.join(claude, 'sessions'), { recursive: true });
      const at = Date.parse(s.records.at(-1)?.timestamp ?? '') || s.clock;
      fs.writeFileSync(path.join(claude, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: s.id, cwd: s.cwd, startedAt: Date.parse(s.records[0]?.timestamp ?? '') || at, version: '2.1.332', kind: 'interactive', entrypoint: 'cli', updatedAt: at, statusUpdatedAt: at, ...s.registry }));
    }
  }
  return claude;
}
/** Appends the records a Fake gained since `from` to its transcript, as a running session would. */
const appendTo = (file, records, from) => fs.appendFileSync(file, jsonl(records.slice(from)));
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

try {
  if (!process.argv[2] || !fs.existsSync(path.join(root, 'bin/centaur.js'))) done('UNDECIDED', `not a checkout: ${root}`);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
  for (const name of ['TMPDIR', 'TMP', 'TEMP']) process.env[name] = tmp;      // the browser's profile and scratch files land in here as well
  let chromium;
  try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch (e) { done('UNDECIDED', `playwright is not available here: ${e.message.split('\n')[0]}`); }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const DAY = 86_400_000;
  const NOW = Date.now();
  const many = (cwd, start, command, n, prompt) => { const f = new Fake({ cwd, start }).prompt(prompt); for (let i = 0; i < n; i += 1) f.tool('Bash', { command }, { text: 'ok' }); return f.end('끝났습니다.'); };

  // ── the sessions that exist when the tower starts ─────────────────────────────────────────────
  const old = many('/work/aaa-old', NOW - 20 * DAY, 'npm test', 80, '오래된 작업');
  const olds = [
    old,
    ...['bbb-old', 'ccc-old', 'ddd-old'].map((p, i) => many(`/work/${p}`, NOW - (19 - i) * DAY, 'make lint-all', 80, '린트 정리')),
    many('/work/eee-old', NOW - 15 * DAY, 'cargo nextest run', 80, '러스트 테스트'),
    ...[1, 2, 3, 4, 5, 6, 7].map((i) => many(`/work/p${i}`, NOW - (11 - i) * DAY, 'pnpm vitest run', 12, '프런트 테스트')),
  ];
  // ── the sessions of today, written once the tower runs ────────────────────────────────────────
  const cur = new Fake({ cwd: '/work/zzz-current', start: NOW - 120_000 }).prompt('지금 작업 zebra-quartz');
  cur.say('zebra-quartz 브랜치에서 시작합니다.').tool('Bash', { command: 'git switch zebra-quartz' }, { text: '' });
  cur.tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n3 failing' });
  cur.tool('Bash', { command: 'make lint-all' }, { text: 'ok' }).tool('Bash', { command: 'pnpm vitest run' }, { text: 'ok' });
  cur.agent({ description: '인프라 정리', build: (s) => s.tool('Bash', { command: 'terraform destroy -auto-approve' }, { text: 'Destroy complete' }).end('인프라 정리 완료-qzx 했습니다.') });
  cur.pending('AskUserQuestion', { questions: [{ question: 'npm test 가 실패하는데 계속할까요?' }] });
  const cur2 = new Fake({ cwd: '/work/yyy-busy', start: NOW - 300_000 }).prompt('러스트 테스트 고쳐줘');
  for (let i = 0; i < 30; i += 1) cur2.tool('Bash', { command: 'cargo nextest run' }, { error: 'Exit code 101\n1 failed' });
  cur2.pending('AskUserQuestion', { questions: [{ question: 'cargo nextest run 이 계속 실패합니다. 건너뛸까요?' }] });

  const claude = writeTree(newDir('claude'), olds);
  const home = newDir('home');
  const child = spawn(process.execPath, [path.join(root, 'bin/centaur.js'), 'tower', '--root', claude, '--home', home, '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const t = { out: '', err: '', exited: null, base: null, token: null, url: null };
  cleanups.push(() => { if (t.exited === null) child.kill('SIGKILL'); });
  child.stdout.on('data', (d) => { t.out += d; });
  child.stderr.on('data', (d) => { t.err += d; });
  child.on('exit', (code, signal) => { t.exited = code ?? signal; });
  for (let i = 0; i < 600 && t.exited === null && !t.base; i += 1) {
    const m = /(http:\/\/127\.0\.0\.1:\d+)\/#(token|ticket)=([A-Za-z0-9_-]+)/.exec(t.out);
    // A tree whose printed link carries a one-time ticket (D32): the script claims it for the token, as the page would,
    // and gives the browser a link of its own, minted with that token. On other trees the browser opens the printed link.
    if (m) { t.base = m[1]; t.url = m[0]; t.ticket = m[2] === 'ticket'; t.token = !t.ticket ? m[3] : (await (await fetch(`${m[1]}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': m[3] } })).json()).token ?? null; } else await sleep(50);
  }
  t.link = async () => (!t.ticket ? t.url : (await (await fetch(`${t.base}/api/tickets`, { method: 'POST', headers: { 'x-centaur-token': t.token, 'content-type': 'application/json' }, body: '{"kind":"page"}' })).json()).link);
  control(t.token !== null, `the tower does not start (exit ${t.exited}): ${t.err.trim().slice(0, 160)}`);
  const api = async (p) => { const r = await fetch(`${t.base}/api/${p}`, { headers: { 'x-centaur-token': t.token } }); return r.json(); };
  const search = async (q) => { const body = await api(`search?q=${encodeURIComponent(q)}`); return Array.isArray(body) ? { hits: body, truncated: null } : { hits: Array.isArray(body?.hits) ? body.hits : [], truncated: body?.truncated === true }; };
  control((await api('overview')).sessions.length === olds.length, `the tower must list the ${olds.length} old sessions at start`);

  // Today's sessions appear. A workflow subagent of the current one writes under subagents/workflows/<run>/.
  writeTree(claude, [cur, cur2]);
  const wfAgent = `a0101${cur.id.slice(0, 8)}`;
  const wf = new Fake({ id: cur.id, cwd: cur.cwd, start: NOW - 60_000, agentId: wfAgent, n: 20000, msgN: 2000, toolN: 20000 });
  wf.promptRaw('스테이징 정리').tool('Bash', { command: 'kubectl delete namespace staging' }, { text: 'namespace "staging" deleted' }).tool('StructuredOutput', { result: 'ok' }, { text: 'Structured output provided successfully' });
  const wfFile = path.join(claude, 'projects', encodeCwd(cur.cwd), cur.id, 'subagents', 'workflows', 'wf_00000001-001', `agent-${wfAgent}.jsonl`);
  fs.mkdirSync(path.dirname(wfFile), { recursive: true });
  fs.writeFileSync(wfFile, jsonl(wf.records));
  fs.writeFileSync(wfFile.replace(/\.jsonl$/, '.meta.json'), JSON.stringify({ agentType: 'workflow-subagent', description: '스테이징 정리', workflowPhase: 'Run', spawnDepth: 1, inWorkflowRun: true }));
  // Wait until both are listed and the current one's subagent has been read…
  const waitFor = async (what, test) => {
    for (let i = 0; i < 450; i += 1) { if (await test()) return; if (t.exited !== null) done('UNDECIDED', `the tower exited (${t.exited}) while waiting for ${what}`); await sleep(100); }
    done('UNDECIDED', `45 s were not enough for ${what}`);
  };
  await waitFor('the new sessions to be listed', async () => { const ids = (await api('overview')).sessions.map((r) => r.id); return ids.includes(cur.id) && ids.includes(cur2.id); });
  await waitFor('the subagent of the current session to be read', async () => ((await api(`sessions/${cur.id}`)).agents ?? []).some((a) => a.agentId === cur.agents[0].agentId && a.tools >= 1));
  // …then one more pass, proven by a title written only now: every transcript that existed before it has been read by then.
  for (const [f, title] of [[cur, '현재 세션 (표식)'], [cur2, '바쁜 세션 (표식)']]) {
    fs.appendFileSync(fileOf(claude, f), `${JSON.stringify({ type: 'custom-title', customTitle: title, sessionId: f.id })}\n`);
    await waitFor(`the title of ${f.cwd} to show`, async () => (await api('overview')).sessions.find((r) => r.id === f.id)?.title === title);
  }

  // ── what the API answers ──────────────────────────────────────────────────────────────────────
  const from = (r, f) => r.hits.filter((h) => h.id === f.id);
  const told = (r) => (r.truncated === null ? 'cannot say (a bare list)' : r.truncated ? 'says more exist' : 'says nothing more exists');
  const npm = await search('npm test');
  const terraform = await search('terraform destroy');
  const three = await search('zebra-quartz');
  const oldPrompt = await search('오래된 작업');
  control(three.hits.length === 3 && from(three, cur).length === 3 && three.truncated !== true, `a word that occurs three times in the current session must give exactly those three hits and no truncation (got ${three.hits.length} hits, ${told(three)})`);
  control(oldPrompt.hits.length === 1 && from(oldPrompt, old).length === 1, `the old session's prompt must be found (got ${oldPrompt.hits.length} hits)`);
  const lint = await search('make lint-all');
  const cargo = await search('cargo nextest run');
  const vitest = await search('pnpm vitest run');
  const kubectl = await search('kubectl delete');
  const said = await search('인프라 정리 완료-qzx');

  // ── what the page shows ───────────────────────────────────────────────────────────────────────
  const browser = await chromium.launch();
  cleanups.push(() => { browser.close().catch(() => {}); });
  const page = await browser.newPage();
  await page.goto(await t.link());
  await page.waitForSelector('input.search', { timeout: 30_000 });
  /** Searches as a user would land on it, waits for `expect` hits to be drawn (or the "nothing" line), and reads the pane. */
  const pane = async (q, expect) => {
    await page.evaluate((query) => { window.location.hash = `#/search/${encodeURIComponent(query)}`; }, q);
    await page.waitForFunction(({ query, n }) => {
      const h1 = [...document.querySelectorAll('h1')].find((h) => h.textContent.includes(query));
      if (!h1) return false;
      const links = h1.parentElement.querySelectorAll('a').length;
      return n === 0 ? links === 0 && h1.parentElement.textContent.trim().length > h1.textContent.trim().length : links === n;
    }, { query: q, n: expect }, { timeout: 30_000 });
    return page.evaluate((query) => {
      const h1 = [...document.querySelectorAll('h1')].find((h) => h.textContent.includes(query));
      const box = h1.parentElement.cloneNode(true);
      const links = [...box.querySelectorAll('a')].map((a) => a.getAttribute('href'));
      box.querySelectorAll('h1, a').forEach((el) => el.remove());
      return { heading: h1.textContent.trim(), links, rest: box.textContent.replace(/\s+/g, ' ').trim() };
    }, q);
  };
  const npmPane = await pane('npm test', npm.hits.length);
  const threePane = await pane('zebra-quartz', 3);
  const terraformPane = await pane('terraform destroy', terraform.hits.length);
  await browser.close();
  child.kill('SIGTERM');
  for (let i = 0; i < 100 && t.exited === null; i += 1) await sleep(50);
  control(threePane.links.length === 3 && threePane.rest === '', `for three hits the page must show three results and nothing else (got ${threePane.links.length} results and "${threePane.rest}")`);

  // ── verdict ───────────────────────────────────────────────────────────────────────────────────
  const hasQuestion = (r, f, word) => from(r, f).some((h) => String(h.excerpt).includes(word));
  const finding = [
    ['"npm test" reaches the current session (its failing command and its question)', from(npm, cur).length >= 2 && hasQuestion(npm, cur, '계속할까요') && npmPane.links.some((href) => href.includes(cur.id)),
      `${npm.hits.length} hits, ${from(npm, cur).length} from the current session, ${from(npm, old).length} from the old one`],
    ['"npm test" tells the user that more exist', npmPane.rest !== '' && npm.truncated === true,
      `the page shows "${npmPane.heading}"${npmPane.rest ? ` and "${npmPane.rest}"` : ' and nothing else'}; the API ${told(npm)}`],
    ['"terraform destroy" (run by a subagent) is found', from(terraform, cur).length >= 1 && terraformPane.links.some((href) => href.includes(cur.id)),
      `${terraform.hits.length} hit(s), page: "${terraformPane.heading}"`],
  ];
  const variations = [
    ['"make lint-all": three old sessions with 80 matches each ahead of the current one', from(lint, cur).length >= 1, `${lint.hits.length} hits, ${from(lint, cur).length} from the current session`],
    ['"cargo nextest run": the current session has 30 matches, its question is the newest', hasQuestion(cargo, cur2, '건너뛸까요'), `${cargo.hits.length} hits, ${from(cargo, cur2).length} from that session, question ${hasQuestion(cargo, cur2, '건너뛸까요') ? 'among them' : 'missing'}`],
    ['"pnpm vitest run": seven sessions with 12 matches each and one in the current session', from(vitest, cur).length >= 1 && vitest.truncated === true, `${vitest.hits.length} hits, ${from(vitest, cur).length} from the current session, the API ${told(vitest)}`],
    ['"kubectl delete" (run by a workflow subagent) is found', from(kubectl, cur).length >= 1, `${kubectl.hits.length} hit(s)`],
    ['a phrase only the subagent said is found', from(said, cur).length >= 1, `${said.hits.length} hit(s)`],
  ];
  const bad = (list) => list.filter(([, ok]) => !ok).map(([label, , seen]) => `${label}: ${seen}`);
  const badFinding = bad(finding);
  const badVariations = bad(variations);
  if (badFinding.length === finding.length) done('OPEN', `${badFinding.join(' | ')}; variations wrong: ${badVariations.length} of ${variations.length}${badVariations.length ? ` (${badVariations.join(' | ')})` : ''}`);
  if (badFinding.length || badVariations.length) done('PARTIAL', `still wrong — ${[...badFinding, ...badVariations].join(' | ')} — right: ${[...finding, ...variations].filter(([, ok]) => ok).map(([label, , seen]) => `${label}: ${seen}`).join(' | ')}`);
  done('FIXED', `${finding.map(([label, , seen]) => `${label}: ${seen}`).join(' | ')}; variations — ${variations.map(([label, , seen]) => `${label}: ${seen}`).join(' | ')}; a word with three matches: three results and no remark`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
