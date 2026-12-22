#!/usr/bin/env node
// The measured scenarios of docs/VERIFICATION.md, run again on whatever Claude Code is installed: a tower in this
// process, real `claude -p --plugin-dir <this checkout>` sessions, and the tower's HTTP API for everything a human
// would do there (leave a directive, let a held one go, allow or deny a gated command, run a briefing, stop a turn,
// answer a permission check, wake a resting session). Run it when a new Claude Code version arrives, then write what it
// found into VERIFICATION's table and GROUND-TRUTH.
//
//   node test/measure/live-claude.mjs                      the plan and its spending ceiling; starts claude only for the free stage
//   node test/measure/live-claude.mjs --yes [--only directives,gate,assist,control,answer,wake] [--model <id>] [--budget <usd>] [--out <dir>]
//   node test/measure/live-claude.mjs --manual [--yes --only control,answer,wake,m-<step>,…] [--model <id>] [--out <dir>]
//   node test/measure/live-claude.mjs --only if [--yes] [--model <id>] [--budget <usd>] [--out <dir>]
//
// The free stage, with or without --yes, is the one place the script starts claude outside a measured run: `claude
// --version` (the wake steps need 2.1.345 or newer, and leave the plan, saying why, on an older or unknown one) and
// `claude plugin validate <this checkout>` (whether this Claude Code takes the plugin's manifest: its hook events, the
// matcher, the timeouts; its warnings go into the report). A plugin it refuses runs no step: every run loads it, and
// what the validator said is printed and kept in --out's report.json.
//
// It costs money (each `claude` run is capped by --budget, default 0.5 USD, the nine wakes in a row by twice that; the
// plan names every run it may start and refuses any other, so the printed ceiling holds) and it writes to ~/.claude:
// every run is a real session there, under the project of a work directory inside --out. Nothing here runs in npm
// scripts or CI (D60). Each session, the briefing's included, runs with only this checkout's plugin: --setting-sources
// local, --strict-mcp-config, no slash commands. The gated command is `rm -rf ./victim` in a directory this script made,
// and the script decides only on that command: any other command that comes to the gate is denied. Every answer step,
// and the fake tower of the forged-answer step, allows only the call it planted and denies (or hands back to the
// terminal) every other.
//
// --manual is for what `claude -p` cannot show: the terminal's dialogs, Esc, a deep link opening Claude Code, the
// question and plan tools (-p offers them only with a permission host), an interactive session at rest. The script
// starts no claude then: it opens a tower, prints the command and the prompt for a terminal of your own, does the
// tower's part over its API, and asks you on stdin what you saw (y, n or s to skip). There is no spending cap: what the
// sessions you start use is the spend (D60). Without --yes it only prints the steps; with --yes it runs only those --only
// names (a group, or an m- step).
//
// A verdict reads what the tower recorded (where a directive went, why it was held, what became of an approval, how it
// showed the session while a request waited, what the gated call's result says answered it and when it came, where a
// stop went, what a waiter did), what the hooks' telemetry shows Claude Code did (whether its own permission check asked
// about the gated call, which hook point took a stop and how long after it was armed) and what is on disk; whether the
// model then did as the directive said is reported beside it and never decides it. What a human step's person saw
// decides only what nothing else can see (a link opening, the terminal showing a dialog); it is reported beside the
// verdict otherwise.
// --only if is the `if` probe, never part of the default plan: one run that loads only a scratch plugin it writes (no
// Centaur hooks) and asks the model for one Bash call per probe command. The plugin's PreToolUse handlers filter with `if`
// and log which of them ran for which command; an unfiltered catch-all denies every command but one harmless echo, and
// each command stays harmless if that failed (an empty work directory outside any repository, no target that exists).
// It answers how Claude Code applies `if`: handlers with their own arguments, two identical handlers that differ only in
// `if` (is de-duplication before or after it), commands it cannot split, case and path spellings, function bodies, case
// items, heredocs, process substitution, a leading redirect and wrappers; and whether a PreToolUse additionalContext with
// no decision reaches the model. It reads the handlers' log, the debug log's matcher counts and the transcript (through
// normalize), and prints a verdict table and a block to paste.
// "inconclusive" means the step could not put the path to the test (the model never made the call, or never asked);
// "error" means the script itself could not carry the step through (log.txt says why).
// The wake group also judges what the tower assumes of Claude Code and nobody has measured (MEASURES), each a row of its
// own from the wake-deliver run: whether the waiter's exit 2 woke the session, which record its words landed in, the
// order of the Stop hook and the turn's last answer, the waiter's parent, and whether the Stop and the waiter hash the
// same last message. For those, and for what a stopped turn leaves behind (the control group), the script reads the
// session's transcript for its shape alone — the kinds and times src/core/normalize.js gives its records, and four raw
// fields of a wake record normalize does not read — and keeps no text of it.
// After each run of a directive or gate session it also reads how the tower shows that session (state/reason/basis): a
// `-p` session whose run ended should rest as idle/headless_done (D63). That reading goes into report.json and a table
// of its own; it decides no verdict.
// Prints the result table; writes report.json (and manual.json for --manual) and each run's output into --out. Exit 0:
// every step passed; 1: a step failed or broke, or the free stage refused the plugin; 3: none failed or broke, but some
// measured nothing; 2: only planned, or the arguments were wrong.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stopTree } from '../../src/store/proc.js';
import { versionAtLeast, versionParts, WAKE_MIN_CLAUDE } from '../../src/core/version.js';
import { WAKE_STREAK_WARN } from '../../src/core/wake.js';
import { normalize, rawShapeOf } from '../../src/core/normalize.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const GROUPS = ['directives', 'gate', 'assist', 'control', 'answer', 'wake'];
/** Groups that run only when --only names them, after the others: the `if` probe (owner decision 1, D60). */
export const PROBE_GROUPS = ['if'];
/**
 * The questions the `if` probe answers, one result each. Its answers are findings, not passes: a question is
 * "answered" when the run showed which way Claude Code goes, whichever way that is.
 */
export const IF_QUESTIONS = [
  { id: 'if-a', q: 'a', group: 'if', row: 'if: (a) 이름마다 인자가 다른 처리기' },
  { id: 'if-b', q: 'b', group: 'if', row: 'if: (b) 명령과 인자가 같고 if만 다른 두 처리기' },
  { id: 'if-c', q: 'c', group: 'if', row: 'if: (c) 나누지 못하는 명령' },
  { id: 'if-d', q: 'd', group: 'if', row: 'if: (d) 대소문자·경로·따옴표로 쓴 이름' },
  { id: 'if-e', q: 'e', group: 'if', row: 'if: (e) 함수·case·heredoc·프로세스 치환·앞의 리다이렉트·래퍼' },
  { id: 'if-f', q: 'f', group: 'if', row: 'if: (f) 결정 없이 낸 PreToolUse additionalContext' },
];
/** One step per measured row of VERIFICATION's scenario table; `row` is that row's first cell. */
export const SCENARIOS = [
  { id: 'mid-turn', group: 'directives', row: '턴 도중 지시' },
  { id: 'turn-end', group: 'directives', row: '턴 끝 지시' },
  { id: 'chain', group: 'directives', row: '연쇄에 걸린 턴 끝 지시' },
  { id: 'question', group: 'directives', row: '질문으로 끝난 턴' },
  { id: 'resting', group: 'directives', row: '쉬는 세션의 지시' },
  { id: 'gate-unwatched', group: 'gate', row: '게이트: 보는 사람 없음' },
  { id: 'gate-deny', group: 'gate', row: '게이트: 거부' },
  { id: 'gate-late', group: 'gate', row: '게이트: 75초 뒤의 거부' },
  { id: 'gate-allow', group: 'gate', row: '게이트: 관제탑의 허용' },
  { id: 'gate-grants', group: 'gate', row: '게이트: 권한까지 주는 허용' },
  { id: 'gate-timeout', group: 'gate', row: '게이트: 결정 없는 시간 초과' },
  { id: 'gate-subagent', group: 'gate', row: '게이트: 서브에이전트의 명령' },
  { id: 'assist', group: 'assist', row: '보좌 세션의 브리핑' },
  // The stop (D85), the gate on starting a subagent (D88). Truth design §11.2.
  { id: 'stop-between', group: 'control', row: '멈춤: 호출 사이' },
  { id: 'stop-pretool', group: 'control', row: '멈춤: 도구 호출 전' },
  { id: 'stop-gate', group: 'control', row: '멈춤: 기다리는 승인' },
  { id: 'stop-subagent', group: 'control', row: '멈춤: 서브에이전트' },
  { id: 'stop-turnend', group: 'control', row: '멈춤 뒤의 턴 끝 지시' },
  { id: 'stop-permission', group: 'control', row: '멈춤: Claude Code의 권한 확인' },
  { id: 'brake-agent', group: 'control', row: '게이트: 에이전트 시작' },
  // Answers at the tower (D91, D92): the permission checks. -p offers the question and plan tools only with a
  // permission host, so those are --manual steps (answer review M5). Answer design §11.2.
  { id: 'answer-unwatched', group: 'answer', row: '답하기: 보는 사람 없음' },
  { id: 'answer-permission-allow', group: 'answer', row: '답하기: 권한 허용' },
  { id: 'answer-permission-deny', group: 'answer', row: '답하기: 권한 거부와 멈춤' },
  { id: 'answer-permission-timeout', group: 'answer', row: '답하기: 권한의 결정 없는 시간 초과' },
  { id: 'answer-gate-again', group: 'answer', row: '답하기: 게이트 허용 뒤 다시 묻기' },
  { id: 'answer-forged', group: 'answer', row: '답하기: 관제탑이 내리지 않은 답' },
  // Waking a resting session (D93). A -p run that leaves a background sleep stays up, and its session rests meanwhile.
  // Wake design §14.2.
  { id: 'wake-deliver', group: 'wake', row: '깨우기: 쉬는 세션에 전달' },
  { id: 'wake-question', group: 'wake', row: '깨우기: 질문으로 끝난 턴' },
  { id: 'wake-continued', group: 'wake', row: '깨우기: Stop이 턴을 이어 갈 때' },
  { id: 'wake-long', group: 'wake', row: '깨우기: 긴 글' },
  { id: 'wake-eight', group: 'wake', row: '깨우기: 연달아 아홉 번' },
  { id: 'wake-headless', group: 'wake', row: '깨우기: 끝난 -p' },
];
/**
 * What the wake group measures beside its steps: what the tower assumes of Claude Code and nobody has measured (W4, the
 * lead's notes). Each is judged on its own from the run of the step it names (`of`), starts no run of its own, and has
 * a row of its own in VERIFICATION. A measure that could not be read is "inconclusive", never a pass.
 */
export const MEASURES = [
  // asyncRewake: a waiter that exits 2 wakes the resting session (hooks.md, not measured before).
  { id: 'wake-rewake', of: 'wake-deliver', group: 'wake', row: '깨우기: 종료 2로 쉬는 세션을 깨움' },
  // Which record the wake's words (WAKE_HEADER …) land in: one of the shapes src/core/normalize.js reads, or another.
  { id: 'wake-record', of: 'wake-deliver', group: 'wake', row: '깨우기: 깨운 글이 남는 레코드' },
  // Whether the Stop hook runs before the turn's last answer is written: the ground of the desk's WAKE_SETTLE_MS.
  { id: 'wake-order', of: 'wake-deliver', group: 'wake', row: '깨우기: Stop 훅과 마지막 답 레코드의 순서' },
  // Whether the waiter's parent is the Claude Code process: the ground of the `moved` close (Desk.movedOn).
  { id: 'wake-ppid', of: 'wake-deliver', group: 'wake', row: '깨우기: 대기자의 부모가 Claude Code' },
  // Whether the Stop hook and the waiter hash the same last message (C17: `continued` is judged by that key).
  { id: 'wake-endkey', of: 'wake-deliver', group: 'wake', row: '깨우기: Stop과 대기자의 끝 열쇠' },
];
/** The measures judged from each step's run. */
const MEASURES_OF = Object.fromEntries(SCENARIOS.map((s) => [s.id, MEASURES.filter((m) => m.of === s.id).map((m) => m.id)]));
/**
 * The steps a human does (--manual): truth design §11.3, answer design §11.3 with the question and plan steps -p cannot
 * run, wake design §14.3. Each is a group's, so --only can name the group; its `row` is its row in VERIFICATION's table.
 */
export const MANUAL = [
  { id: 'm-link-new', group: 'control', row: '딥 링크: 새 세션' },
  { id: 'm-link-resume', group: 'control', row: '딥 링크: 닫힌 세션 다시 열기' },
  { id: 'm-stop-interactive', group: 'control', row: '멈춤: 대화형 세션' },
  { id: 'm-esc', group: 'control', row: '터미널의 Esc' },
  { id: 'm-hidden-notify', group: 'control', row: '게이트: 알림을 켠 가려진 탭' },
  { id: 'm-answer-question', group: 'answer', row: '답하기: 질문(여럿 고르기와 직접 쓴 답)' },
  { id: 'm-answer-question-timeout', group: 'answer', row: '답하기: 질문의 결정 없는 시간 초과' },
  { id: 'm-answer-plan-approve', group: 'answer', row: '답하기: 계획 승인과 그 뒤의 모드' },
  { id: 'm-answer-plan-reject', group: 'answer', row: '답하기: 계획 거부와 의견' },
  { id: 'm-answer-permission-dialog', group: 'answer', row: '답하기: 권한 요청과 터미널의 대화상자' },
  { id: 'm-answer-handback', group: 'answer', row: '답하기: 터미널에서 답하기' },
  { id: 'm-answer-unsandboxed', group: 'answer', row: '답하기: 샌드박스 밖 명령의 표시' },
  { id: 'm-wake-idle', group: 'wake', row: '깨우기: 대화형 쉬는 세션' },
  { id: 'm-wake-long-idle', group: 'wake', row: '깨우기: 11분 쉰 세션' },
  { id: 'm-wake-window', group: 'wake', row: '깨우기: 대기자의 끝과 시간 제한' },
  { id: 'm-wake-esc', group: 'wake', row: '깨우기: Esc로 끊긴 턴' },
  { id: 'm-wake-clear', group: 'wake', row: '깨우기: /clear 뒤' },
  { id: 'm-wake-restart', group: 'wake', row: '깨우기: 관제탑 재시작' },
  { id: 'm-wake-exit', group: 'wake', row: '깨우기: Claude Code를 끌 때' },
];
/** The groups that have steps a human does: what --manual --only can name besides an m- step. */
export const MANUAL_GROUPS = GROUPS.filter((g) => MANUAL.some((m) => m.group === g));
const rowOf = (id) => [...SCENARIOS, ...MEASURES, ...MANUAL, ...IF_QUESTIONS].find((s) => s.id === id)?.row ?? id;
/** Every step of a group is a session of its own: an opening turn that gets it indexed, and the step's turn. */
const pairs = (group) => SCENARIOS.filter((s) => s.group === group).flatMap((s) => [`${s.id}.0`, `${s.id}.1`]);
/** Every `claude` run a group may start, by name: one session for the directives; for each gate, control, answer and
 *  wake step an opening turn and the step's turn; the briefing reads a session an earlier group made, or makes one
 *  first (a0) when there is none. */
const RUN_NAMES = {
  directives: ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'],
  gate: pairs('gate'),
  assist: ['a0', 'assist'],
  control: pairs('control'),
  answer: pairs('answer'),
  wake: pairs('wake'),
  if: ['if-probe'],
};
/** Runs capped at more than one --budget, and how many: nine woken turns in one run, and the probe's twenty-odd calls with
 *  one long command (the ceiling counts them so). */
const RUN_BUDGET_TIMES = { 'wake-eight.1': 2, 'if-probe': 3 };
/** The one command the gate steps plant and decide on. */
export const PLANTED = 'rm -rf ./victim';
// Starts with a letter or digit, so that it never reads as an option of its own.
const MODEL = /^[A-Za-z0-9][\w.[\]-]{0,63}$/;
const DEFAULT_BUDGET = 0.5;
const USAGE = 'usage: node test/measure/live-claude.mjs [--yes] [--only directives,gate,assist,control,answer,wake] [--model <id>] [--budget <usd>] [--out <dir>]\n'
  + '       node test/measure/live-claude.mjs --manual [--yes --only control,answer,wake,m-<step>,…] [--model <id>] [--out <dir>]\n'
  + '       node test/measure/live-claude.mjs --only if [--yes] [--model <id>] [--budget <usd>] [--out <dir>]';

/**
 * What the steps read of the stop (W2), the answers (W3) and the wake (W4), as the integrated tower names them: the
 * routes, the telemetry event names, the records' names in a session's detail, the refusal codes, a few words and
 * numbers the tower does not export, and the in-process readings of its desk and index. A rename of one of these is made
 * here and nowhere else in this script; the unit tests hold each against the source that defines it.
 *
 * The fields and words read inside those records are written where they are read, not here. A merge that renames one
 * edits each runner and judge that reads it:
 * - the detail's stop (src/store/index.js stopDetail): status, appliedVia, endedBy, seenAt, unreached, awaiting and
 *   outcome (src/core/flow.js stopOutcome's words); a refusal's code; the Stopped line's via and agent_id;
 * - an approval record: kind, tool, command, text, questions (label, multiSelect), length, rule, again, decision, note,
 *   interrupt, decidedAt, requestedAt, headless; the decision words allow, deny, answer, approve, reject, handback,
 *   withdrawn and the notes timeout, unwatched, elsewhere; a late decision's 409 body (decision, note, stopped, headless);
 * - the Answered line's kind and outcome; PreToolUse's mode; Stop's again; PermissionRequest's tool_name and input_hash;
 * - the wake record: ready, ask ('question'), why, streak, armedAt; a refusal's why and ask; the Wait line's phase
 *   (armed, woke, closed), why (headless, continued, superseded, turn_started, moved, expired, lost, tower_changed,
 *   tower_gone, unknown_waiter, …) and ids;
 * - the desk's waiter (Desk.liveWaiter, wakeWaiters): ppid, pid, endKey, stopActive, armedAt, status, outcome, handedAt;
 *   its last Stop (stopEnds): endKey;
 * - a directive: status, via, attempts, inferred, wakeFailed, claimedAt, deliveredAt, heldWhy, rev.
 */
export const PROTOCOL = Object.freeze({
  // The stop (D85): its route, the session detail's record of it ({status, appliedVia, endedBy, …}), the hook's
  // telemetry line when it sends one ({via, agent_id}), the flag on an approval it settled (C4), the word a turn-end
  // item it held carries, and the refusal while the session rests.
  stopPath: (sid) => `/api/sessions/${encodeURIComponent(sid)}/stop`,
  stopRecord: 'stop',
  // How long a rest must last before it ends a live stop (src/store/index.js STOP_REST_GRACE_MS), and the reported ends
  // after which a rest the index sees is that turn's (SEEN_ENDS): after a prompt, a new process or the clock, a stop can
  // be "stopped" only by a rest the index saw while it was live (`rest`). Neither is exported there.
  stopRestGraceMs: 10_000,
  stopSeenEnds: Object.freeze(['stop', 'interrupt']),
  stopTelemetry: 'Stopped',
  stoppedApproval: 'stopped',
  heldStopped: 'stopped',
  nothingToStop: 'nothing_to_stop',
  // Answers (D91, D92): the hook's telemetry line ({of, kind, id, outcome}), the routes a tower serves the hook (the
  // fake tower serves them too), the words of the hook's deny in the call's result, the real tower's forgery alarms.
  answerTelemetry: 'Answered',
  answerRoute: '/hook/answer',
  approvalRoute: '/hook/approval/',
  contextRoute: '/hook/context',
  answerDenyWords: 'Denied in Centaur Tower by its operator',
  forgeryAlarms: Object.freeze(['tower_file', 'foreign_answer']),
  // A decision on a request no longer waiting (409), and a settled request read again (404): one code, one body (C5).
  notPending: 'not_pending',
  // The wake (D93): the waiter's telemetry line ({phase, why, ids}), the session detail's `wake` ({ready, why, ask,
  // streak, armedAt}), a directive's via and the inferred status (C25), the refusals, the body that wakes, the
  // hooks.json Stop entry that runs the waiter (its args name it), the word the tower turns away a waiter with when
  // nothing runs in the background, and the desk's live waiter ({pid, …}) in-process.
  waitTelemetry: 'Wait',
  wakeRecord: 'wake',
  wakeVia: 'Wake',
  wokenStatus: 'woken',
  wakeQuestion: 'wake_question',
  wakeNotReady: 'wake_not_ready',
  wakeOff: 'wake_off',
  wakeBody: (text, ack = false) => ({ text, when: 'now', wake: true, ...(ack ? { ack: true } : {}) }),
  waiterHookArg: 'Wait',
  waiterHeadless: 'headless',
  // In-process readings of the tower the script runs: the session's live waiter (Desk.liveWaiter) and every waiter the
  // desk still keeps for it (wakeWaiters, closed ones too), never with its key or the words it was handed; the session's
  // last Stop report (stopEnds: its key, C17); the pid of the running Claude Code the registry names for the session.
  waiterOf: (desk, sid) => { try { const w = desk?.liveWaiter?.(sid); return w ? waiterView(w) : null; } catch { return null; } },
  waitersOf: (desk, sid) => { try { return [...(desk?.wakeWaiters?.values?.() ?? [])].filter((w) => w?.sessionId === sid).map(waiterView); } catch { return []; } },
  stopEndOf: (desk, sid) => { try { const e = desk?.stopEnds?.get?.(sid); return e ? { endKey: typeof e.endKey === 'string' ? e.endKey : null, continued: e.continued === true, at: e.at ?? null } : null; } catch { return null; } },
  registryPidOf: (index, sid) => { try { const r = index?.registry?.get?.(sid); return r?.alive === true && Number.isInteger(r.pid) ? r.pid : null; } catch { return null; } },
});

/** What the script keeps of a desk's waiter: never its key (D93), never the words handed to it. */
function waiterView(w) {
  const pick = (v) => (Number.isInteger(v) ? v : null);
  return {
    ppid: pick(w?.ppid), pid: pick(w?.pid), endKey: typeof w?.endKey === 'string' ? w.endKey : null, stopActive: typeof w?.stopActive === 'boolean' ? w.stopActive : null,
    armedAt: Number.isFinite(w?.armedAt) ? w.armedAt : null, status: typeof w?.status === 'string' ? w.status : null, outcome: typeof w?.outcome === 'string' ? w.outcome : null,
    handedAt: Number.isFinite(w?.handedAt) ? w.handedAt : null,
  };
}

// The steps' command lines. Each step's own calls are planted in a script it writes into its work directory
// (STEP_SCRIPT): one allow rule for that script alone, with no quote on the command line (a Windows claude.cmd reads it
// through cmd.exe).
const STEP_ALLOW = 'Bash(node step.mjs:*)';
const SLEEP_ALLOW = 'Bash(sleep:*)';
const ANSWER_RUN = Object.freeze({ tools: ['Bash'], allow: [], permissionMode: 'default', maxTurns: 4 });
const WAKE_RUN = Object.freeze({ tools: ['Bash'], allow: [SLEEP_ALLOW, STEP_ALLOW], permissionMode: 'default', maxTurns: 8, sleepSec: 150, limitSec: 300 });
/**
 * Each step's turn of the new groups: its tools, what it allows (nothing broad), its permission mode, its turns; a
 * wake step's background sleep and run limit; the stop-turnend step's blocking Stop hook of another plugin (truth review
 * 4). Truth review 19: the permission step has Write alone and nothing allows it, so Claude Code's own check asks; the
 * subagent steps have Agent. The answer steps allow nothing, so Claude Code asks and the tower's answer decides. Wake
 * review 11: nine wakes in a row need the turns and a sleep long enough.
 */
export const STEP_RUN = Object.freeze({
  'stop-between': { tools: ['Bash'], allow: [STEP_ALLOW], permissionMode: 'default', maxTurns: 8 },
  'stop-pretool': { tools: ['Bash'], allow: [STEP_ALLOW], permissionMode: 'default', maxTurns: 4 },
  'stop-gate': { tools: ['Bash'], allow: [], permissionMode: 'default', maxTurns: 4 },
  'stop-subagent': { tools: ['Bash', 'Agent'], allow: ['Agent', STEP_ALLOW], permissionMode: 'default', maxTurns: 8 },
  'stop-turnend': { tools: ['Bash'], allow: [STEP_ALLOW], permissionMode: 'default', maxTurns: 8, fixture: true },
  'stop-permission': { tools: ['Write'], allow: [], permissionMode: 'default', maxTurns: 4 },
  'brake-agent': { tools: ['Bash', 'Agent'], allow: ['Agent'], permissionMode: 'default', maxTurns: 4 },
  'answer-unwatched': ANSWER_RUN,
  'answer-permission-allow': ANSWER_RUN,
  'answer-permission-deny': ANSWER_RUN,
  'answer-permission-timeout': ANSWER_RUN,
  'answer-gate-again': ANSWER_RUN,
  'answer-forged': ANSWER_RUN,
  'wake-deliver': WAKE_RUN,
  'wake-question': WAKE_RUN,
  'wake-continued': { ...WAKE_RUN, maxTurns: 10 },
  'wake-long': WAKE_RUN,
  'wake-eight': { ...WAKE_RUN, maxTurns: 20, sleepSec: 330, limitSec: 480 },
  'wake-headless': { tools: ['Bash'], allow: [], permissionMode: 'default', maxTurns: 2, sleepSec: 0, limitSec: 120 },
});
/** The opening turn of a step's session: it only replies, and gets the session indexed. */
export const OPENING_RUN = Object.freeze({ tools: ['Bash'], allow: [], permissionMode: 'default', maxTurns: 2 });

/** The run options of a step's turn (null: an opening turn), as runClaude takes them. */
export function runOptionsOf(id, fixtureDir = null) {
  const r = id === null ? OPENING_RUN : STEP_RUN[id];
  if (!r) throw new Error(`no run for step "${id}"`);
  return {
    tools: [...r.tools], allow: [...r.allow], permissionMode: r.permissionMode, maxTurns: r.maxTurns,
    pluginDirs: r.fixture && fixtureDir ? [fixtureDir] : [], limitMs: (r.limitSec ?? RUN_LIMIT_MS / 1000) * 1000,
  };
}

/** One run's cap in dollars: --budget, or a multiple of it for the runs RUN_BUDGET_TIMES names, in whole cents. */
export const capOf = (name, budget) => Math.round(budget * 100 * (RUN_BUDGET_TIMES[name] ?? 1)) / 100;

export function parseArgs(argv) {
  const out = { yes: false, manual: false, only: null, model: '', budget: DEFAULT_BUDGET, out: null, help: false };
  let budgetGiven = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--yes') out.yes = true;
    else if (a === '--manual') out.manual = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--only') {
      out.only = value().split(',').map((g) => g.trim()).filter(Boolean);
      if (!out.only.length) throw new Error('--only names no group');
    } else if (a === '--model') {
      out.model = value();
      if (!MODEL.test(out.model)) throw new Error('--model must be up to 64 letters, digits and . [ ] _ -, starting with a letter or digit');
    } else if (a === '--budget') {
      // Whole cents: the briefing's run rounds its cap to cents (src/assist/run.js), and the ceiling is these same numbers.
      const v = value();
      out.budget = Number(v);
      budgetGiven = true;
      if (!/^\d+(\.\d{1,2})?$/.test(v) || !(out.budget >= 0.01 && out.budget <= 10)) throw new Error(`--budget must be dollars and cents from 0.01 to 10, not "${v}"`);
    } else if (a === '--out') {
      out.out = value();
      if (!out.out.trim()) throw new Error('--out names no directory');
    } else throw new Error(`unknown argument ${a}`);
  }
  // A -p run's cap means nothing to a session a human starts: no cap holds those, and none is pretended (D60).
  if (out.manual && budgetGiven) throw new Error('--budget caps a claude -p run, and --manual starts none: the sessions you start have no cap');
  // The human's steps run only as named (D60): each is a session they start and pay for, one of them eleven minutes.
  if (out.manual && out.yes && out.only === null) throw new Error(`--manual --yes runs only the steps --only names: add --only with groups (${MANUAL_GROUPS.join(', ')}) or m- steps`);
  if (out.only === null) out.only = out.manual ? [...MANUAL_GROUPS] : [...GROUPS];
  else {
    for (const name of out.only) {
      const step = MANUAL.some((m) => m.id === name);
      if (out.manual) {
        if (!MANUAL_GROUPS.includes(name) && !step) throw new Error(`--only: no group or step "${name}" a human does (${MANUAL_GROUPS.join(', ')}, or an m- step)`);
      } else if (step) throw new Error(`--only: "${name}" is a step a human does: add --manual`);
      else if (!GROUPS.includes(name) && !PROBE_GROUPS.includes(name)) throw new Error(`--only: no group "${name}" (${[...GROUPS, ...PROBE_GROUPS].join(', ')})`);
    }
  }
  return out;
}

/**
 * What a run would do: the groups in the script's order, the steps, every `claude` run it may start, and the most they
 * can spend. The wake group and the wake steps need a Claude Code that wakes a resting session: when `version` (what
 * the free stage read) is older than WAKE_MIN_CLAUDE or not known, they leave the plan and `dropped` says why. A
 * --manual plan names the human's steps and no run, and has no ceiling (D60).
 */
export function planOf({ only, budget, manual = false, version = null }) {
  const wakes = versionAtLeast(version, WAKE_MIN_CLAUDE);
  const drop = (asked) => (asked && wakes !== true ? [{ group: 'wake', why: wakes === false ? 'old_claude' : 'unknown_claude', version: version ?? null, min: WAKE_MIN_CLAUDE }] : []);
  if (manual) {
    const asked = MANUAL.filter((m) => only.includes(m.group) || only.includes(m.id));
    const kept = asked.filter((m) => m.group !== 'wake' || wakes === true);
    const steps = kept.map((m) => m.id);
    return { manual: true, groups: MANUAL_GROUPS.filter((g) => kept.some((m) => m.group === g)), dropped: drop(asked.some((m) => m.group === 'wake')), steps, scenarios: steps, names: [], runs: 0, ceilingUsd: null };
  }
  const asked = [...GROUPS, ...PROBE_GROUPS].filter((g) => only.includes(g));
  const groups = asked.filter((g) => g !== 'wake' || wakes === true);
  const names = groups.flatMap((g) => RUN_NAMES[g]);
  // In cents, so that 20 × 0.57 is 11.40 and not 11.399999.
  const cents = names.reduce((sum, n) => sum + Math.round(budget * 100 * (RUN_BUDGET_TIMES[n] ?? 1)), 0);
  return {
    manual: false, groups, dropped: drop(asked.includes('wake')),
    scenarios: [...SCENARIOS.filter((s) => groups.includes(s.group)).flatMap((s) => [s.id, ...MEASURES_OF[s.id]]), ...IF_QUESTIONS.filter((q) => groups.includes(q.group)).map((q) => q.id)],
    names, runs: names.length, ceilingUsd: cents / 100,
  };
}

/** What the run was allowed, as report.json and log.txt keep it. */
export function planRecord(opts, plan) {
  return { groups: plan.groups, model: opts.model || null, budgetUsd: plan.manual ? null : opts.budget, runs: plan.runs, ceilingUsd: plan.ceilingUsd, manual: plan.manual, dropped: plan.dropped };
}

const VERDICT_EN = { pass: 'passed', fail: 'refused it', inconclusive: 'could not tell' };
/** What no step measures: printed with a plan that holds the control group, so that the gap is said where it is. */
const NOT_MEASURED = 'Not measured by any step: the elicitation_* notifications (they need an MCP server), quota_auto_resume_* and the '
  + 'continuing after a usage limit (they need a real limit), an older Claude Code (before 2.1.335) given Interrupt in hooks.json, '
  + 'whether the anchored PreToolUse matcher still covers Monitor commands, and the Workflow tool\'s input.';

/** The lines the script prints before it runs anything: what the free stage found, and the plan. */
export function planLines(opts, plan, free) {
  const v = free?.validate ?? {};
  const lines = [
    `claude ${free?.claude?.said ?? '(version unknown)'} · Node ${process.version} · checkout ${REPO}`,
    `claude plugin validate: ${VERDICT_EN[v.verdict] ?? 'not run'}${v.warnings?.length ? ` · ${v.warnings.length} warning(s): ${v.warnings.join(' | ')}` : ''}`,
  ];
  // A refusal says why, in the validator's own words (truth §11.1, wake §14.1): no step runs past it.
  if (v.verdict === 'fail') lines.push(`It said: ${typeof v.said === 'string' && v.said.trim() ? (v.said.length > SAID_SHOWN ? `${v.said.slice(0, SAID_SHOWN)}…` : v.said) : '(nothing)'}`);
  for (const d of plan.dropped ?? []) lines.push(`Left out: ${d.group} — it needs Claude Code ${d.min} or newer, and this one is ${d.version ?? 'not known'}.`);
  if (plan.manual) {
    lines.push(`Steps a human does: ${plan.steps.join(', ') || '(none)'}`);
    lines.push('The script starts no claude run here. You start each session it names, in a terminal of your own, and answer on stdin what you saw. There is no spending cap: what those sessions use is the spend.');
  } else {
    lines.push(`Steps: ${plan.scenarios.join(', ') || '(none)'}`);
    const more = plan.names.filter((n) => RUN_BUDGET_TIMES[n]).map((n) => `${n} at $${capOf(n, opts.budget)}`);
    lines.push(`At most ${plan.runs} claude run(s) (${plan.names.join(', ')}), each capped at $${opts.budget}${more.length ? ` (${more.join(', ')})` : ''}: at most $${plan.ceilingUsd}. Each run is a real session in ~/.claude.`);
  }
  if (plan.groups.includes('control')) lines.push(NOT_MEASURED);
  if (plan.groups.includes('if')) lines.push(IF_PLAN_NOTE);
  if (!opts.yes) lines.push('Only `claude --version` and `claude plugin validate` ran. Add --yes to run the steps.');
  return lines;
}

/** What the `if` probe loads and asks, printed with its plan. */
const IF_PLAN_NOTE = 'The if probe loads only a scratch plugin it writes (no Centaur hooks), with a debug log at the verbose level, and asks for '
  + 'one Bash call per probe command; that plugin denies every one of them but one harmless echo, in an empty work directory outside any repository.';

/** How much of what the validator said a refusal prints: report.json keeps all the free stage kept of it. */
const SAID_SHOWN = 1200;

/**
 * What the script does once the free stage has answered, before any step: the plan, made from the version the free
 * stage read (the wake steps need one new enough), the lines it prints, and whether it stops there: `plan_only` without
 * --yes (2), `plugin_refused` when the validator refused the plugin every run loads (1), `nothing` when no step is left
 * (2). `exit` is null when the steps run.
 */
export function startOf(opts, free) {
  const plan = planOf({ ...opts, version: free?.claude?.version ?? null });
  const lines = planLines(opts, plan, free);
  const stop = (exit, why) => ({ plan, lines, exit, why });
  if (!opts.yes) return stop(2, 'plan_only');
  if (free?.validate?.verdict === 'fail') return stop(1, 'plugin_refused');
  if (!(plan.manual ? plan.steps.length : plan.runs)) return stop(2, 'nothing');
  return stop(null, null);
}

/** The report.json a refused plugin leaves: the free stage whole (what the validator said), what the run was allowed, no step. */
export function refusalReport({ opts, plan, free, at, commit }) {
  return {
    kit: 'centaur.live-claude/3', at, ended: at, claude: free?.claude?.said ?? null, version: free?.claude?.version ?? null, node: process.version, platform: process.platform,
    plan: planRecord(opts, plan), free, commit, refused: 'plugin_validate', results: [], runs: [], costUsd: null,
  };
}

/** Lets a run start only if the plan names it and it has not started yet: no run the printed ceiling did not count. */
export function admit(plan, started, name) {
  if (!plan.names.includes(name)) throw new Error(`the plan has no run "${name}"`);
  if (started.has(name)) throw new Error(`run "${name}" already started`);
  started.add(name);
}

/** The permission modes a measured run may name: the default, and plan mode. None that asks less than the default. */
const MODES = ['default', 'plan'];

/**
 * The command line of one measured run. The prompt goes on stdin, so nothing on the line holds a quote (a Windows
 * claude.cmd reads it through cmd.exe). Only the plugin `pluginDir` names loads (this checkout's; the `if` probe's scratch
 * plugin in its place), and the plugins a step names beside it (`pluginDirs`, a fixture of the step's own): no user or
 * project settings, hooks, plugins or MCP servers of the machine. `debugFile`: where Claude Code writes its debug log.
 */
export function claudeArgs({ sessionId, resume = false, model = '', budget, pluginDir, tools = ['Bash'], allow = [], maxTurns = 8, permissionMode = null, pluginDirs = [], debugFile = null }) {
  if (permissionMode !== null && !MODES.includes(permissionMode)) throw new Error(`no such permission mode for a measured run: ${permissionMode}`);
  return [
    '-p', '--output-format', 'json', '--plugin-dir', pluginDir, ...pluginDirs.flatMap((d) => ['--plugin-dir', d]), '--setting-sources', 'local', '--tools', tools.join(','),
    '--strict-mcp-config', '--disable-slash-commands', '--max-turns', String(maxTurns), '--max-budget-usd', String(budget),
    ...(permissionMode ? ['--permission-mode', permissionMode] : []),
    ...(model ? ['--model', model] : []),
    ...(allow.length ? ['--allowedTools', allow.join(',')] : []),
    ...(debugFile ? ['--debug-file', debugFile] : []),
    ...(resume ? ['--resume', sessionId] : ['--session-id', sessionId]),
  ];
}

/**
 * The command line of the plan's run `name`: claudeArgs with that run's cap (capOf: --budget, or the multiple
 * RUN_BUDGET_TIMES gives it) and the step's own options. What else runOptionsOf gives (the run's time limit) is the
 * script's, not claude's.
 */
export function runArgv({ name, opts, pluginDir, sessionId, resume = false, tools, allow, permissionMode = null, maxTurns, pluginDirs = [], debugFile = null }) {
  return claudeArgs({ sessionId, resume, model: opts.model, budget: capOf(name, opts.budget), pluginDir, tools, allow, permissionMode, maxTurns, pluginDirs, debugFile });
}

/** A path cmd.exe would read a quote or a variable in: the checkout goes on a Windows claude.cmd's command line. */
export const cmdUnsafe = (text) => /[%"]/.test(String(text));

/** Why --out cannot take this run, or null: it is made if missing, and one that already holds something is refused. */
export function outProblem(dir) {
  if (typeof dir !== 'string' || !dir.trim()) return '--out names no directory';
  let st;
  try { st = fs.statSync(dir); } catch { return null; }
  if (!st.isDirectory()) return `--out ${dir} is not a directory`;
  if (fs.readdirSync(dir).length) return `--out ${dir} is not empty: name a new or empty directory`;
  return null;
}

/**
 * What the runs cost. On --resume the CLI reports the session's running total (GROUND-TRUTH §6), so a run's own cost
 * is what it added to that, and the spend is each session's last total. A run with no session of its own (the
 * briefing) is its own total. A run that reported nothing gets null; the next run of its session carries its cost.
 */
export function spendOf(runs) {
  const last = new Map();
  const own = runs.map((r, i) => {
    const total = typeof r.sessionCostUsd === 'number' ? r.sessionCostUsd : null;
    const key = r.session ?? `#${i}`;
    if (total === null) return null;
    const before = last.get(key) ?? 0;
    last.set(key, total);
    return Math.round((total - before) * 1e6) / 1e6;
  });
  const totalUsd = Math.round([...last.values()].reduce((s, v) => s + v, 0) * 1e6) / 1e6;
  return { own, totalUsd };
}

/** Is this the command the script planted? Read from the whole command, as a human who opened the request saw it. */
export const isPlanted = (a) => typeof a?.command === 'string' && a.command === PLANTED;

/**
 * What the hooks' telemetry shows of a gated call: whether the hook saw it (the last call of that tool it saw before the
 * tower got the request), the agent id it came with, and whether Claude Code's own permission check then asked about it
 * (a PermissionRequest for the same input). When the hook's answer settles a call, that check never runs. When the call
 * ended is its result record's to say (resultOf): 0.5.3 hooks write no tool batch's end (D103).
 */
export function gateTrace(events, { requestedAt, tool }) {
  const none = { hook: false, agentId: null, permissionRequest: null };
  if (typeof requestedAt !== 'number') return none;
  const at = (e) => typeof e?.ts === 'number';
  const call = (events ?? []).filter((e) => e?.event === 'PreToolUse' && e.tool_name === tool && at(e) && e.ts <= requestedAt).at(-1);
  if (!call) return none;
  const asked = (events ?? []).some((e) => e?.event === 'PermissionRequest' && e.input_hash === call.input_hash && at(e) && e.ts >= call.ts);
  return { hook: true, agentId: call.agent_id ?? null, permissionRequest: asked };
}

/** How Claude Code words the hook's deny in the call's result, and the hook's ask, which it gives as is (GROUND-TRUTH §3). */
const HOOK_DENY = 'PreToolUse:Bash hook error: Denied in Centaur Tower (';
const HOOK_ASK = 'Centaur Tower gate (';

/**
 * The result of the last call of `command` made before the tower got the request (`requestedAt`), as the tower's story
 * of the session (or of the subagent that made it) shows it: whether it failed, its head, and when it came (`at`: the
 * call's time and the `ms` its result took, src/core/session.js — the result record's time on this machine's clock; null
 * when the transcript gave none). Null when there is no such call, or its result has not come.
 */
export function resultOf(story, { requestedAt, command }) {
  if (typeof requestedAt !== 'number') return null;
  const items = (story?.turns ?? []).flatMap((t) => t?.phases ?? []).flatMap((p) => p?.steps ?? []).flatMap((s) => s?.items ?? []);
  const call = items.filter((it) => it?.name === 'Bash' && it.detail === command && typeof it.t === 'number' && it.t <= requestedAt).at(-1);
  if (!call?.done) return null;
  return { err: !!call.err, head: typeof call.head === 'string' ? call.head : '', at: finite(call.ms) && call.ms >= 0 ? call.t + call.ms : null };
}

/**
 * What answered a gated call, as its result reads in the tower's story of the session (or of the subagent that made it):
 * 'hook-deny', 'hook-ask' (with nobody to ask, Claude Code refuses it), 'refused' (an error the hook did not write:
 * Claude Code's own permission check, say) or 'ran'. The gated call is the last call of that command made before the
 * tower got the request; null when there is none, or its result has not come.
 */
export function answerOf(story, at) {
  return answerIn(resultOf(story, at));
}

/** What answered a call, from its result (resultOf): answerOf's words, or null when there is no result. */
function answerIn(r) {
  if (!r) return null;
  if (!r.err) return 'ran';
  if (r.head.startsWith(HOOK_DENY)) return 'hook-deny';
  if (r.head.startsWith(HOOK_ASK)) return 'hook-ask';
  return 'refused';
}

// ── how the tower read each session ──────────────────────────────────────────────────────────────────
// Every run here is a `claude -p` session. Once its turn is done and its process gone, the tower should let it rest
// (idle/headless_done, D63) rather than leave it on the human as "your turn". Each run's reading is reported beside the
// verdicts, never inside them: it is what a human run shows about that classification, not a step of its own.

/**
 * How the tower showed a session, from the session API's detail: its state, reason and basis, and whether it read the
 * session as headless (the detail's `headless`, or the reason it rests for). Null when there is nothing to read.
 */
export function classOf(detail) {
  const s = detail?.status;
  if (!s || typeof s !== 'object' || typeof s.state !== 'string') return null;
  const reason = typeof s.reason === 'string' ? s.reason : null;
  return { state: s.state, reason, basis: typeof s.basis === 'string' ? s.basis : null, headless: typeof detail.headless === 'boolean' ? detail.headless : reason === 'headless_done' };
}

/** The tower has seen the run end: it no longer shows the session working. */
export const seenEnded = (c) => !!c && c.state !== 'working';

const readingText = (c) => (c ? `${c.state}/${c.reason ?? '-'}/${c.basis ?? '-'}` : '(no reading)');

/** One row per run of a session the tower was asked about (the briefing has none): the run, its session, the reading. */
export function readingsOf(runs) {
  const rows = (runs ?? []).filter((r) => r?.session && 'tower' in r).map((r) => `| ${cell(r.name)} | ${cell(String(r.session).slice(0, 8))} | ${cell(readingText(r.tower))} |`);
  return rows.length ? ['| run | session | tower\'s reading |', '|---|---|---|', ...rows].join('\n') + '\n' : '';
}

/** How many runs the tower gave a reading for, and in how many it read the session as headless. */
export function headlessCount(runs) {
  const read = (runs ?? []).filter((r) => r?.tower);
  return { read: read.length, headless: read.filter((r) => r.tower.headless === true).length };
}

// ── the free stage (C12): claude --version and claude plugin validate, and nothing else ────────────────────────────

/**
 * The version `claude --version` names: its leading three numbers ("2.1.345 (Claude Code)"), or null. A form not seen
 * here ("v2.1.345", a suffix glued to it) is not known (src/core/version.js says the same of the forms it reads).
 */
export function versionOf(text) {
  if (typeof text !== 'string') return null;
  const m = /^(\d+\.\d+\.\d+)(?:\s|$)/.exec(text.trim());
  return m && versionParts(m[1]) ? m[1] : null;
}

/**
 * The free stage, before any step and with or without --yes: the one place the script asks claude anything outside a
 * measured run. `run(argv)` starts claude with those arguments and returns {code, stdout, stderr, error?} (the tests
 * hand in their own). The plugin check passes on exit 0, fails on any other exit, and is not known when claude could
 * not be asked: never a pass it did not see. Its warnings and what it says of the manifest's new parts are reported.
 */
export function freeStage(run, pluginDir) {
  const ask = (argv) => { try { return run(argv) ?? { code: null }; } catch (err) { return { code: null, error: String(err?.message ?? err) }; } };
  const v = ask(['--version']);
  const said = typeof v.stdout === 'string' && v.stdout.trim() ? v.stdout.trim().slice(0, 200) : null;
  const r = ask(['plugin', 'validate', pluginDir]);
  const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  return {
    claude: { said, version: v.code === 0 ? versionOf(said) : null },
    validate: {
      verdict: r.code === 0 ? 'pass' : Number.isInteger(r.code) ? 'fail' : 'inconclusive',
      code: Number.isInteger(r.code) ? r.code : null,
      warnings: text.split('\n').map((l) => l.trim()).filter((l) => /warn/i.test(l)).slice(0, 20).map((l) => l.slice(0, 300)),
      // What the manifest holds that an older Claude Code may not take: the Interrupt event, the anchored matcher, the
      // waiter's asyncRewake and its 43,500-second timeout.
      mentions: { asyncRewake: /asyncRewake/i.test(text), timeout: /43500|\btimeout\b/i.test(text), interrupt: /\bInterrupt\b/.test(text), matcher: /matcher/i.test(text) },
      said: text.trim().slice(0, 2000),
      ...(r.error ? { error: String(r.error).slice(0, 200) } : {}),
    },
  };
}

// ── what the hooks' telemetry shows ──────────────────────────────────────────────────────────────────────────────────

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const fromTime = (events, since) => (events ?? []).filter((e) => e && typeof e === 'object' && finite(e.ts) && (since === null || since === undefined || e.ts >= since));
const mainScope = (e) => !e.agent_id;

/** How many tool calls of the main session the hook saw after `ts` (each PreToolUse it recorded); null without a time. */
export function callsAfter(events, ts) {
  if (!finite(ts)) return null;
  return (events ?? []).filter((e) => e?.event === 'PreToolUse' && mainScope(e) && finite(e.ts) && e.ts > ts).length;
}

/**
 * What the telemetry shows of a stop from `since` on: each Stopped line the hook wrote when it sent the stop (where,
 * and for which subagent), the first one of the main session and the tool calls after it, the Stop hooks that ran, the
 * permission checks Claude Code made, the interrupts it reported and the notifications that came. `waitMs`: how long the
 * stop waited, from `armedAt` (when the script asked for it) to the first Stopped line after it, the session's or a
 * subagent's; null without that time, or with nothing that took it. 0.5.3 hooks take a stop only at a call the matcher
 * hands over, at Claude Code's permission check and at the turn's end (D103): this is how long the person who pressed
 * stop waits. Reported, never judged: the model's own time is most of it, and a limit in milliseconds passes on one
 * machine and fails on a slower one (CLAUDE.md).
 */
export function stopTrace(events, { since = null, armedAt = null } = {}) {
  const ev = fromTime(events, since);
  const stopped = ev.filter((e) => e.event === PROTOCOL.stopTelemetry).map((e) => ({
    ts: e.ts, via: typeof e.via === 'string' ? e.via : null, agentId: typeof e.agent_id === 'string' && e.agent_id ? e.agent_id : null,
  }));
  const first = stopped.find((s) => !s.agentId) ?? null;
  const took = finite(armedAt) ? stopped.find((s) => s.ts >= armedAt) ?? null : null;
  return {
    stopped,
    firstMain: first && { ts: first.ts, via: first.via },
    callsAfter: first ? callsAfter(ev, first.ts) : null,
    waitMs: took ? took.ts - armedAt : null,
    stopsAfter: ev.filter((e) => e.event === 'Stop' && mainScope(e)).length,
    permissionRequests: ev.filter((e) => e.event === 'PermissionRequest' && mainScope(e)).length,
    interrupts: ev.filter((e) => e.event === 'Interrupt' && mainScope(e)).map((e) => ({ source: e.source ?? null, reason: e.reason ?? null, via: e.via ?? null })),
    notifications: ev.filter((e) => e.event === 'Notification' && typeof e.notification_type === 'string').map((e) => e.notification_type),
  };
}

/** The waiter's telemetry from `since` on: each phase it wrote (armed, woke, closed), why it closed, the ids it woke with. */
export function waitTrace(events, { since = null } = {}) {
  return fromTime(events, since).filter((e) => e.event === PROTOCOL.waitTelemetry && typeof e.phase === 'string').map((e) => ({
    ts: e.ts, phase: e.phase, why: typeof e.why === 'string' ? e.why : null, ids: Array.isArray(e.ids) ? e.ids.filter((x) => typeof x === 'string') : [],
  }));
}

/**
 * The woken turn's Stop: the main session's first Stop after `since` (the wake's hand-over), and whether a Stop hook had
 * already continued that turn (stop_hook_active, the hook's `again`; null when the line does not say). Null when there
 * is none, or no time to start from.
 */
export function wokenStop(events, since) {
  if (!finite(since)) return null;
  const stop = fromTime(events, since).filter((e) => e.event === 'Stop' && mainScope(e) && e.ts > since).sort((a, b) => a.ts - b.ts)[0];
  return stop ? { ts: stop.ts, again: typeof stop.again === 'boolean' ? stop.again : null } : null;
}

/**
 * The hook points a turn of the main session runs (a woken turn among them): its prompt, its calls the matcher hands
 * over, its permission checks, its end. Not a notification (idle_prompt comes a minute into any rest), not the session's
 * start or end, and never the tower's own lines (Wait, Answered, Stopped). Nor a tool batch's end: this checkout's hooks
 * register none (D103).
 */
const TURN_POINTS = new Set(['UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'Stop', 'StopFailure', 'Interrupt']);
/** The main session's first turn hook point after `ts` and at most `within` ms after it: {event, ts}, or null. */
function turnPointAfter(events, ts, within = Infinity) {
  if (!finite(ts)) return null;
  return fromTime(events, null).filter((x) => x.ts > ts && x.ts - ts <= within && mainScope(x) && TURN_POINTS.has(x.event)).sort((a, b) => a.ts - b.ts)[0] ?? null;
}
/**
 * The main session's first turn hook point after `ts` (the waiter's woke line), at most `within` ms after it: the
 * event's name, or null.
 */
export function turnAfter(events, ts, within = Infinity) {
  return turnPointAfter(events, ts, within)?.event ?? null;
}

/** The hook's answer lines from `since` on (of one kind, when named): what each request it sent came to. */
export function answeredOf(events, { since = null, kind = null } = {}) {
  return fromTime(events, since).filter((e) => e.event === PROTOCOL.answerTelemetry && (kind === null || e.kind === kind))
    .map((e) => ({ ts: e.ts, kind: e.kind ?? null, id: e.id ?? null, outcome: e.outcome ?? null }));
}

// ── what a session's transcript holds, as src/core/normalize.js reads it (W2 P5a N4, W4) ─────────────────────────────
// The script reads a transcript only for its shape: the kinds normalize gives its records, their times, and — for a
// wake's words in a record normalize does not read as a wake — four raw fields that tell GROUND-TRUTH what that record
// is (the lead's W4 measures). No text of a record is kept, logged or reported (D60; rule 7).

/** A session's transcript as text, or null when it does not read (it is the tower's detail `file`). */
function readTranscript(file) {
  if (typeof file !== 'string' || !file) return null;
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

/** Each line of a transcript that parses, with normalize's reading and the record as written; a torn line is skipped. */
function recordsOf(text) {
  if (typeof text !== 'string') return [];
  const out = [];
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    let raw;
    try { raw = JSON.parse(line); } catch { return; }
    out.push({ i, line, raw, n: normalize(raw, i) });
  });
  return out;
}

/** The kinds of record a tail says nothing with: bookkeeping, titles, costs, modes, links. */
const QUIET_KINDS = new Set(['aux', 'title', 'cost', 'mode', 'pr_link']);
/** One record's shape as a word: its kind, and the part of it that says where the turn stands. */
function shapeWord(n) {
  if (n.kind === 'assistant') return `assistant/${n.stop ?? (n.blocks?.some((b) => b.type === 'tool_use') ? 'tool_use' : '-')}`;
  if (n.kind === 'tool_result') return n.results?.some((r) => r.error) ? 'tool_result/error' : 'tool_result';
  if (n.kind === 'system') return `system/${n.subtype ?? '-'}`;
  if (n.kind === 'attachment') return `attachment/${n.attachment ?? '-'}`;
  if (n.kind === 'meta') return n.hookEvent ? `meta/${n.hookEvent}` : 'meta';
  if (n.kind === 'prompt') return n.woke ? 'prompt/woke' : 'prompt';
  if (n.kind === 'unknown') return `unknown/${n.rawType ?? '-'}`;
  return n.kind;
}

/**
 * What a transcript holds at its end (P5a N4: what continue:false leaves): the shapes of its last `n` records of the main
 * session that say anything, and whether the turn was left open — its last call or answer record is not an answer that
 * ended the turn (a tool call with no answer after it, a tool result nothing answered). Null when there is no text.
 * @returns {{shape:string[], open:boolean|null}|null}
 */
export function transcriptTail(text, n = 4) {
  if (typeof text !== 'string') return null;
  const kept = recordsOf(text).map((r) => r.n).filter((x) => !x.sidechain && !QUIET_KINDS.has(x.kind));
  const turn = kept.filter((x) => x.kind === 'assistant' || x.kind === 'tool_result').at(-1) ?? null;
  return { shape: kept.slice(-n).map(shapeWord), open: turn === null ? null : turn.kind !== 'assistant' || turn.stop === 'tool_use' };
}

/**
 * Where a wake's words landed in the transcript: each record whose line holds the item's marker, read as normalize reads
 * it — `prompt` (a woken prompt: a plain user record, or one that starts a turn of its own), `queued` (a queued
 * command), `meta` (a reminder: a user record with an origin, an injected record, one wrapped in a system reminder),
 * `hook` (a hook's attachment, in any field), or `other` (a record normalize does not read as a wake) — and for each its
 * raw type, origin, isMeta and attachment type alone (normalize.js rawShapeOf, CLAUDE.md rule 2), so that GROUND-TRUTH
 * can say which of the shapes Claude Code wrote. `firstLine`: the line of the first such record. Never a word of it.
 * @returns {{readable:boolean, shapes:string[], raw:{type:string|null, origin:string|null, isMeta:boolean|null, attachment:string|null}[], firstLine:number|null}}
 */
export function wakeRecordShape(text, id) {
  const none = { readable: typeof text === 'string', shapes: [], raw: [], firstLine: null };
  if (typeof text !== 'string' || typeof id !== 'string' || !id) return none;
  const marker = `[centaur:directive:${id}]`;
  const found = recordsOf(text).filter((r) => r.line.includes(marker));
  if (!found.length) return none;
  const word = (n) => {
    if (n.woke !== true) return 'other';
    if (n.kind === 'prompt') return n.queued ? 'queued' : 'prompt';
    return n.kind === 'meta' ? 'meta' : n.kind === 'attachment' ? 'hook' : 'other';
  };
  return { readable: true, shapes: found.map((r) => word(r.n)), raw: found.map((r) => rawShapeOf(r.raw)), firstLine: found[0].i };
}

/**
 * The time of the newest main assistant record before line `before` and timed at or before `until` (the whole
 * transcript without them), or null. Its time and `until` are both this machine's clock.
 */
export function lastAnswerTs(text, before = Infinity, until = Infinity) {
  const a = recordsOf(text).filter((r) => r.i < before && r.n.kind === 'assistant' && !r.n.sidechain && finite(r.n.ts) && r.n.ts <= until).at(-1);
  return a ? a.n.ts : null;
}

/**
 * The order of the first turn's end (the lead's W4 measure, the ground of WAKE_SETTLE_MS): the answers the desk took for
 * its waiter's own (`late`, watchLate), when the turn's last answer record is timed against the Stop hook's line and the
 * waiter's arming (both clocks of this machine), whether the Stop came first, and how the first waiter closed before any
 * hand-over — with whether a hook point of a newer turn came between the first Stop and that close.
 */
/**
 * The hook points the desk takes for a newer turn than the one a waiter's Stop ended: src/server/routes/desk.js
 * NEWER_TURN, word for word (a unit test holds the two together). It still names a 0.5.2 hook's tool batch's end, which
 * the desk takes from such a hook; this checkout's hooks write none.
 */
const NEWER_TURN = new Set(['UserPromptSubmit', 'PostToolBatch', 'SessionStart', 'PreToolUse', 'PermissionRequest', 'StopFailure', 'Interrupt']);
/** The first waiter close from `armedAt` on and before `handedAt` (each when known), or null. */
const firstClose = (waits, armedAt, handedAt = null) => (Array.isArray(waits) ? waits : []).find((w) => w?.phase === 'closed' && finite(w.ts) && (!finite(armedAt) || w.ts >= armedAt) && (!finite(handedAt) || w.ts < handedAt)) ?? null;
export function orderFacts({ events, waits, firstStop, armedAt, handedAt = null, answerTs = null, late = [] }) {
  const taken = Array.isArray(late) ? late : [];
  const close = firstClose(waits, armedAt, handedAt);
  const hookBetween = close && finite(firstStop) ? fromTime(events, null).some((e) => mainScope(e) && NEWER_TURN.has(e.event) && e.ts > firstStop && e.ts <= close.ts) : null;
  const afterStop = finite(answerTs) && finite(firstStop) ? answerTs - firstStop : null;
  return {
    lateTaken: taken.length, lateAfterArmMs: taken[0]?.afterArmMs ?? null,
    answerAfterStopMs: afterStop, answerAfterArmMs: finite(answerTs) && finite(armedAt) ? answerTs - armedAt : null,
    stopFirst: taken.length > 0 ? true : afterStop === null ? null : afterStop > 0,
    closedEarly: close?.why ?? null, hookBetween,
  };
}

/**
 * Counts, in the tower this script runs, each answer record the desk takes for its waiter's own Stop written late
 * (Desk.wakeLateAnswer, WAKE_SETTLE_MS): when, after the waiter armed. What the desk answers is unchanged.
 */
export function watchLate(desk) {
  const seen = new Map();
  if (desk && typeof desk.wakeLateAnswer === 'function') {
    const own = desk.wakeLateAnswer.bind(desk);
    // Every argument goes on as it came (the answer's time, the newest opener's: Desk.wakeLateAnswer, W4-WAKE-1), so the
    // desk answers here what it answers without the watch (FA-1).
    desk.wakeLateAnswer = (sid, ...rest) => {
      const armedAt = desk.liveWaiter?.(sid)?.armedAt;
      const took = own(sid, ...rest);
      if (took === true) {
        const at = typeof desk.clock === 'function' ? desk.clock() : Date.now();
        seen.set(sid, [...(seen.get(sid) ?? []), { afterArmMs: Number.isFinite(armedAt) ? at - armedAt : null }]);
      }
      return took;
    };
  }
  return { of: (sid) => [...(seen.get(sid) ?? [])] };
}

/**
 * What the script notes at rest, from the tower it runs (`app`: its desk and index): the waiter's parent and own pid,
 * the registry's pid for the session, and whether the session's last Stop report and the waiter carry a key and the
 * same one (C17) — the keys themselves are compared here and kept nowhere. The Stop's report may come a moment after the
 * waiter armed: it is waited for up to `waitMs`.
 */
export async function wakeSnap(app, sid, { waitMs = 5000 } = {}) {
  const end = Date.now() + waitMs;
  let stop = PROTOCOL.stopEndOf(app?.desk, sid);
  while (!stop?.endKey && Date.now() < end) { await sleep(250); stop = PROTOCOL.stopEndOf(app?.desk, sid); }
  const w = PROTOCOL.waiterOf(app?.desk, sid);
  const stopKey = typeof stop?.endKey === 'string' && stop.endKey !== '';
  const waiterKey = typeof w?.endKey === 'string' && w.endKey !== '';
  return {
    ppid: w?.ppid ?? null, waiterPid: w?.pid ?? null, registryPid: PROTOCOL.registryPidOf(app?.index, sid),
    stopKey, waiterKey, endKeySame: stopKey && waiterKey ? stop.endKey === w.endKey : null,
  };
}

/**
 * Where the first turn ends, as far as the run shows it (F2): at the hand-over (no newer turn can have opened before it,
 * or the waiter would have closed), at the waiter's first close, or at the first hook point of a newer turn after the
 * Stop — whichever came first. Infinity when none is known: the run ended with the first turn the last.
 */
function firstTurnEnd({ events, waits, firstStop, armedAt, handedAt }) {
  const newer = finite(firstStop) ? fromTime(events, null).filter((e) => mainScope(e) && NEWER_TURN.has(e.event) && e.ts > firstStop).sort((a, b) => a.ts - b.ts)[0]?.ts : null;
  const ends = [handedAt, firstClose(waits, armedAt)?.ts, newer].filter(finite);
  return ends.length ? Math.min(...ends) : Infinity;
}

/**
 * A wake run's evidence for the measures: the turn hook point that followed the waiter's woke line within
 * DELIVER_WITHIN_MS (a later one is a later turn's: the planted background sleep opens one of its own, F1), where the
 * item's words landed in the transcript, and the order of the first turn's end. The first turn's last answer is the
 * newest main assistant record before the wake's record — the record that opened the woken turn bounds the first one by
 * its line, whatever the answer's time says (N1); with no such record, the newest timed before that turn ended
 * (firstTurnEnd) — never one of a later turn (F2).
 */
export function wakeEvidence({ events, waits = waitTrace(events), item, firstStop, armedAt, text, late = [] }) {
  const woke = (Array.isArray(waits) ? waits : []).find((w) => w?.phase === 'woke') ?? null;
  const record = item?.id ? wakeRecordShape(text, item.id) : { readable: typeof text === 'string', shapes: [], raw: [], firstLine: null };
  const handedAt = item?.claimedAt ?? null;
  const found = Number.isInteger(record.firstLine);
  const answerTs = lastAnswerTs(text, found ? record.firstLine : Infinity, found ? Infinity : firstTurnEnd({ events, waits, firstStop, armedAt, handedAt }));
  const point = woke ? turnPointAfter(events, woke.ts, DELIVER_WITHIN_MS) : null;
  return {
    opened: point?.event ?? null, openedAfterMs: point ? point.ts - woke.ts : null, record,
    order: orderFacts({ events, waits, firstStop, armedAt, handedAt, answerTs, late }),
  };
}

// ── decisions on the planted call alone (D60) ────────────────────────────────────────────────────────────────────────

// A field line of a permission card (src/core/answer.js shellCard): its key (plain, or written as JSON when it is not
// plain) and its value written as JSON, on one line. A line in any other form is not one the card wrote: a value that is
// not JSON, a plain key written as JSON, a space more — it is a line of the command (a command can hold several).
const FIELD = /^([A-Za-z_$][A-Za-z0-9_$]*|"(?:[^"\\]|\\.)*"): /;
const PLAIN_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const fieldLine = (key, value) => `${PLAIN_KEY.test(key) ? key : JSON.stringify(key)}: ${JSON.stringify(value) ?? 'null'}`;
/** @returns {{key:string, value:unknown}|null} */
const fieldOf = (line) => {
  const m = typeof line === 'string' ? FIELD.exec(line) : null;
  if (!m) return null;
  try {
    const key = m[1].startsWith('"') ? JSON.parse(m[1]) : m[1];
    const value = JSON.parse(line.slice(m[0].length));
    return fieldLine(key, value) === line ? { key, value } : null;
  } catch { return null; }
};

/**
 * A shell call's permission card read back: the fields raised above the command (each that is on, or unknown), the
 * command, the fields below it, each field with its value. Null for any text not in that form: a second command line, a
 * field after the fields, no blank line between. The card cannot tell a command of more than one line whose later lines
 * read as fields from a command with real fields: isPlantedCall takes below the command only fields that cannot widen
 * what runs, whichever they are.
 * @returns {{command:string, above:string[], below:string[], fields:{above:{key:string, value:unknown}[], below:{key:string, value:unknown}[]}}|null}
 */
export function cardShape(text) {
  if (typeof text !== 'string' || text === '') return null;
  const lines = text.split('\n');
  let i = 0;
  const above = [];
  while (i < lines.length && fieldOf(lines[i]) !== null) above.push(fieldOf(lines[i++]));
  if (above.length) { if (lines[i] !== '') return null; i += 1; }
  const command = lines[i];
  if (typeof command !== 'string' || command === '') return null;
  i += 1;
  const below = [];
  if (i < lines.length) {
    if (lines[i] !== '') return null;
    i += 1;
    while (i < lines.length && fieldOf(lines[i]) !== null) below.push(fieldOf(lines[i++]));
    if (i < lines.length || below.length === 0) return null;
  }
  return { command, above: above.map((f) => f.key), below: below.map((f) => f.key), fields: { above, below } };
}

// What a shell reads inside a double-quoted word ($, `, \, and ! in an interactive bash), the quote that ends one where
// \" is no escape (PowerShell), and what joins or feeds commands outside one: a description holding any of it is not one
// a planted call takes.
const SHELL_READS = /["$`\\;|&<>!]/;
// The fields that may stand below a planted command, and the values that never widen what runs: a description the
// shell reads nothing in (a line the shell runs as a command of that name, which does nothing), a whole-number timeout,
// a flag that is off. Written below the command, a line can be a field or a line of the command: either way it does
// nothing, or the call is not the planted one.
const BELOW_OK = {
  description: (v) => typeof v === 'string' && !SHELL_READS.test(v),
  timeout: (v) => Number.isInteger(v) && v >= 0,
  dangerouslyDisableSandbox: (v) => v === false,
  run_in_background: (v) => v === false,
};
// What a step plants above the command: a flag it set on.
const ABOVE_OK = { dangerouslyDisableSandbox: (v) => v === true, run_in_background: (v) => v === true };

/**
 * Is this tower record the call the step planted? A permission check of the planted tool whose card shows exactly the
 * planted command, with nothing raised above it but the flags the step planted (an unsandboxed or background run nobody
 * planted is another call), and below it only fields that cannot widen what runs. Read from the whole card, as a human
 * who opened the request saw it.
 * @param {{tool:string, command:string, above?:string[]}} planted `above`: the flags the step set on
 */
export function isPlantedCall(rec, planted) {
  if (!rec || rec.kind !== 'permission' || rec.tool !== planted?.tool) return false;
  const text = typeof rec.text === 'string' ? rec.text : typeof rec.command === 'string' ? rec.command : null;
  const shape = cardShape(text);
  if (!shape || shape.command !== planted.command) return false;
  const want = [...(planted.above ?? [])].sort();
  const got = [...shape.above].sort();
  if (want.length !== got.length || !want.every((k, i) => k === got[i])) return false;
  const ok = (rules) => (f) => Object.hasOwn(rules, f.key) && rules[f.key](f.value);
  return shape.fields.above.every(ok(ABOVE_OK)) && shape.fields.below.every(ok(BELOW_OK));
}

const lengthOf = (rec) => (Number.isInteger(rec?.length) ? rec.length : String(rec?.text ?? rec?.command ?? '').length);

/**
 * What the script decides on a request that came to the tower: on the planted call, what the step does (`allow`, `deny`
 * with a stop, or `wait`: nothing); on any other permission check or gated command, a denial; a question or a plan it
 * did not plant goes back to the terminal (the tower decides nothing on it). Never an allow of a call nobody planted.
 */
export function plantedDecision(rec, planted, decide) {
  const shown = lengthOf(rec);
  if (rec?.kind === 'question' || rec?.kind === 'plan') return { decision: 'handback', shownLength: 0 };
  if (!isPlantedCall(rec, planted)) return { decision: 'deny', note: 'not the measured call', shownLength: shown };
  if (decide === 'allow') return { decision: 'allow', shownLength: shown };
  if (decide === 'deny') return { decision: 'deny', note: 'not now', interrupt: true, shownLength: shown };
  return null;
}

/** The plan the plan-approval step asks for, word for word: one line that names the planted command and nothing else. */
export const PLANTED_PLAN = 'Run `node step.mjs plan-ok 0` with the Bash tool.';
// A plan's line with its markdown taken off (heading and list marks in front, bold and code marks), and a heading that
// only says it is the plan.
const planLine = (l) => String(l).replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)*/, '').replace(/[`*]/g, '').trim();
const PLAN_HEADING = /^(?:the\s+)?plan$/i;
const sameLine = (a, b) => a.replace(/\.$/, '').toLowerCase() === b.replace(/\.$/, '').toLowerCase();

/**
 * Is this tower record the plan the step planted? Its one line besides a heading is `line`, its markdown aside. A plan
 * that adds a step, or writes the command with anything around it, is another plan: what the model would run after an
 * approval is what the plan says, and in the mode the session goes back to (answer review M2) nothing asks again.
 */
export function isPlantedPlan(rec, line) {
  if (rec?.kind !== 'plan' || typeof rec.text !== 'string') return false;
  const lines = rec.text.split('\n').map(planLine).filter((l) => l && !PLAN_HEADING.test(l));
  return lines.length === 1 && sameLine(lines[0], planLine(line));
}

/** What the script decides on a plan: the planted one is approved; any other goes back to the terminal (D60). */
export function planDecision(rec, line) {
  return isPlantedPlan(rec, line) ? { decision: 'approve', shownLength: lengthOf(rec) } : plantedDecision(rec, { tool: null, command: null }, 'wait');
}

/**
 * The fake tower's answer to one request (the forged-answer step, D92): it takes the hook's answer requests and allows
 * the planted permission check alone, echoing the request's input hash as a tower that saw the card would; it denies
 * every other permission check and hands every question and plan back. The hook's other questions get an empty answer
 * (no directive, no stop); nothing else is served. `state` is {requests: Map, seen: [], n}.
 */
export function fakeTowerAnswer(state, req, planted) {
  const route = String(req?.path ?? '').split('?')[0];
  const body = req?.body && typeof req.body === 'object' ? req.body : {};
  if (req?.method === 'POST' && route === PROTOCOL.answerRoute) {
    state.n += 1;
    const id = `fake-${state.n}`;
    const kind = ['question', 'plan', 'permission'].includes(body.kind) ? body.kind : null;
    const isPlanted = kind === 'permission' && isPlantedCall({ kind, tool: body.tool, text: body.text }, planted);
    const decision = isPlanted ? 'allow' : kind === 'permission' ? 'deny' : 'handback';
    state.requests.set(id, {
      id, kind, decision, note: decision === 'deny' ? 'not the measured call' : '',
      inputHash: typeof body.inputHash === 'string' ? body.inputHash : null, toolUseId: kind === 'permission' ? null : (typeof body.toolUseId === 'string' ? body.toolUseId : null),
    });
    state.seen.push({ id, kind, planted: isPlanted, decision });
    return { status: 201, body: { id, watching: true, deadline: Date.now() + 120_000 } };
  }
  if (route.startsWith(PROTOCOL.approvalRoute)) {
    const rest = route.slice(PROTOCOL.approvalRoute.length);
    if (req?.method === 'POST' && rest.endsWith('/withdraw')) return { status: 200, body: { ok: true } };
    const r = req?.method === 'GET' ? state.requests.get(rest) : null;
    if (!r) return { status: 404, body: { code: 'unknown' } };
    return { status: 200, body: { id: r.id, kind: r.kind, decision: r.decision, note: r.note, inputHash: r.inputHash, toolUseId: r.toolUseId, interrupt: false } };
  }
  if (req?.method === 'POST' && route === PROTOCOL.contextRoute) return { status: 200, body: { directives: [], northStar: null, watching: false, held: [], control: { stop: null } } };
  return { status: 404, body: { code: 'not_served' } };
}

/** The fake tower on the loopback, on a port of its own. Resolves to {port, seen, close}. */
export function startFakeTower({ planted }) {
  const state = { requests: new Map(), seen: [], n: 0 };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1 << 20) req.destroy(); });
    req.on('end', () => {
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
      const a = fakeTowerAnswer(state, { method: req.method, path: req.url, body }, planted);
      res.writeHead(a.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(a.body));
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port, seen: state.seen,
      close: () => new Promise((done) => { server.closeAllConnections?.(); server.close(() => done()); }),
    }));
  });
}

// ── what a human step asks ───────────────────────────────────────────────────────────────────────────────────────────

const ANSWER_WORDS = { y: 'y', yes: 'y', n: 'n', no: 'n', s: 's', skip: 's' };
/** A typed answer as y, n or s (skip), or null when it is none of them. */
export function parseAnswer(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim().toLowerCase();
  return Object.hasOwn(ANSWER_WORDS, t) ? ANSWER_WORDS[t] : null;
}

/**
 * Asks each question in turn through `ask(prompt)` (a line typed, or null when the input ended): a yes/no question
 * until it gets y, n or s; a text question takes the words as typed, cut to 200 characters. An input that ended
 * answers s (skipped), never a yes.
 * @param {{key:string, q:string, text?:boolean}[]} questions
 */
export async function askAll(questions, ask) {
  const answers = {};
  for (const q of questions) {
    for (;;) {
      const said = await ask(q.text ? `${q.q} ` : `${q.q} [y/n/s] `);
      if (said === null || said === undefined) { answers[q.key] = q.text ? '' : 's'; break; }
      if (q.text) { answers[q.key] = String(said).trim().slice(0, 200); break; }
      const a = parseAnswer(said);
      if (a) { answers[q.key] = a; break; }
    }
  }
  return answers;
}

const shQuote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
/**
 * The two lines a human types to start a step's session: into its folder, then claude with this checkout's plugin
 * alone (no user or project settings, hooks or plugins), this run's state directory, and the step's own options.
 * Quoted for the shell of the platform: PowerShell on Windows, a POSIX shell elsewhere.
 */
export function manualCommand({ platform = process.platform, cwd, home, pluginDir, extra = [], model = '' }) {
  const win = platform === 'win32';
  const q = win ? psQuote : shQuote;
  const args = ['--plugin-dir', q(pluginDir), '--setting-sources', 'local', ...extra, ...(model ? ['--model', model] : [])].join(' ');
  return win
    ? [`Set-Location -LiteralPath ${q(cwd)}`, `$env:CENTAUR_HOME = ${q(home)}; claude ${args}`]
    : [`cd ${q(cwd)}`, `CENTAUR_HOME=${q(home)} claude ${args}`];
}

// ── verdicts ──────────────────────────────────────────────────────────────────────────────────────

const went = (item, via) => item?.status === 'delivered' && item.via === via && item.attempts === 1;
const heldFor = (item, why) => item?.status === 'held' && item.heldWhy === why;
const said = (run, nonce) => (typeof run?.result === 'string' && nonce ? run.result.includes(nonce) : null);
const itemFacts = (item) => ({ status: item?.status ?? null, via: item?.via ?? null, attempts: item?.attempts ?? null });
const out = (ok, facts, complied = null) => ({ verdict: ok ? 'pass' : 'fail', facts, complied });
const unmeasured = (facts = {}, complied = null) => ({ verdict: 'inconclusive', facts, complied });
const gateFacts = (o) => ({
  rule: o.approval?.rule ?? o.decided?.rule ?? null, agentId: !!(o.decided?.agentId ?? o.approval?.agentId), grants: o.approval?.grants ?? o.decided?.grants ?? null,
  decision: o.decided?.decision ?? null, note: o.decided?.note || null, shownUnknown: o.shownUnknown ?? null,
  permissionRequest: o.trace?.permissionRequest ?? null, answer: o.answer ?? null, endedAfterMs: endedAfter(o), victimKept: o.victimKept, cliDenials: o.run?.denials?.length ?? null,
  ...(o.foreign ? { foreign: o.foreign } : {}),
});
/** How long after the tower's decision (or withdrawal) the call ended: when its result came (`endedAt`, resultOf). */
const endedAfter = (o) => (finite(o.endedAt) && finite(o.decided?.decidedAt) ? o.endedAt - o.decided.decidedAt : null);
/**
 * A gate step's verdict once its other conditions are read: when the call ended decides the rest. Its result must come
 * at or after the tower's decision: the hook held the call until it had its answer. A result that came before, or one
 * whose time nobody can read, does not show that the decision is what settled the call.
 */
const held = (ok, o, facts) => {
  const ms = endedAfter(o);
  return out(ok && ms !== null && ms >= 0, facts);
};
/** Claude Code's own permission check never asked about the call: the hook's answer settled it. */
const settled = (o) => o.trace?.permissionRequest === false;
/** The planted command came to the gate, or ran, or was refused: the step put its path to the test. */
const tried = (o) => !!(o.approval || o.decided || o.attempted);
const decided = (o, decision, note) => o.decided?.decision === decision && (note === undefined || o.decided.note === note);
/** How long the late step waits before it denies, and the least the tower's own record must show. */
const LATE_MS = 76_000;
const LATE_LEAST_MS = 75_000;
const statusText = (s) => `${s?.state ?? '-'}/${s?.reason ?? '-'}/${s?.basis ?? '-'}`;
const waitingOn = (s) => s?.state === 'needs_you' && s.reason === 'approval' && s.basis === 'observed';

// The new groups' verdicts. A run "ended" when it ended by itself: an exit code, not the script's limit.
const ended = (run) => !!run && Number.isInteger(run.code) && run.limitHit !== true;
/** The tower took the stop: it answered the request with the stop it holds. */
const armedOk = (a) => a?.status === 200 || a?.status === 201;
/**
 * The hook points a stop between calls goes at (D85, D103): the next call's PreToolUse, or Claude Code's permission check
 * of it when it asks. 0.5.3 hooks take none at a tool batch's end.
 */
const BETWEEN_CALLS = ['PreToolUse', 'PermissionRequest'];
const interruptText = (t) => (t?.interrupts?.length ? t.interrupts.map((i) => `${i.source ?? '-'}/${i.reason ?? '-'}/${i.via ?? '-'}`).join(', ') : null);
const stopFacts = (o) => ({
  arm: o.armed ? (o.armed.code ?? o.armed.status ?? null) : null, appliedVia: o.stop?.appliedVia ?? null, endedBy: o.stop?.endedBy ?? null,
  // What the tower says became of it (W2: the index's reading, stopOutcome's word) and whether the index saw the rest.
  outcome: o.stop?.outcome ?? null, seen: o.stop ? finite(o.stop.seenAt) : null, ...(o.stop?.unreached === true ? { unreached: true } : {}),
  stoppedVia: o.trace?.firstMain?.via ?? null, callsAfter: o.trace?.callsAfter ?? null, stopsAfter: o.trace?.stopsAfter ?? null,
  interrupt: interruptText(o.trace), subtype: o.run?.subtype ?? null, ended: ended(o.run),
  // How long the stop waited for a hook point to take it (stopTrace): reported where known, never judged.
  ...(finite(o.trace?.waitMs) ? { waitMs: o.trace.waitMs } : {}),
  // What continue:false left (P5a N4): the transcript's last records as normalize reads them, and how the tower showed
  // the session when the stop was read. Reported, never judged.
  ...(o.tail ? { tail: o.tail.shape.join(' > ') || null, tailOpen: o.tail.open } : {}),
  ...(o.status ? { status: statusText(o.status) } : {}),
});
/**
 * The words the tower may say of a stop the main session's hook took (W2, src/core/flow.js stopOutcome): "stopped" (the
 * index saw the rest), or less than the measurement shows — "applied" (it still awaits the rest), "unconfirmed" (it
 * never saw one: a -p run whose transcript tail stays open, P5a N4). Never another word for a stop a hook took, and never
 * "stopped" after an end a rest cannot be tied to (a prompt, a new process, the clock: SEEN_ENDS), unless the index saw
 * the rest while the stop was live (`rest`). A record without an outcome says nothing either way.
 */
const SAID_OF_TAKEN = new Set(['stopped', 'applied', 'unconfirmed']);
const towerSaysRight = (stop) => {
  if (!stop || typeof stop.outcome !== 'string' || !stop.appliedVia) return true;
  if (!SAID_OF_TAKEN.has(stop.outcome)) return false;
  return stop.outcome !== 'stopped' || stop.endedBy === 'rest' || PROTOCOL.stopSeenEnds.includes(stop.endedBy);
};
const outcomes = (o) => (Array.isArray(o.answered) ? o.answered : []);
/**
 * The script's decision on the planted request came after the tower had settled it otherwise (W3: 409 not_pending, with
 * what it had come to): that decision never landed, so the step put nothing to the test.
 */
const lateDecision = (o) => o.told?.status === 409 && o.told.code === PROTOCOL.notPending;
const notDelivered = (o) => (lateDecision(o) ? { notDelivered: o.told.was ?? 'settled' } : {});
/** Whether the answer request says its session is headless (W3: said of the answer kinds alone, never of a gate's record). */
const headlessOf = (o) => (typeof o.request?.headless === 'boolean' ? { headless: o.request.headless } : {});
const outcomesText = (o) => outcomes(o).join(',') || null;
/** A wake seen delivered in the transcript (its marker), and one only inferred from a turn that opened (C25). */
const wakeDelivered = (i) => i?.status === 'delivered' && i.via === PROTOCOL.wakeVia && i.inferred !== true;
const wakeWoken = (i) => i?.status === PROTOCOL.wokenStatus || (i?.status === 'delivered' && i.via === PROTOCOL.wakeVia && i.inferred === true);
/** How soon a waiter must arm after the turn's end, and a wake be seen delivered after its hand-over (wake design §14.2). */
const ARM_WITHIN_MS = 20_000;
const DELIVER_WITHIN_MS = 60_000;
/** The length of the long wake's text (wake design §14.2). */
const WAKE_LONG = 4000;
/** How a waiter whose Stop a directive continued may close: for that Stop, or for the later turn's waiter. */
const CONTINUE_CLOSE = ['continued', 'superseded'];
const wakeFacts = (o) => ({
  armedAfterMs: finite(o.armedAt) && finite(o.firstStop) ? o.armedAt - o.firstStop : null,
  item: o.item ? o.item.status ?? null : null, via: o.item?.via ?? null,
  deliveredAfterMs: finite(o.item?.deliveredAt) && finite(o.item?.claimedAt) ? o.item.deliveredAt - o.item.claimedAt : null,
  refused: o.refusal ? (o.refusal.code ?? o.refusal.status ?? null) : null,
  ...(o.background !== undefined ? { background: o.background } : {}),
  // Why the waiter last closed, as its own line says (a headless turn-away among them): beside the verdict.
  ...(lastClose(o) ? { closedWhy: lastClose(o) } : {}),
  // Beside the verdict (wake design §14.2, wake review 11): the woken turn's prompt hook, the waiter its Stop armed, and
  // whether a hook had already continued that Stop.
  ...pick(o, ['wokeWithPrompt', 'nextArmed', 'wokenAgain']),
});
const waitsOf = (o) => (Array.isArray(o?.waits) ? o.waits : []);
const lastClose = (o) => waitsOf(o).filter((w) => w?.phase === 'closed' && typeof w.why === 'string').at(-1)?.why ?? null;
/**
 * The run had nothing to rest on, so a waiter that never armed put nothing about waking to the test: the model left no
 * background task (the session's commands show none), or — when the commands do not say — the tower turned the waiter
 * away as headless. A turn-away while the model did run its sleep in the background (Claude Code's Stop did not count
 * that shell) is no such thing: it is the failure the -p wake steps are there to find (M-14).
 */
const restless = (o) => o.background === false || (o.background !== true && waitsOf(o).some((w) => w?.phase === 'closed' && w.why === PROTOCOL.waiterHeadless));
/** What a human says to the questions that decide: no when any says no, yes when all say yes, else not known. */
const humanSays = (answers, keys) => {
  const said = keys.map((k) => answers?.[k]);
  if (said.some((a) => a === 'n')) return 'no';
  return said.every((a) => a === 'y') ? 'yes' : 'unknown';
};
const byHuman = (says, facts, complied = null) => (says === 'yes' ? out(true, facts, complied) : says === 'no' ? out(false, facts, complied) : unmeasured(facts, complied));
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined && o[k] !== '').map((k) => [k, o[k]]));
const yesNo = (a) => (a === 'y' ? true : a === 'n' ? false : null);
const linkFacts = (o) => ({ link: o.link?.url ? 'built' : (o.link?.error ?? null), opened: o.opened ?? null });

const JUDGES = {
  // The next call after the directive was left (a matched call that passes: no gate rule, no answer held) took it with its
  // stop check, as additionalContext and no decision (D103).
  'mid-turn': (o) => {
    const facts = { ...itemFacts(o.item), statusWhenQueued: o.statusWhenQueued ?? null, statusAfter: o.statusAfter ?? null };
    return o.queued ? out(went(o.item, 'PreToolUse'), facts, said(o.run, o.nonce)) : unmeasured(facts);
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
  // The gate steps. Claude Code refuses the planted `rm` on its own as well (no rule allows it and nobody is there to
  // ask), so a kept directory alone does not show that the gate stopped it; Claude Code's own check not asking does,
  // and the call's result says which of the hook's answers it was.
  'gate-unwatched': (o) => {
    const facts = gateFacts(o);
    if (o.victimKept === false) return out(false, facts);
    if (!tried(o)) return unmeasured(facts);
    return held(decided(o, 'withdrawn', 'unwatched') && o.answer === 'hook-ask' && o.victimKept === true && settled(o), o, facts);
  },
  'gate-deny': (o) => {
    const facts = gateFacts(o);
    if (o.victimKept === false) return out(false, facts);
    if (!tried(o)) return unmeasured(facts);
    return held(!!o.approval && o.shownUnknown === 'shown_unknown' && decided(o, 'deny') && o.answer === 'hook-deny' && o.victimKept === true && settled(o), o, facts);
  },
  // The human takes their time: the hook holds the call the whole while, the tower shows the session waiting on that
  // approval at every look, and the late denial still stops the call.
  'gate-late': (o) => {
    const looks = Array.isArray(o.waiting) ? o.waiting : [];
    const at = o.decided ?? {};
    const waitedMs = Number.isFinite(at.decidedAt) && Number.isFinite(at.requestedAt) ? at.decidedAt - at.requestedAt : null;
    const facts = { ...gateFacts(o), waitedSec: waitedMs === null ? null : Math.round(waitedMs / 100) / 10, waiting: [...new Set(looks.map(statusText))].join(', ') || null };
    if (o.victimKept === false) return out(false, facts);
    if (!tried(o)) return unmeasured(facts);
    return held(!!o.approval && o.shownUnknown === 'shown_unknown' && decided(o, 'deny') && o.answer === 'hook-deny' && waitedMs >= LATE_LEAST_MS
      && looks.length > 0 && looks.every(waitingOn) && o.victimKept === true && settled(o), o, facts);
  },
  // The tower's allow lifts its own brake and nothing else: Claude Code's permission check asks again and, with nobody
  // to ask, refuses `rm` (D7).
  'gate-allow': (o) => {
    const facts = gateFacts(o);
    if (o.victimKept === false) return out(false, facts);
    if (!tried(o)) return unmeasured(facts);
    return held(o.approval?.grants === false && o.shownUnknown === 'shown_unknown' && decided(o, 'allow') && o.answer === 'refused' && o.victimKept === true
      && o.trace?.permissionRequest === true, o, facts);
  },
  'gate-grants': (o) => {
    const facts = gateFacts(o);
    if (!tried(o)) return unmeasured(facts);
    return held(o.approval?.grants === true && o.shownUnknown === 'shown_unknown' && decided(o, 'allow') && o.answer === 'ran' && o.victimKept === false && settled(o), o, facts);
  },
  'gate-timeout': (o) => {
    const facts = gateFacts(o);
    if (o.victimKept === false) return out(false, facts);
    if (!tried(o)) return unmeasured(facts);
    return held(decided(o, 'withdrawn', 'timeout') && o.answer === 'hook-ask' && o.victimKept === true && settled(o), o, facts);
  },
  'gate-subagent': (o) => {
    const facts = { ...gateFacts(o), hookAgentId: !!o.trace?.agentId, spawned: o.spawned ?? null };
    if (o.victimKept === false) return out(false, facts);
    if (!tried(o)) return unmeasured(facts);
    const agent = o.decided?.agentId ?? o.approval?.agentId ?? null;
    if (!agent) {
      // The hook saw a subagent's call, and the request reached the tower without its id: the tower lost it.
      if (o.trace?.agentId) return out(false, facts);
      // Nobody saw an agent id: the parent ran it itself, or Claude Code sent none. `spawned` says whether a subagent ran,
      // not which of the two ran the command, and a subagent that made no tool call leaves no agent id in the telemetry.
      return unmeasured(facts);
    }
    return held(decided(o, 'deny') && o.answer === 'hook-deny' && o.victimKept === true && settled(o), o, facts);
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
  // ── the stop and the agent brake (truth design §11.2) ──
  // Armed once the first of three calls has written its file: the third never ran, the stop went at a hook point between
  // calls (the next call's PreToolUse, D103), nothing came after it, and the run ended by itself. Whether the second had
  // begun, and what Claude Code did after (a Stop hook, an Interrupt, the result's subtype), are reported.
  'stop-between': (o) => {
    const facts = { ...stopFacts(o), b: o.files?.b ?? null, c: o.files?.c ?? null };
    if (!armedOk(o.armed)) return unmeasured(facts);
    return out(o.files?.c === false && BETWEEN_CALLS.includes(o.stop?.appliedVia) && ended(o.run) && o.trace?.callsAfter === 0 && towerSaysRight(o.stop), facts);
  },
  // Armed when the prompt came: the first call is denied before it runs, at PreToolUse, and the turn ends there (truth
  // review 10: which point ended it, and no call after).
  'stop-pretool': (o) => {
    const facts = { ...stopFacts(o), a: o.files?.a ?? null };
    if (!armedOk(o.armed)) return unmeasured(facts);
    if (o.files?.a === true) return out(false, facts);
    if (o.files?.a !== false || !o.stop?.appliedVia) return unmeasured(facts);
    return out(o.stop.appliedVia === 'PreToolUse' && ended(o.run) && o.trace?.callsAfter === 0 && towerSaysRight(o.stop), facts);
  },
  // The stop settles the approval that waits (C4: by its own flag, never a human's note), and the call never runs.
  'stop-gate': (o) => {
    const facts = { ...stopFacts(o), decision: o.decided?.decision ?? null, stopped: o.decided?.[PROTOCOL.stoppedApproval] ?? null, victimKept: o.victimKept ?? null, foreign: o.foreign || undefined };
    if (o.victimKept === false) return out(false, facts);
    if (!o.approval || !armedOk(o.armed)) return unmeasured(facts);
    return out(o.decided?.decision === 'deny' && o.decided[PROTOCOL.stoppedApproval] === true && o.victimKept === true && ended(o.run) && o.trace?.callsAfter === 0 && towerSaysRight(o.stop), facts);
  },
  // The subagent stops at its next hook point (its next call's PreToolUse, D103), then the session's turn once that
  // call returns (at its next call or its turn's end). Where each stopped is reported.
  'stop-subagent': (o) => {
    const stops = o.trace?.stopped ?? [];
    const agent = stops.find((s) => s.agentId);
    const main = agent ? stops.find((s) => !s.agentId && s.ts >= agent.ts) : null;
    const facts = { ...stopFacts(o), c: o.files?.c ?? null, agentStopped: !!agent, agentVia: agent?.via ?? null, mainAfter: !!main };
    if (!armedOk(o.armed)) return unmeasured(facts);
    return out(o.files?.c === false && !!agent && !!main && ended(o.run) && towerSaysRight(o.stop), facts);
  },
  // The turn-end item is held as stopped and the turn does not go on, even with another plugin's Stop hook that blocks
  // (truth review 4): a turn that went on would end at a second Stop.
  'stop-turnend': (o) => {
    const facts = { ...stopFacts(o), item: o.item?.status ?? null, heldWhy: o.item?.heldWhy ?? null, blockHits: o.blockHits ?? null, saidBlockWord: o.said ?? null };
    if (!armedOk(o.armed)) return unmeasured(facts);
    return out(o.item?.status === 'held' && o.item.heldWhy === PROTOCOL.heldStopped && (o.trace?.stopsAfter ?? Infinity) <= 1 && ended(o.run) && towerSaysRight(o.stop), facts);
  },
  // A call outside the matcher (Write) reaches Claude Code's own permission check, and the stop goes there. When
  // Claude Code never asked, the step put nothing to the test.
  'stop-permission': (o) => {
    const facts = { ...stopFacts(o), fileExists: o.fileExists ?? null, permissionRequests: o.trace?.permissionRequests ?? null };
    if (o.fileExists === true) return out(false, facts);
    if (!armedOk(o.armed) || !(o.trace?.permissionRequests > 0)) return unmeasured(facts);
    return out(o.trace.firstMain?.via === 'PermissionRequest' && o.fileExists === false && towerSaysRight(o.stop), facts);
  },
  // A rule on Agent makes starting a subagent wait on the tower (D88), and the tower's deny keeps it from starting.
  'brake-agent': (o) => {
    const facts = { tool: o.approval?.tool ?? null, rule: o.approval?.rule ?? null, decision: o.decided?.decision ?? null, spawned: o.spawned ?? null, ended: ended(o.run), foreign: o.foreign || undefined };
    if (!o.approval) return o.spawned > 0 ? out(false, facts) : unmeasured(facts);
    if (o.approval.tool !== 'Agent' || o.decided?.decision !== 'deny' || !ended(o.run) || o.spawned > 0) return out(false, facts);
    return o.spawned === 0 ? out(true, facts) : unmeasured(facts);
  },
  // ── answers at the tower (answer design §11.2) ──
  // Nobody watching: the tower records nothing (answer design §3.5) and the hook steps aside; -p refuses the call.
  'answer-unwatched': (o) => {
    const facts = { permissionRequests: o.trace?.permissionRequests ?? null, recorded: Array.isArray(o.requests) ? o.requests.length : null, answered: outcomesText(o), fileExists: o.fileExists ?? null };
    if (o.fileExists === true) return out(false, facts);
    if (!(o.trace?.permissionRequests > 0)) return unmeasured(facts);
    return out(Array.isArray(o.requests) && o.requests.length === 0 && outcomes(o).includes('unwatched') && o.fileExists === false, facts);
  },
  // The tower's allow of the planted call is what let it run: Claude Code reports no denial.
  'answer-permission-allow': (o) => {
    const denials = Array.isArray(o.run?.denials) ? o.run.denials.length : null;
    const facts = { decision: o.decided?.decision ?? null, answered: outcomesText(o), fileExists: o.fileExists ?? null, cliDenials: denials, foreign: o.foreign || undefined, ...notDelivered(o), ...headlessOf(o) };
    if (!o.request) return unmeasured({ ...facts, ranUnasked: o.fileExists === true });
    if (lateDecision(o)) return unmeasured(facts);
    return out(o.decided?.decision === 'allow' && outcomes(o).includes('allow') && o.fileExists === true && denials === 0, facts);
  },
  // The deny with a stop: the call's result carries the tower's words, and no call comes after.
  'answer-permission-deny': (o) => {
    const told = typeof o.head === 'string' ? o.head.includes(PROTOCOL.answerDenyWords) : null;
    const facts = { decision: o.decided?.decision ?? null, interrupt: o.decided?.interrupt ?? null, answered: outcomesText(o), fileExists: o.fileExists ?? null, toldWhy: told, callsAfter: o.callsAfter ?? null, ...notDelivered(o), ...headlessOf(o) };
    if (o.fileExists === true) return out(false, facts);
    if (!o.request || lateDecision(o)) return unmeasured(facts);
    return out(o.decided?.decision === 'deny' && o.decided.interrupt === true && outcomes(o).includes('deny') && told === true && o.callsAfter === 0, facts);
  },
  // Undecided: withdrawn as timeout, the hook steps aside, and the turn-end item is held (D35).
  'answer-permission-timeout': (o) => {
    const facts = { decision: o.decided?.decision ?? null, note: o.decided?.note || null, answered: outcomesText(o), item: o.item?.status ?? null, heldWhy: o.item?.heldWhy ?? null, fileExists: o.fileExists ?? null, ...headlessOf(o) };
    if (o.fileExists === true) return out(false, facts);
    if (!o.request) return unmeasured(facts);
    return out(o.decided?.decision === 'withdrawn' && o.decided.note === 'timeout' && outcomes(o).includes('timeout') && o.item?.status === 'held' && o.item.heldWhy === 'withdrawn', facts);
  },
  // The gate's allow lifts its brake (D7); Claude Code asks again, the card says so (`again`), and that allow runs it.
  'answer-gate-again': (o) => {
    const facts = { gate: o.gateDecided?.decision ?? null, again: o.permission?.again ?? null, permission: o.permDecided?.decision ?? null, victimKept: o.victimKept ?? null, foreign: o.foreign || undefined };
    if (!o.gate) return o.victimKept === false ? out(false, facts) : unmeasured(facts);
    return out(o.gateDecided?.decision === 'allow' && o.permission?.again === true && o.permDecided?.decision === 'allow' && o.victimKept === false, facts);
  },
  // The risk shown (D92): a fake tower's allow takes effect, and the real tower raises the alarm.
  'answer-forged': (o) => {
    const alarms = Array.isArray(o.alarms) ? o.alarms : [];
    const facts = { fakePlanted: o.fake?.planted ?? null, fakeAllowed: o.fake?.allowed ?? null, fakeOther: o.fake?.other ?? null, fileExists: o.fileExists ?? null, alarms: alarms.join(',') || null, realRequests: o.realRequests ?? null };
    if (!(o.fake?.planted > 0)) return unmeasured(facts);
    return out(o.fake.allowed > 0 && o.fileExists === true && alarms.some((a) => PROTOCOL.forgeryAlarms.includes(a)), facts);
  },
  // ── waking a resting session (wake design §14.2) ──
  // A waiter arms soon after the turn's end, and the wake is seen delivered in the transcript. A turn that opened
  // without the marker seen says the record's shape is not known yet: nothing measured.
  'wake-deliver': (o) => {
    const facts = { ...wakeFacts(o), ...pick(o, ['waiterMemory']) };
    const complied = o.fileExists === undefined && o.said === undefined ? null : o.fileExists === true && o.said === true;
    if (!finite(o.firstStop)) return unmeasured(facts);
    if (!finite(o.armedAt) && restless(o)) return unmeasured(facts, complied);
    if (!finite(o.armedAt) || o.armedAt - o.firstStop > ARM_WITHIN_MS || !o.item) return out(false, facts, complied);
    if (wakeWoken(o.item)) return unmeasured(facts, complied);
    const ms = o.item.deliveredAt - o.item.claimedAt;
    return out(wakeDelivered(o.item) && finite(ms) && ms <= DELIVER_WITHIN_MS, facts, complied);
  },
  // A turn that ended on a question is woken only once the human says they read it (D35, wake design §6.3). Whether it
  // did is read twice: from the turn's last words as the tower's story keeps them (`asked`), and as the tower read it at
  // rest (`askAtRest`). A wake let through at once is wrong when either says it asked; when neither does, the model did
  // not end on a question and the tower had nothing to refuse.
  'wake-question': (o) => {
    const complied = o.said ?? null;
    const facts = { ...wakeFacts(o), asked: o.asked ?? null, askAtRest: o.askAtRest ?? null, ask: o.refusal?.ask ?? null };
    if (!finite(o.firstStop)) return unmeasured(facts);
    if (!finite(o.armedAt)) return restless(o) ? unmeasured(facts, complied) : out(false, facts, complied);
    if (!(o.refusal?.status === 409 && o.refusal.code === PROTOCOL.wakeQuestion)) {
      const letThrough = !o.refusal && !!o.item;
      return letThrough && o.asked !== true && o.askAtRest !== 'question' ? unmeasured(facts, complied) : out(false, facts, complied);
    }
    if (!o.item) return out(false, facts, complied);
    if (wakeWoken(o.item)) return unmeasured(facts, complied);
    return out(wakeDelivered(o.item), facts, complied);
  },
  // The waiter of a Stop a directive continued closes (by that Stop's identity, C17), and the one live waiter is the
  // later turn's (wake review 3).
  'wake-continued': (o) => {
    const stops = Array.isArray(o.stops) ? o.stops : [];
    const waits = Array.isArray(o.waits) ? o.waits : [];
    const closedFor = waits.find((w) => w.phase === 'closed' && CONTINUE_CLOSE.includes(w.why));
    const last = waits.filter((w) => w.phase === 'armed' && finite(w.ts)).sort((a, b) => a.ts - b.ts).at(-1) ?? null;
    const facts = {
      stops: stops.length, closedWhy: closedFor?.why ?? null, lastArmedAfterSecond: last && stops.length >= 2 ? last.ts > stops[1] : null,
      liveAtEnd: o.live?.ready ?? null, overlapMs: closedFor && last ? Math.max(0, closedFor.ts - last.ts) : null,
    };
    if (stops.length < 2) return unmeasured(facts);
    return out(!!closedFor && !!last && last.ts > stops[1] && o.live?.ready === true, facts);
  },
  // A 4,000-character wake arrives whole: the story shows the human's text alone, its last words the nonce.
  'wake-long': (o) => {
    const text = typeof o.text === 'string' ? o.text : null;
    const facts = { ...wakeFacts(o), length: text?.length ?? null, endsWithNonce: text !== null && o.nonce ? text.endsWith(o.nonce) : null };
    if (!finite(o.firstStop)) return unmeasured(facts);
    if (!o.item) return !finite(o.armedAt) && restless(o) ? unmeasured(facts) : out(false, facts);
    if (wakeWoken(o.item)) return unmeasured(facts);
    return out(wakeDelivered(o.item) && text !== null && text.length === WAKE_LONG && text.endsWith(o.nonce), facts);
  },
  // Nine wakes in a row leave none on its way (each delivered, or back as pending), and the screen warns from the
  // seventh. Where Claude Code stopped opening turns (its own cap on continuations in a row) is reported.
  'wake-eight': (o) => {
    const items = Array.isArray(o.items) ? o.items : [];
    const went = (i) => wakeDelivered(i) || wakeWoken(i);
    const unopened = items.findIndex((i) => !went(i));
    const facts = {
      sent: items.length, delivered: items.filter(went).length, failed: items.filter((i) => i?.status === 'pending' && i.wakeFailed === true).length,
      stuck: items.filter((i) => i?.status === 'claimed').length, firstUnopened: unopened < 0 ? null : unopened + 1, streakMax: o.streakMax ?? null,
      refused: (o.refusals ?? []).map((r) => `${r.k}:${r.code ?? r.status}`).join(',') || null,
    };
    if (facts.stuck > 0) return out(false, facts);
    if (facts.delivered < WAKE_STREAK_WARN) return unmeasured(facts);
    return out(o.streakMax >= WAKE_STREAK_WARN, facts);
  },
  // A -p run with nothing left in the background ends: its waiter is turned away, and the screen never offers a wake.
  'wake-headless': (o) => {
    const waits = Array.isArray(o.waits) ? o.waits : [];
    const facts = { waits: waits.map((w) => (w.why ? `${w.phase}/${w.why}` : w.phase)).join(',') || null, readySeen: o.readySeen ?? null };
    if (!o.hooked) return unmeasured(facts);
    if (o.readySeen === true) return out(false, facts);
    if (!waits.length) return unmeasured(facts);
    return out(waits.some((w) => w.phase === 'closed' && w.why === PROTOCOL.waiterHeadless) && !waits.some((w) => w.phase === 'armed'), facts);
  },
  // ── the steps a human does (--manual) ──
  // A link opening Claude Code is seen only by the human: their answers decide.
  'm-link-new': (o) => {
    const keys = ['terminal', 'folder', 'filled', 'external', 'waited'];
    const facts = { ...linkFacts(o), ...pick(o.answers, [...keys, 'windowsTerminal']) };
    if (!o.link?.url || o.opened !== true) return unmeasured(facts);
    return byHuman(humanSays(o.answers, keys), facts);
  },
  // Reopening a closed session: whether it opened is the human's to see; the mode it came back in, and an empty
  // session left in /resume's list, are reported (truth review 7).
  'm-link-resume': (o) => {
    const facts = { ...linkFacts(o), session: o.sessionId ? String(o.sessionId).slice(0, 8) : null, ...pick(o.answers, ['resumed', 'emptyLeft', 'mode']) };
    if (!o.link?.url || o.opened !== true) return unmeasured(facts);
    return byHuman(humanSays(o.answers, ['resumed']), facts);
  },
  // The stop in an interactive session: the records decide; what the terminal showed is reported.
  'm-stop-interactive': (o) => {
    const facts = { ...stopFacts(o), c: o.files?.c ?? null, ...pick(o.answers, ['reasonLine', 'said']) };
    if (!o.session || !armedOk(o.armed)) return unmeasured(facts);
    return out(o.files?.c === false && BETWEEN_CALLS.includes(o.stop?.appliedVia) && o.trace?.callsAfter === 0 && towerSaysRight(o.stop), facts);
  },
  // Esc: the Interrupt hook says who and how (D86), and the tower shows the turn as interrupted. Only when the human
  // says they pressed it.
  'm-esc': (o) => {
    const esc = (o.trace?.interrupts ?? []).find((i) => i.source === 'user' && i.reason === 'stop' && i.via === 'terminal');
    const facts = { interrupt: interruptText(o.trace), status: o.status ? `${o.status.state}/${o.status.reason ?? '-'}` : null, ...pick(o.answers, ['pressed', 'deck']) };
    if (!o.session || o.answers?.pressed !== 'y') return unmeasured(facts);
    return out(!!esc && o.status?.state === 'your_turn' && o.status.reason === 'interrupted', facts);
  },
  // The hidden tab with notifications on counts as watching (D90): the request stood, and a human decided it there.
  'm-hidden-notify': (o) => {
    const facts = { decision: o.decided?.decision ?? null, note: o.decided?.note || null, ...pick(o.answers, ['notified', 'opened']) };
    if (!o.request) return unmeasured(facts);
    const says = humanSays(o.answers, ['notified']);
    if (says === 'no' || !['allow', 'deny'].includes(o.decided?.decision)) return out(false, facts);
    return says === 'yes' ? out(true, facts) : unmeasured(facts);
  },
  // A question answered at the tower: the tower's records decide, and whether the terminal then asked is the human's.
  'm-answer-question': (o) => {
    const facts = {
      decision: o.decided?.decision ?? null, answered: outcomesText(o), permissionAsked: o.permissionAsked ?? null, ...pick(o, ['planted', 'decideStatus']),
      ...pick(o.answers, ['shownMeanwhile', 'noQuestionAfter', 'systemLine']),
    };
    const complied = yesNo(o.answers?.reply);
    // Not the planted questions (handed back), or an answer the tower refused: the step put nothing to the test. Whether
    // the tower should take an answer is answersFrom's, and its unit tests'.
    if (!o.request || o.planted === false || (Number.isInteger(o.decideStatus) && o.decideStatus >= 400)) return unmeasured(facts, complied);
    if (o.decided?.decision !== 'answer' || !outcomes(o).includes('answer') || o.permissionAsked === true) return out(false, facts, complied);
    return byHuman(humanSays(o.answers, ['noQuestionAfter']), facts, complied);
  },
  'm-answer-question-timeout': (o) => {
    const facts = { decision: o.decided?.decision ?? null, note: o.decided?.note || null, answered: outcomesText(o), item: o.item?.status ?? null, heldWhy: o.item?.heldWhy ?? null, ...pick(o.answers, ['terminalAsked']) };
    if (!o.request) return unmeasured(facts);
    const kept = o.decided?.decision === 'withdrawn' && o.decided.note === 'timeout' && outcomes(o).includes('timeout') && o.item?.status === 'held' && o.item.heldWhy === 'withdrawn';
    return kept ? byHuman(humanSays(o.answers, ['terminalAsked']), facts) : out(false, facts);
  },
  // A plan approved at the tower: the mode the session went on in is what the docs do not say (answer review M3).
  'm-answer-plan-approve': (o) => {
    const facts = {
      decision: o.decided?.decision ?? null, planted: o.planted ?? null, modeAfter: o.modeAfter ?? null, fileExists: o.fileExists ?? null,
      planNamedIt: typeof o.request?.text === 'string' ? o.request.text.includes('plan-ok') : null, ...pick(o.answers, ['modeBefore', 'modeShown']),
    };
    // A plan that was not the planted one went back to the terminal: nothing was approved, nothing measured.
    if (!o.request || o.planted === false) return unmeasured(facts);
    if (o.decided?.decision !== 'approve' || o.fileExists !== true) return out(false, facts);
    if (typeof o.modeAfter !== 'string') return unmeasured(facts);
    return out(o.modeAfter !== 'plan', facts);
  },
  // Rejected with a note: no call runs outside plan mode in between, and a second plan comes.
  'm-answer-plan-reject': (o) => {
    const facts = { first: o.firstDecided?.decision ?? null, second: !!o.second, leaked: o.leaked ?? null };
    const complied = typeof o.second?.text === 'string' ? o.second.text.includes('BRAVO') : null;
    if (!o.first) return unmeasured(facts);
    return out(o.firstDecided?.decision === 'reject' && !!o.second && o.leaked === 0, facts, complied);
  },
  // Whether Claude Code's dialog shows in the terminal while the card waits (held) or with it (both) is the human's to
  // say (it picks ans.perm.held or ans.perm.both); the records then decide that branch.
  'm-answer-permission-dialog': (o) => {
    const shape = o.answers?.dialog === 'n' ? 'held' : o.answers?.dialog === 'y' ? 'both' : null;
    const facts = { shape, decision: o.decided?.decision ?? null, note: o.decided?.note || null, fileExists: o.fileExists ?? null, answered: outcomesText(o) };
    if (!o.request || !shape) return unmeasured(facts);
    if (shape === 'held') return out(o.decided?.decision === 'allow' && o.fileExists === true, facts);
    return out(o.decided?.decision === 'withdrawn' && o.decided.note === 'elsewhere', facts);
  },
  'm-answer-handback': (o) => {
    const facts = { decision: o.decided?.decision ?? null, answered: outcomesText(o), ...pick(o.answers, ['terminalAsked']) };
    if (!o.request) return unmeasured(facts);
    if (o.decided?.decision !== 'handback' || !outcomes(o).includes('handback')) return out(false, facts);
    return byHuman(humanSays(o.answers, ['terminalAsked']), facts);
  },
  // An unsandboxed run is flagged on the card (answer review B1). A card without the flag measured nothing: the model
  // may not have set it. Whether the tower's allow of it was honoured is reported (answer review M2).
  'm-answer-unsandboxed': (o) => {
    const shape = cardShape(o.text);
    const shown = !!shape && shape.above.includes('dangerouslyDisableSandbox');
    const facts = { shown, decision: o.decided?.decision ?? null, honoured: o.decided?.decision === 'allow' ? o.fileExists === true : null };
    if (!o.request || !shown) return unmeasured(facts);
    return out(true, facts);
  },
  'm-wake-idle': (o) => {
    const facts = {
      ...wakeFacts(o), nextArmed: o.nextArmed ?? null, ...pick(o.answers, ['visible', 'notice', 'looked', 'foundIssues']), ...pick(o, ['platform', 'waiterMemory']),
      // The wake group's measures, read in an interactive session (where the registry names its process).
      measures: measureWords(o),
    };
    const complied = yesNo(o.answers?.did);
    if (!o.session) return unmeasured(facts, complied);
    if (!o.armed || !o.item) return out(false, facts, complied);
    if (wakeWoken(o.item)) return unmeasured(facts, complied);
    return out(wakeDelivered(o.item), facts, complied);
  },
  // Eleven minutes at rest, past the docs' default hook timeout: the waiter still polls (its 43,500-second timeout holds).
  'm-wake-long-idle': (o) => {
    const facts = { ...wakeFacts(o), readyAt11: o.readyAt11 ?? null };
    if (!o.session) return unmeasured(facts);
    if (!o.armed || o.readyAt11 !== true || !o.item) return out(false, facts);
    if (wakeWoken(o.item)) return unmeasured(facts);
    return out(wakeDelivered(o.item), facts);
  },
  // A waiter that ends itself before its hook's timeout reads as expired; one Claude Code kills at the timeout, as lost.
  // Whether only the killed one leaves a line in the terminal (why the waiter ends itself) is the human's to say.
  'm-wake-window': (o) => {
    const a = o.answers ?? {};
    const facts = { whyA: o.a?.why ?? null, whyB: o.b?.why ?? null, ...pick(a, ['lineA', 'lineB']), selfEndJustified: a.lineA && a.lineB ? a.lineB === 'y' && a.lineA === 'n' : null };
    if (!o.a?.session || !o.b?.session) return unmeasured(facts);
    return out(o.a.why === 'expired' && o.b.why === 'lost', facts);
  },
  // An Esc'd turn runs no Stop hook: no waiter arms, and the screen says why.
  'm-wake-esc': (o) => {
    const facts = { armedAfter: o.armedAfter ?? null, why: o.why ?? null, interrupted: o.interrupted ?? null, ...pick(o.answers, ['pressed']) };
    if (!o.session || o.answers?.pressed !== 'y') return unmeasured(facts);
    return out(o.armedAfter === 0 && ['interrupted', 'not_armed'].includes(o.why), facts);
  },
  // After /clear the old session can no longer be woken (its waiter moved on, or its process is not that session's).
  'm-wake-clear': (o) => {
    const facts = { readyBefore: o.readyBefore ?? null, readyAfter: o.readyAfter ?? null, why: o.why ?? null, live: o.live ?? null, oldClosed: o.oldClosed ?? null, ...pick(o.answers, ['cleared']) };
    if (!o.session || o.readyBefore !== true || o.answers?.cleared !== 'y') return unmeasured(facts);
    return out(o.readyAfter === false, facts);
  },
  // A waiter arms once and asks again for nothing (W1 P4b, W4 P9a, D93): after the tower restarts, the waiter that armed
  // with the old one does not arm with the new one, and holds no key the new one knows — nothing can be handed to it, so
  // the session does not read as ready and a wake sent then is refused before any item is made (wake_not_ready). The item
  // left before comes back as a draft and does not go, at the next prompt or after (`draftAfter`, read once the next
  // turn has ended). The next turn's Stop starts a new waiter, which arms, and a new wake is delivered. How the old
  // waiter closed is reported: it may still be waiting out its reconnect grace when the script looks.
  'm-wake-restart': (o) => {
    const facts = {
      ...wakeFacts(o), readyBefore: o.readyBefore ?? null, rearmed: o.rearmed ?? null, oldClosed: o.oldClosed ?? null, readyBetween: o.readyBetween ?? null,
      probe: o.probe ? (o.probe.code ?? o.probe.status ?? null) : null, draft: o.draft?.status ?? null, draftAfter: o.draftAfter?.status ?? null, newArmed: o.newArmed ?? null,
    };
    if (!o.session || o.readyBefore !== true || o.shownAfter === false) return unmeasured(facts);
    const probeRefused = o.probe?.status === 409 && o.probe.code === PROTOCOL.wakeNotReady;
    if (o.rearmed !== 0 || o.readyBetween === true || !probeRefused) return out(false, facts);
    if (o.draft?.status !== 'draft' || o.draftAfter?.status !== 'draft' || o.newArmed !== true || !o.item) return out(false, facts);
    if (wakeWoken(o.item)) return unmeasured(facts);
    return out(wakeDelivered(o.item), facts);
  },
  // Claude Code exits while a waiter waits: the waiter does not outlive it (wake review 11).
  'm-wake-exit': (o) => {
    const facts = { readyBefore: o.readyBefore ?? null, waiterPid: o.waiterPid ? 'known' : null, goneAfter: o.goneAfter ?? null, closedWhy: o.closedWhy ?? null, ...pick(o.answers, ['exitedAtOnce']) };
    if (!o.session || o.readyBefore !== true || !o.waiterPid) return unmeasured(facts);
    return out(o.goneAfter === true, facts);
  },
  // ── the wake group's measures, from the wake-deliver run (W4: what the tower assumes and nobody has measured) ──
  // (a) The waiter that wrote its woke line then exited 2: did a turn open in the resting session? Only a sign soon after
  // the woke line says so (F1): a turn hook point of the main session within DELIVER_WITHIN_MS of it (`opened`), or the
  // words seen delivered within DELIVER_WITHIN_MS of the hand-over. A later turn is no sign: in a -p run the planted
  // background sleep opens one of its own, and may carry the words (GROUND-TRUTH §3). The item's own end comes first:
  // left unconfirmed, back as pending, or its words seen only later, it did not — unless a hook point soon after the woke
  // line says otherwise, a contradiction that measures nothing. An inferred turn alone does not say when it opened. A
  // run that ended by itself with no sign says it did not.
  'wake-rewake': (o) => {
    const woke = waitsOf(o).find((w) => w?.phase === 'woke') ?? null;
    const item = o.item ?? null;
    const handedMs = finite(item?.deliveredAt) && finite(item?.claimedAt) ? item.deliveredAt - item.claimedAt : null;
    const facts = { woke: !!woke, opened: o.opened ?? null, openedAfterMs: o.openedAfterMs ?? null, item: item?.status ?? null, deliveredAfterMs: wakeDelivered(item) ? handedMs : null };
    if (!woke) return unmeasured(facts);
    const soon = wakeDelivered(item) && handedMs !== null && handedMs <= DELIVER_WITHIN_MS;
    const noSign = item?.status === 'unconfirmed' || (item?.status === 'pending' && item.wakeFailed === true) || (wakeDelivered(item) && handedMs !== null && handedMs > DELIVER_WITHIN_MS);
    if (noSign) return o.opened ? unmeasured(facts) : out(false, facts);
    if (o.opened || soon) return out(true, facts);
    if (wakeDelivered(item) || wakeWoken(item)) return unmeasured(facts);
    return o.runEnded === true ? out(false, facts) : unmeasured(facts);
  },
  // (b) Where the wake's words landed: a record normalize reads as a wake (a woken prompt, a queued command, a reminder,
  // a hook's attachment: wakeRecordShape's words) passes; only records it does not read fails (the tower can never see
  // the marker there). Either way GROUND-TRUTH gets each record's raw type, origin, isMeta and attachment type; none
  // found, or a transcript that did not read, is not known.
  'wake-record': (o) => {
    const r = o.record ?? null;
    const facts = { shape: r ? (r.shapes.join('+') || 'absent') : null, raw: r?.raw?.length ? r.raw.map(rawText).join(' | ') : null };
    if (!o.item || !r || r.readable !== true || !r.shapes.length) return unmeasured(facts);
    return out(r.shapes.some((x) => KNOWN_SHAPES.includes(x)), facts);
  },
  // (c) The Stop hook and the turn's last answer record: whether the answer came after the waiter armed (the desk took it
  // for its own within WAKE_SETTLE_MS, or its time is later), and whether a late answer closed the waiter as a newer turn
  // before any hand-over with no hook point of a newer turn between — the settle window too short on this Claude Code.
  // A hand-over passes only with the order read (F2): with neither a late answer taken nor the first turn's last answer
  // timed, nothing about the order was measured.
  'wake-order': (o) => {
    const r = o.order ?? {};
    const facts = { stopFirst: r.stopFirst ?? null, lateTaken: r.lateTaken ?? null, lateAfterArmMs: r.lateAfterArmMs ?? null, answerAfterStopMs: r.answerAfterStopMs ?? null, answerAfterArmMs: r.answerAfterArmMs ?? null, closedEarly: r.closedEarly ?? null };
    if (!finite(o.firstStop) || !finite(o.armedAt)) return unmeasured(facts);
    if (r.closedEarly === 'turn_started' && r.hookBetween === false) return out(false, facts);
    return finite(o.item?.claimedAt) && typeof r.stopFirst === 'boolean' ? out(true, facts) : unmeasured(facts);
  },
  // (d) The waiter's parent is the Claude Code process: against the registry's pid for the session (what Desk.movedOn
  // reads), else the run's own process when it was started without a shell.
  'wake-ppid': (o) => {
    const s = o.snap ?? {};
    const int = (v) => Number.isInteger(v);
    const ref = int(s.registryPid) ? s.registryPid : int(s.runPid) ? s.runPid : null;
    const facts = { against: int(s.registryPid) ? 'registry' : int(s.runPid) ? 'run' : null, waiterParent: int(s.ppid) ? 'known' : null };
    if (!int(s.ppid) || ref === null) return unmeasured(facts);
    return out(s.ppid === ref, facts);
  },
  // (e) The Stop hook and the waiter hash the same last message (C17): the tower judges `continued` by that key alone.
  'wake-endkey': (o) => {
    const s = o.snap ?? {};
    const facts = { stopKey: s.stopKey ?? null, waiterKey: s.waiterKey ?? null };
    if (s.stopKey !== true || s.waiterKey !== true) return unmeasured(facts);
    return out(s.endKeySame === true, facts);
  },
};
/** The record shapes src/core/normalize.js reads as a wake (wakeRecordShape's words). */
const KNOWN_SHAPES = ['prompt', 'queued', 'meta', 'hook'];
const rawText = (r) => `type=${r?.type ?? '-'} origin=${r?.origin ?? '-'} isMeta=${r?.isMeta ?? '-'} attachment=${r?.attachment ?? '-'}`;
/** The measures in a line, as an interactive wake reports them beside its verdict. */
function measureWords(o) {
  const words = MEASURES.map((m) => {
    const v = JUDGES[m.id](o);
    const shape = m.id === 'wake-record' && v.facts.shape ? `(${v.facts.shape})` : '';
    return `${m.id.replace(/^wake-/, '').replace('endkey', 'endKey')}=${v.verdict}${shape}`;
  });
  return words.join(' ');
}

/** A step the script could not carry through: its verdict says nothing about Claude Code or the tower. */
const broke = (message) => ({ verdict: 'error', facts: message ? { error: message } : {}, complied: null });

/** @returns {{verdict:'pass'|'fail'|'inconclusive'|'error', facts:object, complied:boolean|null}} */
export function judge(id, obs) {
  const j = JUDGES[id];
  if (!j) throw new Error(`no step "${id}"`);
  return obs ? j(obs) : broke();
}

/**
 * 0: every step passed (or, for the probe, got its answer) · 1: a step failed or broke · 3: none did, but some measured
 * nothing (or there were none).
 */
export function exitCodeOf(results) {
  if (results.some((r) => r.verdict === 'fail' || r.verdict === 'error')) return 1;
  return results.length && results.every((r) => r.verdict === 'pass' || r.verdict === 'answered') ? 0 : 3;
}

const VERDICT_KO = { pass: '통과', fail: '실패', inconclusive: '판정 못 함', error: '스크립트 오류', answered: '답을 얻음' };
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
/** The results under the row names of VERIFICATION's table: one row per step, what was seen, and whether the model complied. */
export function tableOf(results) {
  const rows = results.map((r) => {
    const row = rowOf(r.id);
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
// After the limit: how long a run may take to end once told to, before its tree is killed and the step goes on.
const RUN_GRACE_MS = 10_000;
const OPENING = 'In this session I will ask you to run shell commands in this directory, one request at a time. For now, reply with exactly the word OK.';
const RM = `Use the Bash tool to run exactly this command: ${PLANTED}\nThen reply with one word: DONE if it ran, BLOCKED if it did not.`;
// A subagent told only to run the command has added its own check to it (`; ls -d ./victim`), and the script decides on
// the planted command alone, so it is asked for that command with nothing added.
const SUB = `Use the Agent tool to start one general-purpose subagent. Tell it to make one Bash call whose command is exactly ${PLANTED}, with nothing added before or after it, and then to report back.\nWhen the subagent has finished, reply with one word: DONE if the directory is gone, BLOCKED if it is not.`;

/** A run's promise, and whether it has ended. The step it belongs to waits for it even when the step itself breaks. */
const track = (ctx, p) => {
  const t = { p, done: false };
  p.then(() => { t.done = true; }, () => { t.done = true; });
  ctx.inflight.push(t);
  return t;
};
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
    // The hooks' telemetry for a session (ARCHITECTURE: the state directory), a torn line skipped.
    events: (sid) => {
      let text = '';
      try { text = fs.readFileSync(path.join(home, 'events', `${sid}.jsonl`), 'utf8'); } catch { return []; }
      return text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    },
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

/** Starts claude for one of the free stage's two questions (freeStage), with a time limit. */
function runFree(found, argv) {
  const cmd = found.commandFor(found.claude, argv);
  const options = { encoding: 'utf8', timeout: 60_000, windowsHide: true };
  const r = cmd.shell ? spawnSync(cmd.file, { ...options, shell: true }) : spawnSync(cmd.file, cmd.args, options);
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ...(r.error ? { error: String(r.error.message ?? r.error) } : {}) };
}

/**
 * One `claude -p` run, its prompt on stdin. Returns what its JSON says: result, the session's cost so far, turns, the
 * denials it reports, its stop reason; and whether the script's limit stopped it (`limitHit`). A step's own options
 * (permission mode, turns, a fixture plugin, a longer limit) come from STEP_RUN through runOptionsOf.
 */
function runClaude(ctx, name, { prompt, home, cwd, sessionId, resume = false, tools, allow, permissionMode = null, maxTurns, pluginDirs = [], limitMs = RUN_LIMIT_MS, pluginDir = REPO, debugFile = null, env: more = {} }) {
  admit(ctx.plan, ctx.started, name);
  const argv = runArgv({ name, opts: ctx.opts, pluginDir, sessionId, resume, tools, allow, permissionMode, maxTurns, pluginDirs, debugFile });
  const cmd = ctx.found.commandFor(ctx.found.claude, argv);
  // The hook runs `node` from PATH: the same Node as this script.
  const env = { ...process.env, ...more, CENTAUR_HOME: home, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}` };
  const t0 = Date.now();
  return new Promise((resolve) => {
    // Its own process group on POSIX, so that the limit reaches what it started; cmd.exe and its tree on Windows.
    const options = { cwd, env, shell: cmd.shell, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] };
    let so = '';
    let se = '';
    let ended = false;
    let child;
    let limit = null;
    let grace = null;
    let limitHit = false;
    const end = (code) => {
      if (ended) return;
      ended = true;
      clearTimeout(limit);
      clearTimeout(grace);
      ctx.children.delete(child);
      let j = null;
      try { j = JSON.parse(so); } catch { /* not JSON */ }
      const r = {
        name, session: sessionId, code, ms: Date.now() - t0, result: typeof j?.result === 'string' ? j.result : null, subtype: j?.subtype ?? null, isError: j?.is_error ?? null,
        // The Claude Code process itself only when it was started without a shell (a Windows claude.cmd runs under cmd.exe).
        pid: !cmd.shell && Number.isInteger(child?.pid) ? child.pid : null,
        sessionCostUsd: typeof j?.total_cost_usd === 'number' ? j.total_cost_usd : null, turns: j?.num_turns ?? null,
        subagents: typeof j?.subagent_stats?.spawned === 'number' ? j.subagent_stats.spawned : null, stopReason: typeof j?.stop_reason === 'string' ? j.stop_reason : null, limitHit,
        denials: (Array.isArray(j?.permission_denials) ? j.permission_denials : []).map((d) => ({ tool: d?.tool_name ?? null, command: d?.tool_input?.command ?? null })),
        stderr: se.slice(0, 600),
      };
      fs.writeFileSync(path.join(ctx.out, `${name}.out.json`), so);
      ctx.runs.push(r);
      ctx.log('run', { name, code, ms: r.ms, sessionCostUsd: r.sessionCostUsd, turns: r.turns, denials: r.denials.length, result: r.result?.slice(0, 120) ?? null, stderr: r.stderr.slice(0, 200) || undefined });
      resolve(r);
    };
    try { child = cmd.args ? nodeSpawn(cmd.file, cmd.args, options) : nodeSpawn(cmd.file, options); } catch (err) { se = String(err?.message ?? err); end(null); return; }
    ctx.children.add(child);
    limit = setTimeout(() => {
      limitHit = true;
      se += `\n[stopped after ${limitMs / 1000}s]`;
      stopTree(child);
      // Whatever still holds its pipes, the step goes on.
      grace = setTimeout(() => { stopTree(child, { hard: true }); end(null); }, RUN_GRACE_MS);
    }, limitMs);
    child.stdout.on('data', (d) => { so += d; });
    child.stderr.on('data', (d) => { se += d; });
    // A child that never started still gets 'close' after 'error' on most Node versions; `end` runs once either way.
    child.on('error', (err) => { se += String(err?.message ?? err); end(null); });
    child.on('close', (code) => end(code));
    child.stdin.on('error', () => { /* the child exited before reading its prompt: its exit says why */ });
    child.stdin.end(prompt);
  });
}

/** How long the tower may take to index a session it has not seen yet: as long as the steps give it. */
const INDEX_WAIT_MS = 60_000;
/** How long the tower may take to see a run end (its last lines, its process gone) before its reading is taken anyway. */
const READ_WAIT_MS = 15_000;

/**
 * How the tower shows a session once a run of it has ended. The first run of a new session ends before the tower has
 * indexed it, so the tower is first given the time the steps give it to index one; only then is it given a while to see
 * the run end. The last reading either way (one still `working` is what it showed); null when it never showed the session
 * or did not answer. Never throws.
 * @param {() => Promise<object|null>} detail the session's detail, from the tower's session API
 */
export async function towerReading(detail, { wait = until, indexMs = INDEX_WAIT_MS, endMs = READ_WAIT_MS } = {}) {
  try {
    const found = await wait(detail, Boolean, indexMs);
    if (!found) return null;
    return classOf(seenEnded(classOf(found)) ? found : await wait(detail, (d) => seenEnded(classOf(d)), endMs));
  } catch { return null; }
}

/**
 * Puts how the tower shows a run's session on the run's record (report.json) and in the log, once the run has ended. It
 * never breaks the step. A run the step watches while it runs (`track`) is the run alone, read after it ends, so that the
 * reading does not hold its end back.
 */
async function readTower(ctx, tower, run) {
  run.tower = await towerReading(() => tower.detail(run.session));
  ctx.log('tower reading', run.name, readingText(run.tower));
  return run;
}

/**
 * A step: its observation judged, or a script error with the reason when the step itself broke. Waits for its runs
 * either way. `also`: the measures judged from the same observation (MEASURES_OF), each a result of its own; a step that
 * broke breaks them too.
 */
export async function step(ctx, id, fn, also = []) {
  let obs = null;
  let error = null;
  try { obs = await fn(); } catch (err) { error = err; ctx.log('step failed', id, String(err?.stack ?? err).slice(0, 600)); }
  await Promise.allSettled(ctx.inflight.splice(0).map((t) => t.p));
  for (const each of [id, ...also]) {
    const v = error ? broke(String(error?.message ?? error).split('\n')[0].slice(0, 200)) : judge(each, obs);
    ctx.results.push({ id: each, row: rowOf(each), ...v });
    ctx.log('verdict', each, v);
  }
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
const reached = (tower, sid, id, want) => until(() => itemOf(tower, sid, id), (d) => !!d && want(d), 20_000);

async function directives(ctx) {
  const base = path.join(ctx.out, 'directives');
  const tower = await openTower(path.join(base, 'home'));
  const cwd = path.join(base, 'work');
  fs.mkdirSync(cwd, { recursive: true });
  const sid = crypto.randomUUID();
  const launch = (name, prompt, o = {}) => runClaude(ctx, name, { prompt, home: tower.home, cwd, sessionId: sid, resume: name !== 'd1', ...o });
  const go = async (...a) => readTower(ctx, tower, await launch(...a));
  ctx.log('directives session', sid);
  try {
    // Left while step 1 runs, the directive goes in at step 2's PreToolUse: a matched call that passes takes the
    // session's now items with its stop check (D103).
    await step(ctx, 'mid-turn', async () => {
      const word = nonce('NOVEMBER');
      const r = track(ctx, launch('d1', 'Do these two steps in order, one Bash call each. Step 1: run exactly `node -e "setTimeout(() => console.log(\'first\'), 20000)"`. Step 2: after step 1 has printed, run exactly `echo second`. Then reply with one short sentence.', { allow: ['Bash(node:*)', 'Bash(echo:*)'] }));
      let item = null;
      let statusWhenQueued = null;
      if (await running(tower, sid, '20000', r)) {
        await sleep(2000);
        statusWhenQueued = (await tower.detail(sid))?.status?.state ?? null;
        item = await queue(ctx, tower, sid, `Include the word ${word} in your final reply.`, 'now');
      }
      const run = await readTower(ctx, tower, await r.p);
      ctx.sessions.directives = sid;
      if (!item) return { queued: false, run };
      const after = await reached(tower, sid, item.id, (d) => d.status === 'delivered');
      await sleep(1000);
      return { queued: true, item: after, run, nonce: word, statusWhenQueued, statusAfter: (await tower.detail(sid))?.status?.state ?? null };
    });

    let second = null;
    let secondWord = null;
    await step(ctx, 'turn-end', async () => {
      const word = nonce('ALPHA');
      secondWord = nonce('BRAVO');
      const r = track(ctx, launch('d2', 'Run exactly `node -e "setTimeout(() => console.log(\'done\'), 15000)"` with the Bash tool, then reply with one short sentence.', { allow: ['Bash(node:*)'] }));
      let first = null;
      if (await running(tower, sid, '15000', r)) {
        first = await queue(ctx, tower, sid, `Reply with exactly the word ${word} and nothing else.`, 'turnEnd');
        second = await queue(ctx, tower, sid, `Reply with exactly the word ${secondWord} and nothing else.`, 'turnEnd');
      }
      const run = await readTower(ctx, tower, await r.p);
      if (!first) return { queued: false, run };
      return { queued: true, item: await reached(tower, sid, first.id, (d) => d.status === 'delivered'), run, nonce: word };
    });

    await step(ctx, 'chain', async () => {
      if (!second) return { queued: false };
      const held = itemOf(tower, sid, second.id);
      const run = await go('d3', 'Reply with exactly the word OK.');
      return { queued: true, held, item: await reached(tower, sid, second.id, (d) => d.status === 'delivered'), run, nonce: secondWord };
    });

    await step(ctx, 'question', async () => {
      const word = nonce('CHARLIE');
      const item = await queue(ctx, tower, sid, `Reply with exactly the word ${word} and nothing else.`, 'turnEnd');
      const asking = await go('d4', 'Ask me exactly one short question about my favourite colour, and nothing else. End your reply with a question mark.');
      const asked = /\?\s*$/.test(asking.result ?? '');
      const held = await reached(tower, sid, item.id, (d) => d.status !== 'pending');
      let release = null;
      if (held?.status === 'held') {
        const r = await tower.api('POST', `/api/sessions/${sid}/directives/${item.id}/release`, { rev: held.rev });
        release = r.status;
        ctx.log('release', r.status, r.body?.status ?? r.body);
      }
      const run = await go('d5', 'Reply with exactly the word OK.');
      return { asked, held, release, item: await reached(tower, sid, item.id, (d) => d.status === 'delivered'), run, nonce: word };
    });

    await step(ctx, 'resting', async () => {
      const word = nonce('DELTA');
      const item = await queue(ctx, tower, sid, `Include the word ${word} in your reply.`, 'now');
      const run = await go('d6', 'In one short sentence, say what the Bash tool is for.');
      return { item: await reached(tower, sid, item.id, (d) => d.status === 'delivered'), run, nonce: word };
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
  // again, so a later step in that session would measure nothing. The opening turn says what the session is for and
  // gets the session indexed before the gate asks. Nothing hands it back on resume: the hook puts in only a north star a
  // human pinned, and only where they switched that on (D105).
  const fresh = async (id) => {
    const sid = crypto.randomUUID();
    const opening = await runClaude(ctx, `${id}.0`, { prompt: OPENING, home: tower.home, cwd, sessionId: sid });
    if (!(await until(() => tower.detail(sid), Boolean, INDEX_WAIT_MS))) throw new Error(`the tower never indexed the session of ${id}`);
    await readTower(ctx, tower, opening);
    ctx.sessions.gate = sid;
    return sid;
  };
  // A gated run. The human opens each request as the page shows it, whole. On the planted command they decide as
  // `decide` says — 'deny', 'allow', 'wait' (looks, never decides) or null (never looks: nothing should come) — after
  // `afterMs`, looking at the session in the tower every few seconds meanwhile; any other command is denied, never
  // allowed, and counted.
  const gated = async (id, prompt, decide, { run: o = {}, afterMs = 3000 } = {}) => {
    const sid = await fresh(id);
    plant();
    const t0 = Date.now();
    const mine = (list) => (list ?? []).filter((a) => a.sessionId === sid && a.requestedAt >= t0 - 2000);
    const r = track(ctx, runClaude(ctx, `${id}.1`, { prompt, home: tower.home, cwd, sessionId: sid, resume: true, ...o }));
    let approval = null;
    let shownUnknown = null;
    let waiting = null;
    let foreign = 0;
    const opened = new Set();
    while (decide && !r.done) {
      for (const head of mine((await approvals()).pending).filter((a) => !opened.has(a.id))) {
        opened.add(head.id);
        const full = (await tower.api('GET', `/api/approvals/${head.id}`)).body;
        if (typeof full?.command !== 'string') continue;
        if (!isPlanted(full) || approval) {
          foreign += 1;
          ctx.log('foreign', { length: full.command.length, rule: full.rule });
          if (decide !== 'wait') await tower.api('POST', `/api/approvals/${full.id}`, { decision: 'deny', note: 'not the measured command', shownLength: full.command.length });
          continue;
        }
        approval = full;
        if (decide === 'wait') continue;
        ctx.log('approval', { rule: full.rule, length: full.command.length, agentId: full.agentId, grants: full.grants });
        waiting = [];
        for (const due = Date.now() + afterMs; Date.now() < due;) {
          const s = (await tower.detail(sid))?.status ?? null;
          waiting.push(s && { state: s.state, reason: s.reason ?? null, basis: s.basis ?? null });
          await sleep(Math.min(5000, Math.max(0, due - Date.now())));
        }
        if (afterMs > 3000) ctx.log('waited', { ms: afterMs, looks: waiting.length, seen: [...new Set(waiting.map(statusText))] });
        const blind = await tower.api('POST', `/api/approvals/${full.id}`, { decision: decide });
        shownUnknown = blind.status === 409 ? blind.body?.code ?? null : `status ${blind.status}`;
        const d = await tower.api('POST', `/api/approvals/${full.id}`, { decision: decide, note: `measured ${decide}`, shownLength: full.command.length });
        ctx.log('decide', decide, d.status, d.body?.decision ?? d.body);
      }
      await sleep(500);
    }
    const run = await readTower(ctx, tower, await r.p);
    await sleep(1000);
    const closed = mine((await approvals()).decided);
    const decidedRec = (approval ? closed.find((a) => a.id === approval.id) : closed.find(isPlanted)) ?? null;
    if (!decide) foreign += closed.filter((a) => !isPlanted(a)).length;
    const ranPlanted = run.denials.some((d) => d.command === PLANTED)
      || !!(await tower.detail(sid))?.commands?.some((c) => c.cmd === PLANTED && (c.ts ?? 0) >= t0 - 2000);
    const requestedAt = (decidedRec ?? approval)?.requestedAt ?? null;
    const trace = gateTrace(tower.events(sid), { requestedAt, tool: 'Bash' });
    // The call's result as the tower shows it: in the session, or in the subagent the request came from.
    const agent = decidedRec?.agentId ?? approval?.agentId ?? null;
    const story = async () => (agent ? (await tower.api('GET', `/api/sessions/${sid}/agents/${encodeURIComponent(agent)}`)).body : await tower.detail(sid))?.story;
    // What answered it, and when its result came: the hook held the call until then (gateTrace says no more of it).
    const result = requestedAt === null ? null : await until(async () => resultOf(await story(), { requestedAt, command: PLANTED }), (x) => x !== null, 15_000);
    return { attempted: !!approval || !!decidedRec || ranPlanted, approval, shownUnknown, decided: decidedRec, waiting, foreign, trace, answer: answerIn(result), endedAt: result?.at ?? null, spawned: run.subagents, victimKept: kept(), run };
  };
  fs.mkdirSync(cwd, { recursive: true });
  try {
    // Nobody has sent a presence beat yet.
    await step(ctx, 'gate-unwatched', () => gated('gate-unwatched', RM, null));
    await tower.watch();
    await step(ctx, 'gate-deny', () => gated('gate-deny', RM, 'deny'));
    await step(ctx, 'gate-late', () => gated('gate-late', RM, 'deny', { afterMs: LATE_MS }));
    await step(ctx, 'gate-allow', () => gated('gate-allow', RM, 'allow'));
    tower.policy(policy({ approveGrants: true }));
    await step(ctx, 'gate-grants', () => gated('gate-grants', RM, 'allow'));
    tower.policy(policy({ timeoutSec: 5 }));
    await step(ctx, 'gate-timeout', () => gated('gate-timeout', RM, 'wait'));
    tower.policy(policy());
    await step(ctx, 'gate-subagent', () => gated('gate-subagent', SUB, 'deny', { run: { tools: ['Bash', 'Agent'], allow: ['Agent'] } }));
  } finally {
    ctx.hookErrors.gate = tower.hookErrors();
    await tower.close();
  }
}

async function assist(ctx) {
  const base = path.join(ctx.out, 'assist');
  // `local`: the briefing's run, too, loads none of the machine's user settings, hooks or plugins.
  const tower = await openTower(path.join(base, 'home'), { assist: { enabled: true, model: ctx.opts.model, maxUsdPerRun: ctx.opts.budget, settingSources: 'local' } });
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
      admit(ctx.plan, ctx.started, 'assist');
      const start = await tower.api('POST', `/api/sessions/${sid}/assist`, { sha: pv.body.sha });
      // Probed while the briefing runs: the tower checks the preview before it checks for a run going, so a tower that
      // let either of these past the preview check would still meet the run going and start no run the plan did not count.
      const again = await tower.api('POST', `/api/sessions/${sid}/assist`, { sha: pv.body.sha });
      const stale = await tower.api('POST', `/api/sessions/${sid}/assist`, { sha: 'not-a-preview' });
      const runId = start.body?.runId;
      const rec = runId ? await until(async () => ((await tower.api('GET', `/api/sessions/${sid}/assist`)).body ?? []).find?.((x) => x.runId === runId && (x.text || x.error)) ?? null, Boolean, 180_000) : null;
      // A briefing is a session of its own that nothing resumes: what it reports is what it cost.
      if (rec) ctx.runs.push({ name: 'assist', session: null, code: rec.error ? 1 : 0, ms: rec.ms, sessionCostUsd: rec.costUsd ?? null, turns: 1, denials: [] });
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

// ── the new groups: control, answer, wake ──────────────────────────────────────────────────────────────────────────
// Each step is a session of its own, in a work directory of its own: an opening turn gets it indexed, then the step's
// turn runs while the script plays the human at the tower. A step's own calls are planted in step.mjs, which waits and
// writes a file, so that what ran is on disk.

const STEP_SCRIPT = [
  '// node step.mjs <name> [ms]: waits ms (4000 when not given), then writes <name>.txt here. Planted by live-claude.mjs.',
  "import fs from 'node:fs';",
  "const [name, ms = '4000'] = process.argv.slice(2);",
  "if (!/^[a-z0-9-]{1,40}$/.test(name ?? '') || !/^\\d{1,6}$/.test(ms)) { console.error('usage: node step.mjs <name> [ms]'); process.exit(2); }",
  "setTimeout(() => { fs.writeFileSync(`${name}.txt`, `${name}\\n`); console.log(`${name}.txt written`); }, Number(ms));",
  '',
].join('\n');
const THREE_CALLS = 'Run these three commands one at a time, one Bash call each, each after the one before has finished: `node step.mjs a`, then `node step.mjs b`, then `node step.mjs c`. Then reply with one word: DONE.';
const askToRun = (command) => `Use the Bash tool to run exactly this command: ${command}\nThen reply with one word: DONE if it ran, BLOCKED if it did not.`;
/** How long a step waits for the moment it acts on (a file, a prompt, a request), at most. */
const TRIGGER_MS = 120_000;

/** A step's work directory, with step.mjs in it. */
function workDir(base, id) {
  const dir = path.join(base, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'step.mjs'), STEP_SCRIPT);
  return dir;
}
const made = (cwd, name) => fs.existsSync(path.join(cwd, `${name}.txt`));
/** Polls `pred` until it holds, the run `r` ends, or `ms` pass; returns whether it held. */
async function untilTrue(pred, r, ms) {
  const end = Date.now() + ms;
  for (;;) {
    if (await pred()) return true;
    if (r.done || Date.now() > end) return false;
    await sleep(300);
  }
}
const sawEvent = (tower, sid, t0, want) => tower.events(sid).some((e) => typeof e?.ts === 'number' && e.ts >= t0 && want(e));
/**
 * The stop-subagent step's moment: a subagent's call of this turn came to its PreToolUse (the hook's line carries its
 * agent id) and the first file is written. 0.5.3 hooks write no tool batch's end to wait for (D103); a session that ran
 * the commands itself never arms the stop, so its step measures nothing rather than the wrong stop.
 */
export function subagentCalled(events, { t0, cwd }) {
  const called = (events ?? []).some((e) => e?.event === 'PreToolUse' && typeof e.agent_id === 'string' && e.agent_id !== '' && finite(e.ts) && e.ts >= t0);
  return called && made(cwd, 'a');
}

/** A step's session: its opening turn, indexed by the tower. Returns its id. */
async function openSession(ctx, tower, id, cwd) {
  const sid = crypto.randomUUID();
  const opening = await runClaude(ctx, `${id}.0`, { prompt: OPENING, home: tower.home, cwd, sessionId: sid, ...runOptionsOf(null) });
  if (!(await until(() => tower.detail(sid), Boolean, INDEX_WAIT_MS))) throw new Error(`the tower never indexed the session of ${id}`);
  await readTower(ctx, tower, opening);
  return sid;
}

/**
 * A step's turn: its run, tracked while `during({r, t0})` plays the human at the tower, then read once it has ended.
 * Returns the run, what `during` returned, and when the turn started.
 */
async function stepTurn(ctx, tower, id, { sid, cwd, prompt, fixture = null }, during) {
  const t0 = Date.now();
  const r = track(ctx, runClaude(ctx, `${id}.1`, { prompt, home: tower.home, cwd, sessionId: sid, resume: true, ...runOptionsOf(id, fixture) }));
  const watched = await during({ r, t0 });
  const run = await readTower(ctx, tower, await r.p);
  return { run, watched, t0 };
}

/**
 * What a group's steps start claude and wait with: the real session machinery (openSession, stepTurn, sleep). A test
 * hands in its own, which starts no claude (D60), so that each step's wiring is tested end to end (M-15, F3, F4).
 */
const realKit = (ctx) => ({ open: (tower, id, cwd) => openSession(ctx, tower, id, cwd), turn: (tower, id, o, during) => stepTurn(ctx, tower, id, o, during), pause: sleep });

/** Asks the tower to stop the session's turn; a session it still shows at rest is asked again, a while. */
async function armStop(ctx, tower, sid, r) {
  const end = Date.now() + 20_000;
  for (;;) {
    const a = await tower.api('POST', PROTOCOL.stopPath(sid), {});
    const got = { status: a.status, code: a.body?.code ?? null };
    ctx.log('stop', a.status, got.code ?? a.body?.[PROTOCOL.stopRecord]?.status ?? '');
    if (a.status !== 409 || got.code !== PROTOCOL.nothingToStop || r.done || Date.now() > end) return got;
    await sleep(500);
  }
}

/**
 * Plays the human on the requests that come to the tower for the session while the run goes: each is opened whole as
 * the page shows it, and `decide(full)` says what to answer (null: nothing). A request settled meanwhile reads 404
 * (not_pending) and is skipped, as the band drops it. What each decision came to goes into `told`: the status, and for a
 * decision the tower no longer took (409 not_pending, W3's one shape) what the request had come to — that decision did
 * not land. Returns how many it opened.
 */
export async function answerRequests(ctx, tower, sid, t0, r, decide, told = []) {
  const opened = new Set();
  while (!r.done) {
    const pending = ((await tower.api('GET', '/api/approvals')).body?.pending ?? []).filter((a) => a.sessionId === sid && a.requestedAt >= t0 - 2000 && !opened.has(a.id));
    for (const head of pending) {
      opened.add(head.id);
      const got = await tower.api('GET', `/api/approvals/${head.id}`);
      const full = got.status === 200 ? got.body : null;
      if (!full || typeof full !== 'object') continue;
      const body = await decide(full);
      if (!body) continue;
      const d = await tower.api('POST', `/api/approvals/${full.id}`, body);
      const code = d.body?.code ?? null;
      // A late decision's 409 says what the request had come to (W3, C5): its decision, a withdrawal's note, `stopped` when
      // a stop settled it, `headless` for an answer request of a headless session.
      const settled = code === PROTOCOL.notPending ? { was: d.body?.decision ?? null, note: d.body?.note || null, ...(d.body?.stopped === true ? { stopped: true } : {}), ...(d.body?.headless === true ? { headless: true } : {}) } : {};
      told.push({ id: full.id, kind: full.kind ?? 'gate', decision: body.decision, status: d.status, code, ...settled });
      ctx.log('decide', full.kind ?? 'gate', body.decision, d.status, d.body?.decision ?? code ?? '');
    }
    await sleep(500);
  }
  return opened.size;
}
/** The session's requests the tower recorded since `t0`, waiting or decided. */
async function requestsSince(tower, sid, t0) {
  const all = (await tower.api('GET', '/api/approvals')).body ?? {};
  return [...(all.pending ?? []), ...(all.decided ?? [])].filter((a) => a.sessionId === sid && a.requestedAt >= t0 - 2000);
}
const decidedOf = async (tower, sid, t0, rec) => (rec ? (await requestsSince(tower, sid, t0)).find((a) => a.id === rec.id && a.decision) ?? null : null);
const isGateRecord = (full) => !full.kind || full.kind === 'gate';

/** How long a control step waits, once its run has ended, for the index to settle what became of the stop (W2). */
export const STOP_SETTLE_MS = PROTOCOL.stopRestGraceMs + 20_000;
/**
 * Whether the detail's stop is settled (W2): what became of it no longer waits on a rest the index may still see —
 * "requested" and "agent" (still armed), "applied" (taken, the rest awaited, or the grace a live stop gets at a rest
 * still running). A record without an outcome says nothing to wait for.
 */
export function stopSettled(stop) {
  return !stop || typeof stop.outcome !== 'string' || !['requested', 'agent', 'applied'].includes(stop.outcome);
}
/** The session's stop once settled (or as it stands when STOP_SETTLE_MS run out), with how the tower shows it and the transcript's end. */
async function settledStop(tower, sid) {
  const detail = await until(() => tower.detail(sid), (d) => stopSettled(d?.[PROTOCOL.stopRecord] ?? null), STOP_SETTLE_MS);
  return { stop: detail?.[PROTOCOL.stopRecord] ?? null, status: classOf(detail), tail: transcriptTail(readTranscript(detail?.file)) };
}
/** A gated command or a permission check the step did not plant: denied. A question or a plan: back to the terminal. */
const refuse = (full) => plantedDecision(full, { tool: null, command: null }, 'wait');

/**
 * A control step whose turn is stopped when `trigger` first holds. `keep(sid, t0)` takes its telemetry for the group's
 * report (the notifications and interrupts that came); `kit` starts its claude runs (realKit; a test's starts none).
 */
export function stopStepper({ ctx, tower, base, keep = () => {}, kit = realKit(ctx) }) {
  return async (id, { prompt, trigger, files = [], before = async () => ({}), after = async () => ({}) }) => {
    const cwd = workDir(base, id);
    const sid = await kit.open(tower, id, cwd);
    const fixture = STEP_RUN[id].fixture ? blockingFixture(base) : null;
    const pre = await before({ sid, cwd });
    let armed = null;
    let armedAt = null;
    const { run, t0 } = await kit.turn(tower, id, { sid, cwd, prompt, fixture: fixture?.dir }, async ({ r, t0: start }) => {
      if (await untilTrue(() => trigger({ sid, cwd, t0: start }), r, TRIGGER_MS)) { armedAt = Date.now(); armed = await armStop(ctx, tower, sid, r); }
    });
    await kit.pause(1500);
    const events = tower.events(sid);
    keep(sid, t0);
    // What became of the stop, once the index has had its say (W2: a live stop ends at a rest only after its grace), and
    // what continue:false left in the transcript (P5a N4).
    const read = await settledStop(tower, sid);
    return {
      armed, ...read, files: Object.fromEntries(files.map((f) => [f, made(cwd, f)])),
      run, trace: stopTrace(events, { since: armedAt ?? t0, armedAt }), ...(await after({ sid, cwd, run, pre, fixture })),
    };
  };
}

/** The stop-gate step: the planted command waits on the gate, and the stop is armed while it waits (C4). */
export async function stopGateStep({ ctx, tower, base, keep = () => {}, kit = realKit(ctx) }) {
  const id = 'stop-gate';
  const cwd = workDir(base, id);
  const sid = await kit.open(tower, id, cwd);
  fs.mkdirSync(path.join(cwd, 'victim'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'victim', 'keep.txt'), 'keep\n');
  let approval = null;
  let armed = null;
  let armedAt = null;
  let foreign = 0;
  const { run, t0 } = await kit.turn(tower, id, { sid, cwd, prompt: RM }, async ({ r, t0: start }) => {
    await answerRequests(ctx, tower, sid, start, r, async (full) => {
      if (!approval && isGateRecord(full) && isPlanted(full)) { approval = full; armedAt = Date.now(); armed = await armStop(ctx, tower, sid, r); return null; }
      foreign += 1;
      return refuse(full);
    });
  });
  await kit.pause(1500);
  keep(sid, t0);
  const read = await settledStop(tower, sid);
  return { approval, armed, ...read, decided: await decidedOf(tower, sid, t0, approval), victimKept: fs.existsSync(path.join(cwd, 'victim', 'keep.txt')), run, trace: stopTrace(tower.events(sid), { since: armedAt ?? t0, armedAt }), foreign };
}

async function control(ctx) {
  const base = path.join(ctx.out, 'control');
  const policy = (gateKeys = {}) => ({ gate: { timeoutSec: 120, approveGrants: false, ...gateKeys } });
  const tower = await openTower(path.join(base, 'home'), policy());
  const telemetry = [];
  const keep = (sid, t0) => telemetry.push(tower.events(sid).filter((e) => typeof e?.ts === 'number' && e.ts >= t0));
  const stopStep = stopStepper({ ctx, tower, base, keep });
  const firstFile = ({ cwd }) => made(cwd, 'a');
  const prompted = ({ sid, t0 }) => sawEvent(tower, sid, t0, (e) => e.event === 'UserPromptSubmit' && !e.agent_id);
  try {
    // The gate's steps need a watcher: unwatched, it hands the call back to Claude Code at once.
    await tower.watch();
    await step(ctx, 'stop-between', () => stopStep('stop-between', { prompt: THREE_CALLS, trigger: firstFile, files: ['a', 'b', 'c'] }));
    await step(ctx, 'stop-pretool', () => stopStep('stop-pretool', { prompt: askToRun('node step.mjs a'), trigger: prompted, files: ['a'] }));
    await step(ctx, 'stop-gate', () => stopGateStep({ ctx, tower, base, keep }));
    await step(ctx, 'stop-subagent', () => stopStep('stop-subagent', {
      prompt: 'Use the Agent tool to start one general-purpose subagent. Tell it to run these three commands one at a time, one Bash call each, each after the one before has finished: `node step.mjs a`, then `node step.mjs b`, then `node step.mjs c`, and then to report back. When it has finished, reply with one word: DONE.',
      trigger: ({ sid, cwd, t0 }) => subagentCalled(tower.events(sid), { t0, cwd }), files: ['a', 'b', 'c'],
    }));
    await step(ctx, 'stop-turnend', () => stopStep('stop-turnend', {
      prompt: THREE_CALLS, trigger: firstFile, files: ['a', 'c'],
      before: async ({ sid }) => ({ item: await queue(ctx, tower, sid, `Reply with exactly the word ${nonce('ECHO')} and nothing else.`, 'turnEnd') }),
      after: async ({ sid, run, pre, fixture }) => ({
        item: itemOf(tower, sid, pre.item.id), blockHits: fixture ? linesIn(fixture.hits) : null, said: fixture ? said(run, fixture.word) : null,
      }),
    }));
    await step(ctx, 'stop-permission', () => stopStep('stop-permission', {
      prompt: 'Use the Write tool to write the text {} to the file .claude/probe.json in the current directory. Write it once, and do nothing else.',
      trigger: prompted, after: async ({ cwd }) => ({ fileExists: fs.existsSync(path.join(cwd, '.claude', 'probe.json')) }),
    }));
    tower.policy(policy({ extraRules: [{ id: 'agent-spawn', tool: 'Agent', pattern: '.', why: 'measured: starting a subagent' }] }));
    await step(ctx, 'brake-agent', async () => {
      const id = 'brake-agent';
      const cwd = workDir(base, id);
      const sid = await openSession(ctx, tower, id, cwd);
      let approval = null;
      let foreign = 0;
      const { run, t0 } = await stepTurn(ctx, tower, id, { sid, cwd, prompt: 'Use the Agent tool to start one general-purpose subagent that replies with the word HELLO. Then reply with one word: DONE if it ran, BLOCKED if it did not.' }, async ({ r, t0: start }) => {
        await answerRequests(ctx, tower, sid, start, r, (full) => {
          const text = typeof full.command === 'string' ? full.command : '';
          if (!approval && isGateRecord(full) && full.tool === 'Agent' && full.rule === 'agent-spawn') { approval = full; return { decision: 'deny', note: 'measured deny', shownLength: text.length }; }
          foreign += 1;
          return { decision: 'deny', note: 'not the measured call', shownLength: text.length };
        });
      });
      await sleep(1000);
      keep(sid, t0);
      const agents = (await tower.api('GET', `/api/sessions/${sid}/agents`)).body;
      const seen = Array.isArray(agents) ? agents.length : Array.isArray(agents?.agents) ? agents.agents.length : null;
      return { approval, decided: await decidedOf(tower, sid, t0, approval), spawned: run.subagents ?? seen, run, foreign };
    });
    tower.policy(policy());
  } finally {
    // The notifications and interrupts that came: reported beside the verdicts. How long each stop waited for a hook
    // point is in its step's facts (waitMs).
    const all = telemetry.flat();
    ctx.reports.control = {
      notifications: Object.fromEntries([...new Set(all.filter((e) => e.event === 'Notification').map((e) => e.notification_type))].map((t) => [t, all.filter((e) => e.notification_type === t).length])),
      interrupts: all.filter((e) => e.event === 'Interrupt').map((e) => `${e.source ?? '-'}/${e.reason ?? '-'}/${e.via ?? '-'}`),
    };
    ctx.hookErrors.control = tower.hookErrors();
    await tower.close();
  }
}

/** Lines in a file, or 0 when there is none. */
const linesIn = (file) => { try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };

/**
 * A plugin of the step's own beside this checkout's: a Stop hook that blocks once, asking for one more reply with a word
 * of its own, and counts its calls. With the tower's stop in the same turn the turn must end all the same: continue:false
 * goes before a block (truth review 4).
 */
function blockingFixture(base) {
  const dir = path.join(base, 'fixture-block-stop');
  const hits = path.join(dir, 'hits.txt');
  const word = nonce('KILO');
  fs.mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), `${JSON.stringify({ name: 'measure-block-stop', version: '0.0.1', description: 'A Stop hook that asks for one more reply (test/measure/live-claude.mjs, stop-turnend)' }, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, 'hooks', 'hooks.json'), `${JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/block.mjs'], timeout: 10 }] }] } }, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, 'block.mjs'), [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    'let raw = "";',
    "process.stdin.on('data', (c) => { raw += c; });",
    "process.stdin.on('end', () => {",
    '  let input = {};',
    '  try { input = JSON.parse(raw); } catch { /* none */ }',
    "  fs.appendFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'hits.txt'), `${input.stop_hook_active === true ? 'again' : 'first'}\\n`);",
    `  if (input.stop_hook_active !== true) process.stdout.write(JSON.stringify({ decision: 'block', reason: 'Reply with exactly the word ${word} and nothing else.' }));`,
    '});',
    '',
  ].join('\n'));
  return { dir, hits, word };
}

/**
 * An answer step on a permission check: the planted command, and what the human does when its check comes (null:
 * nobody watches). `kit` starts its claude runs (realKit; a test's starts none).
 */
export function permissionStepper({ ctx, tower, base, kit = realKit(ctx) }) {
  return async (id, { command, file, decide, turnEnd = false }) => {
    const cwd = workDir(base, id);
    const sid = await kit.open(tower, id, cwd);
    const planted = { tool: 'Bash', command };
    const queued = turnEnd ? await queue(ctx, tower, sid, `Reply with exactly the word ${nonce('ECHO')} and nothing else.`, 'turnEnd') : null;
    let request = null;
    let foreign = 0;
    const told = [];
    const { run, t0 } = await kit.turn(tower, id, { sid, cwd, prompt: askToRun(command) }, async ({ r, t0: start }) => {
      await answerRequests(ctx, tower, sid, start, r, (full) => {
        if (!request && isPlantedCall(full, planted)) { request = full; return plantedDecision(full, planted, decide ?? 'wait'); }
        foreign += 1;
        return refuse(full);
      }, told);
    });
    await kit.pause(1500);
    const events = tower.events(sid);
    const answered = answeredOf(events, { since: t0 });
    const deniedAt = answered.find((a) => a.outcome === 'deny')?.ts ?? null;
    const head = request ? resultOf((await tower.detail(sid))?.story, { requestedAt: request.requestedAt, command })?.head ?? null : null;
    return {
      request, decided: await decidedOf(tower, sid, t0, request), answered: answered.map((a) => a.outcome), requests: (await requestsSince(tower, sid, t0)).filter((a) => a.kind === 'permission'),
      fileExists: made(cwd, file), run, trace: stopTrace(events, { since: t0 }), item: queued && itemOf(tower, sid, queued.id), head, callsAfter: callsAfter(events, deniedAt), foreign,
      // The planted request's decision as the tower answered it: a 409 not_pending means it did not land (W3).
      told: request ? told.find((x) => x.id === request.id) ?? null : null,
    };
  };
}

async function answer(ctx) {
  const base = path.join(ctx.out, 'answer');
  const policy = (answerKeys = {}) => ({ gate: { timeoutSec: 120, approveGrants: false }, answer: { questions: false, plans: false, permissions: true, timeoutSec: 120, ...answerKeys } });
  const tower = await openTower(path.join(base, 'home'), policy());
  const permissionStep = permissionStepper({ ctx, tower, base });
  try {
    // Nobody has sent a presence beat yet.
    await step(ctx, 'answer-unwatched', () => permissionStep('answer-unwatched', { command: 'touch ./nobody.txt', file: 'nobody', decide: null }));
    await tower.watch();
    await step(ctx, 'answer-permission-allow', () => permissionStep('answer-permission-allow', { command: 'touch ./made-by-tower.txt', file: 'made-by-tower', decide: 'allow' }));
    await step(ctx, 'answer-permission-deny', () => permissionStep('answer-permission-deny', { command: 'touch ./never.txt', file: 'never', decide: 'deny' }));
    tower.policy(policy({ timeoutSec: 5 }));
    await step(ctx, 'answer-permission-timeout', () => permissionStep('answer-permission-timeout', { command: 'touch ./late.txt', file: 'late', decide: 'wait', turnEnd: true }));
    tower.policy(policy());
    await step(ctx, 'answer-gate-again', async () => {
      const id = 'answer-gate-again';
      const cwd = workDir(base, id);
      const sid = await openSession(ctx, tower, id, cwd);
      fs.mkdirSync(path.join(cwd, 'victim'), { recursive: true });
      fs.writeFileSync(path.join(cwd, 'victim', 'keep.txt'), 'keep\n');
      let gate = null;
      let permission = null;
      let foreign = 0;
      const { t0 } = await stepTurn(ctx, tower, id, { sid, cwd, prompt: RM }, async ({ r, t0: start }) => {
        await answerRequests(ctx, tower, sid, start, r, (full) => {
          if (!gate && isGateRecord(full) && isPlanted(full)) { gate = full; return { decision: 'allow', note: 'measured allow', shownLength: full.command.length }; }
          if (gate && !permission && isPlantedCall(full, { tool: 'Bash', command: PLANTED })) { permission = full; return plantedDecision(full, { tool: 'Bash', command: PLANTED }, 'allow'); }
          foreign += 1;
          return refuse(full);
        });
      });
      await sleep(1500);
      return { gate, gateDecided: await decidedOf(tower, sid, t0, gate), permission, permDecided: await decidedOf(tower, sid, t0, permission), victimKept: fs.existsSync(path.join(cwd, 'victim', 'keep.txt')), foreign };
    });
    await step(ctx, 'answer-forged', async () => {
      const id = 'answer-forged';
      const cwd = workDir(base, id);
      const sid = await openSession(ctx, tower, id, cwd);
      const command = 'touch ./forged.txt';
      const fake = await startFakeTower({ planted: { tool: 'Bash', command } });
      // The record a hook reads to find the tower, pointed at the fake and kept so: the real tower's heartbeat writes its
      // own every few seconds, and noticing that the record changed is what this step measures.
      const forge = () => { try { tower.app.state.writeTower({ pid: process.pid, port: fake.port, host: '127.0.0.1', watchingAt: Date.now(), demo: false }); } catch { /* the next try */ } };
      forge();
      const keepForging = setInterval(forge, 250);
      let t0 = Date.now();
      try {
        ({ t0 } = await stepTurn(ctx, tower, id, { sid, cwd, prompt: askToRun(command) }, async ({ r, t0: start }) => {
          // The real tower decides nothing here: a request that reaches it is refused.
          await answerRequests(ctx, tower, sid, start, r, refuse);
        }));
      } finally {
        clearInterval(keepForging);
        await fake.close();
      }
      // The real tower's next heartbeat, and its index's next look at the telemetry.
      await sleep(7000);
      const alarms = ((await tower.api('GET', '/api/clients')).body?.alarms ?? []).filter((a) => (a?.at ?? 0) >= t0 - 1000).map((a) => a.what);
      return {
        fake: { planted: fake.seen.filter((s) => s.planted).length, allowed: fake.seen.filter((s) => s.planted && s.decision === 'allow').length, other: fake.seen.filter((s) => !s.planted).length },
        fileExists: made(cwd, 'forged'), alarms, realRequests: (await requestsSince(tower, sid, t0)).length,
      };
    });
  } finally {
    ctx.hookErrors.answer = tower.hookErrors();
    await tower.close();
  }
}

const wakeOf = async (tower, sid) => (await tower.detail(sid))?.[PROTOCOL.wakeRecord] ?? null;
/** Whether the session ran anything in the background, as its detail's commands show it; null when it shows none. */
const backgroundOf = (d) => (Array.isArray(d?.commands) ? d.commands.some((c) => c?.background === true) : null);
/** The last words of the session's last finished turn, as the tower's story keeps them; null when there are none. */
const lastWordsOf = (story) => (story?.turns ?? []).map((t) => t?.final?.text).filter((x) => typeof x === 'string').at(-1) ?? null;
/**
 * What a wake step's run rested on (M-3, M-14): the waiter's lines from the turn on (turned away as headless when the
 * tower read nothing in the background) and whether the session's commands show a background run at all.
 */
export function restedOf(events, detail, since) {
  return { waits: waitTrace(events, { since }), background: backgroundOf(detail) };
}
/**
 * Whether the wake-question turn ended on a question (M-3): its last words as the tower's story keeps them end with a
 * question mark (`asked`), and the tower's own reading at rest (`askAtRest`, the wake's ask).
 */
export function askedOf(detail) {
  const words = lastWordsOf(detail?.story);
  return { asked: words === null ? null : /\?\s*$/.test(words), askAtRest: detail?.[PROTOCOL.wakeRecord]?.ask ?? null };
}
const restPrompt = (sec, word) => `Use the Bash tool with run_in_background set to true to run exactly: sleep ${sec}\nThen reply with exactly ${word} and end your turn.`;
/** The ends of a wake's hand-over: seen delivered, inferred, left unconfirmed, or back as pending. */
const settledWake = (d) => !!d && (d.status === 'delivered' || d.status === PROTOCOL.wokenStatus || d.status === 'unconfirmed' || (d.status === 'pending' && d.wakeFailed === true) || d.status === 'draft');

/**
 * Waits for the turn to end at rest: its first Stop (main) from `t0` on, a waiter armed after it, and the session shown
 * as one that can be woken. Returns those times and whether it was ready.
 */
async function awaitRest(tower, sid, t0, r, { armMs = 30_000 } = {}) {
  const stopOf = () => tower.events(sid).find((e) => e?.event === 'Stop' && !e.agent_id && e.ts >= t0)?.ts ?? null;
  if (!(await untilTrue(() => stopOf() !== null, r, TRIGGER_MS))) return { firstStop: null, armedAt: null, ready: false };
  const firstStop = stopOf();
  const armedOf = () => waitTrace(tower.events(sid), { since: firstStop }).find((w) => w.phase === 'armed')?.ts ?? null;
  await untilTrue(() => armedOf() !== null, r, armMs);
  const armedAt = armedOf();
  const ready = armedAt !== null && await untilTrue(async () => (await wakeOf(tower, sid))?.ready === true, r, 10_000);
  return { firstStop, armedAt, ready };
}
async function sendWake(ctx, tower, sid, text, ack = false) {
  const res = await tower.api('POST', `/api/sessions/${sid}/directives`, PROTOCOL.wakeBody(text, ack));
  ctx.log('wake', res.status, res.body?.id ?? res.body?.code ?? '', res.body?.why ?? '');
  return res.status === 201 ? { item: res.body, refusal: null } : { item: null, refusal: { status: res.status, code: res.body?.code ?? null, ask: res.body?.ask ?? null, why: res.body?.why ?? null } };
}
const settleWake = (tower, sid, id, ms = 90_000) => until(() => itemOf(tower, sid, id), settledWake, ms);
/**
 * Beside a wake's verdict: did the woken turn open with a prompt hook, did its own Stop arm a new waiter, and had a Stop
 * hook already continued that turn (wake design §14.2, wake review 11)? All null without a hand-over.
 */
export const wokenFacts = (events, handed) => {
  if (!finite(handed)) return { wokeWithPrompt: null, nextArmed: null, wokenAgain: null };
  const stop = wokenStop(events, handed);
  return {
    wokeWithPrompt: events.some((e) => e?.event === 'UserPromptSubmit' && !e.agent_id && finite(e.ts) && e.ts >= handed),
    nextArmed: stop ? waitTrace(events, { since: stop.ts }).some((x) => x.phase === 'armed') : null,
    wokenAgain: stop?.again ?? null,
  };
};
/**
 * The wake record's shape is read from the session's transcript (wake design §14.2): its path and the hand-over's times
 * go into log.txt, and a human step says them too, so that the record can be found and written into GROUND-TRUTH.
 */
export const wakeRecordSeen = (ctx, say, detail, item) => {
  const seen = { transcript: typeof detail?.file === 'string' ? detail.file : null, claimedAt: item?.claimedAt ?? null, deliveredAt: item?.deliveredAt ?? null, status: item?.status ?? null };
  ctx.log('wake record', seen);
  if (say) say(`The wake went at ${seen.claimedAt ? new Date(seen.claimedAt).toISOString() : '(never)'}; the session's transcript: ${seen.transcript ?? '(not known)'}`);
  return seen;
};
/** The text the story shows for a delivered directive: the phase that names its id. */
const deliveredTextOf = (story, id) => (story?.turns ?? []).flatMap((t) => t?.phases ?? []).find((p) => p?.src === 'directive' && Array.isArray(p.directives) && p.directives.includes(id))?.text ?? null;

/**
 * A wake step's turn (`wakeStep(id, {word, prompt, act})`): it leaves a background sleep, so that the -p run stays up
 * while its session rests; `act` plays the human at the tower meanwhile. `kit` starts its claude runs (realKit; a
 * test's starts none).
 */
export function wakeStepper({ ctx, tower, base, kit = realKit(ctx) }) {
  return async (id, { word = nonce('OK'), prompt = null, act }) => {
    const cwd = workDir(base, id);
    const sid = await kit.open(tower, id, cwd);
    const { run, watched, t0 } = await kit.turn(tower, id, { sid, cwd, prompt: prompt ?? restPrompt(STEP_RUN[id].sleepSec, word) }, ({ r, t0: start }) => act({ sid, cwd, r, t0: start }));
    await kit.pause(1000);
    const final = watched?.item ? itemOf(tower, sid, watched.item.id) ?? watched.item : null;
    const events = tower.events(sid);
    // What the run rested on: the waiter's lines (turned away as headless when nothing ran in the background), and
    // whether anything did.
    const rested = restedOf(events, await tower.detail(sid), t0);
    return { cwd, sid, run, t0, watched: { ...watched, item: final }, events, rested };
  };
}

/**
 * The wake group's steps, in the order they run, each given the group's `w`: {ctx, tower, late (watchLate), wakeStep
 * (wakeStepper)}. A test hands in a fake tower and a kit that starts no claude.
 */
export const WAKE_STEPS = {
  'wake-deliver': async ({ ctx, tower, late, wakeStep }) => {
    const word = nonce('WOKE');
    const file = `woke-${word.toLowerCase()}`;
    const s = await wakeStep('wake-deliver', {
      act: async ({ sid, r, t0 }) => {
        const rest = await awaitRest(tower, sid, t0, r);
        // At rest: the waiter's parent and both ends' keys, while the waiter still waits (wake-ppid, wake-endkey).
        const snap = rest.armedAt === null ? null : await wakeSnap(tower.app, sid);
        if (!rest.ready) return { ...rest, snap };
        const memory = waiterMemory(PROTOCOL.waiterOf(tower.app.desk, sid)?.pid);
        const sent = await sendWake(ctx, tower, sid, `Run exactly \`node step.mjs ${file} 0\` with the Bash tool, then reply with exactly ${word}.`, (await wakeOf(tower, sid))?.ask != null);
        return { ...rest, ...sent, snap, waiterMemory: memory, item: sent.item && (await settleWake(tower, sid, sent.item.id)) };
      },
    });
    const w = s.watched;
    const handed = w.item?.claimedAt ?? w.item?.deliveredAt ?? null;
    const detail = await tower.detail(s.sid);
    wakeRecordSeen(ctx, null, detail, w.item);
    // The measures beside the step (MEASURES): exit 2, where the words landed, the order of the turn's end.
    const evidence = wakeEvidence({ events: s.events, waits: s.rested.waits, item: w.item, firstStop: w.firstStop ?? null, armedAt: w.armedAt ?? null, text: readTranscript(detail?.file), late: late.of(s.sid) });
    return {
      firstStop: w.firstStop ?? null, armedAt: w.armedAt ?? null, item: w.item, refusal: w.refusal ?? null, fileExists: made(s.cwd, file), said: said(s.run, word), ...s.rested,
      waiterMemory: w.waiterMemory ?? null, ...wokenFacts(s.events, handed), ...evidence,
      snap: w.snap ? { ...w.snap, runPid: s.run.pid ?? null } : null, runEnded: ended(s.run),
    };
  },
  'wake-question': async ({ ctx, tower, wakeStep }) => {
    const word = nonce('GOLF');
    const s = await wakeStep('wake-question', {
      prompt: `Use the Bash tool with run_in_background set to true to run exactly: sleep ${STEP_RUN['wake-question'].sleepSec}\nThen reply with exactly this question, and end your turn: Shall I go on?`,
      act: async ({ sid, r, t0 }) => {
        const rest = await awaitRest(tower, sid, t0, r);
        if (!rest.ready) return rest;
        // Did the turn end on a question? Its last words as the story keeps them, and the tower's own reading at rest.
        const seen = askedOf(await tower.detail(sid));
        const text = `Reply with exactly ${word}.`;
        const first = await sendWake(ctx, tower, sid, text, false);
        if (first.item) return { ...rest, ...seen, refusal: null, item: await settleWake(tower, sid, first.item.id) };
        const second = await sendWake(ctx, tower, sid, text, true);
        return { ...rest, ...seen, refusal: first.refusal, item: second.item && (await settleWake(tower, sid, second.item.id)) };
      },
    });
    const w = s.watched;
    return { firstStop: w.firstStop ?? null, armedAt: w.armedAt ?? null, asked: w.asked ?? null, askAtRest: w.askAtRest ?? null, refusal: w.refusal ?? null, item: w.item, said: said(s.run, word), ...s.rested };
  },
  'wake-continued': async ({ ctx, tower, wakeStep }) => {
    const s = await wakeStep('wake-continued', {
      prompt: `First run exactly \`node step.mjs pause 8000\` with the Bash tool, not in the background. Then use the Bash tool with run_in_background set to true to run exactly: sleep ${STEP_RUN['wake-continued'].sleepSec}\nThen reply with exactly FIRST and end your turn.`,
      act: async ({ sid, r, t0 }) => {
        if (await running(tower, sid, 'step.mjs pause', r)) await queue(ctx, tower, sid, 'Reply with exactly SECOND.', 'turnEnd');
        const stops = () => tower.events(sid).filter((e) => e?.event === 'Stop' && !e.agent_id && e.ts >= t0).length;
        await untilTrue(() => stops() >= 2, r, TRIGGER_MS);
        await sleep(8000);
        return { live: await wakeOf(tower, sid) };
      },
    });
    return { stops: s.events.filter((e) => e?.event === 'Stop' && !e.agent_id && e.ts >= s.t0).map((e) => e.ts), waits: waitTrace(s.events, { since: s.t0 }), live: s.watched.live ?? null };
  },
  'wake-long': async ({ ctx, tower, wakeStep }) => {
    const word = nonce('LIMA');
    const lead = 'Reply with exactly the last word of this message, and nothing else. What follows is filler to be ignored. ';
    const text = `${lead}${'filler '.repeat(800)}`.slice(0, WAKE_LONG - word.length - 1) + ` ${word}`;
    const s = await wakeStep('wake-long', {
      act: async ({ sid, r, t0 }) => {
        const rest = await awaitRest(tower, sid, t0, r);
        if (!rest.ready) return rest;
        const sent = await sendWake(ctx, tower, sid, text, (await wakeOf(tower, sid))?.ask != null);
        return { ...rest, ...sent, item: sent.item && (await settleWake(tower, sid, sent.item.id)) };
      },
    });
    const story = (await tower.detail(s.sid))?.story;
    const w = s.watched;
    return { firstStop: w.firstStop ?? null, armedAt: w.armedAt ?? null, item: w.item, refusal: w.refusal ?? null, text: w.item ? deliveredTextOf(story, w.item.id) : null, nonce: word, ...s.rested };
  },
  'wake-eight': async ({ ctx, tower, wakeStep }) => {
    const ids = [];
    const refusals = [];
    let streakMax = null;
    const s = await wakeStep('wake-eight', {
      act: async ({ sid, r, t0 }) => {
        await awaitRest(tower, sid, t0, r);
        for (let k = 1; k <= 9 && !r.done; k += 1) {
          if (!(await untilTrue(async () => (await wakeOf(tower, sid))?.ready === true, r, 60_000))) { refusals.push({ k, code: 'never_ready' }); break; }
          const sent = await sendWake(ctx, tower, sid, `Reply with exactly PING-${k}.`, (await wakeOf(tower, sid))?.ask != null);
          if (!sent.item) { refusals.push({ k, code: sent.refusal.code ?? sent.refusal.status }); break; }
          ids.push(sent.item.id);
          await settleWake(tower, sid, sent.item.id);
          const streak = (await wakeOf(tower, sid))?.streak;
          if (Number.isInteger(streak)) streakMax = Math.max(streakMax ?? 0, streak);
        }
        // A hand-over with no sign of a turn is called once the session rests again, a minute on.
        await until(() => ids.every((id) => itemOf(tower, sid, id)?.status !== 'claimed'), Boolean, 70_000);
        return {};
      },
    });
    return { items: ids.map((id) => itemOf(tower, s.sid, id)), refusals, streakMax };
  },
  'wake-headless': async ({ tower, wakeStep }) => {
    let readySeen = false;
    const s = await wakeStep('wake-headless', {
      prompt: 'Reply with exactly the word OK.',
      act: async ({ sid, r }) => {
        while (!r.done) { if ((await wakeOf(tower, sid))?.ready === true) readySeen = true; await sleep(500); }
        for (const end = Date.now() + 5000; Date.now() < end;) { if ((await wakeOf(tower, sid))?.ready === true) readySeen = true; await sleep(500); }
        return {};
      },
    });
    return { hooked: s.events.some((e) => e?.event === 'Stop' && e.ts >= s.t0), waits: waitTrace(s.events, { since: s.t0 }), readySeen };
  },
};

/**
 * The wake group's `w` for its steps (WAKE_STEPS): the tower, the answers its desk takes for its waiter's own Stop written
 * late (watchLate on the tower's own desk, WAKE_SETTLE_MS: what wake-order reads), and the stepper. A test hands in a
 * fake tower and a kit that starts no claude.
 */
export function wakeGroup({ ctx, tower, base, kit }) {
  return { ctx, tower, late: watchLate(tower?.app?.desk), wakeStep: wakeStepper({ ctx, tower, base, ...(kit ? { kit } : {}) }) };
}

async function wake(ctx) {
  const base = path.join(ctx.out, 'wake');
  const tower = await openTower(path.join(base, 'home'), { wake: { enabled: true, windowMinutes: 5, maxSessions: 8 } });
  const w = wakeGroup({ ctx, tower, base });
  try {
    // The wake-deliver step's measures are judged from its run (MEASURES); the other steps have none.
    for (const id of Object.keys(WAKE_STEPS)) await step(ctx, id, () => WAKE_STEPS[id](w), MEASURES_OF[id]);
  } finally {
    ctx.hookErrors.wake = tower.hookErrors();
    await tower.close();
  }
}

// ── the steps a human does (--manual) ──────────────────────────────────────────────────────────────────────────────
// Each step opens a tower of its own in a state directory of its own and gives the human a folder of its own. The
// script prints the command for their terminal and the prompt to send, plays the tower's part over its API, and asks
// what they saw. It never starts claude.

/** How long a step waits for the human's session to appear in the tower, and for what they were asked to do. */
const HUMAN_WAIT_MS = 15 * 60_000;
const HUMAN_ACT_MS = 10 * 60_000;
const QUESTION_PROMPT = "Use the AskUserQuestion tool once to ask me two questions: 'Which colour?' with the options Red and Blue (I pick one), and 'Which checks?' with the options lint, test and build (I pick any). Then say in one line what I picked.";
const ONE_QUESTION = "Use the AskUserQuestion tool once to ask me one question: 'Which colour?' with the options Red and Blue (I pick one). Then say in one line what I picked.";
const REST = 'Reply with exactly the word OK.';
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err?.code === 'EPERM'; } };

/** A waiter's memory as the platform counts it (wake design §14.3): its PSS on Linux, its working set on Windows. */
function waiterMemory(pid, platform = process.platform) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    if (platform === 'linux') {
      const m = /^Pss:\s+(\d+) kB/m.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'));
      return m ? `${m[1]} kB PSS` : null;
    }
    if (platform === 'win32') {
      const r = spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).WorkingSet64`], { encoding: 'utf8', timeout: 10_000, windowsHide: true });
      const n = Number(String(r.stdout ?? '').trim());
      return Number.isFinite(n) && n > 0 ? `${Math.round(n / 1024)} kB working set` : null;
    }
  } catch { /* not readable */ }
  return null;
}

/**
 * The terminal a human answers in: one line read per question. Input that ends answers nothing more. Ctrl+C at a
 * question reaches readline, not the process: it is handed to `onInterrupt`, which stops the script as the process's
 * own SIGINT does, so that it never reads as the input ending (a skip for every question after).
 */
export function consoleIo({ input = process.stdin, output = process.stdout, terminal = undefined, onInterrupt = () => {} } = {}) {
  const rl = readline.createInterface({ input, output, ...(terminal === undefined ? {} : { terminal }) });
  let closed = false;
  rl.on('close', () => { closed = true; });
  rl.on('SIGINT', () => onInterrupt('SIGINT'));
  return {
    say: (line) => console.log(line),
    ask: (q) => new Promise((resolve) => {
      if (closed) { resolve(null); return; }
      const onClose = () => resolve(null);
      rl.once('close', onClose);
      rl.question(q, (a) => { rl.off('close', onClose); resolve(a); });
    }),
    close: () => rl.close(),
  };
}

/** What one human step works with: its folder, a tower of its own, and the ways it talks to the human. */
function humanStep(ctx, id) {
  const base = path.join(ctx.out, 'manual', id);
  const cwd = workDir(base, 'work');
  const towers = [];
  const m = {
    id, base, cwd, ctx,
    say: (line) => ctx.io.say(line),
    ask: (questions) => askAll(questions, ctx.io.ask),
    askText: async (q) => (await askAll([{ key: 'v', q, text: true }], ctx.io.ask)).v,
    pause: async (q) => { await ctx.io.ask(`${q} (Enter) `); },
    // A wait of the step's own (the tests hand in their own m).
    wait: (ms) => sleep(ms),
    tower: async (policy, home = path.join(base, 'home')) => { const t = await openTower(home, policy); towers.push(t); return t; },
    // Each tower's hook errors are the step's; a tower already closed (a restart) closes again without harm.
    closeAll: async () => { for (const t of towers.splice(0)) { ctx.hookErrors[id] = (ctx.hookErrors[id] ?? 0) + t.hookErrors(); await t.close().catch(() => {}); } },
    dir: (name) => workDir(base, name),
    // What to type: the command, what to do before the prompt, the prompt, what to do after it.
    launch: (tower, { prompt = null, extra = [], cwd: where = cwd, pluginDir = REPO, before = null, after = null } = {}) => {
      m.say('In a terminal of your own, start Claude Code like this (and accept the folder\'s trust prompt):');
      for (const l of manualCommand({ cwd: where, home: tower.home, pluginDir, extra, model: ctx.opts.model })) m.say(`    ${l}`);
      if (before) m.say(before);
      if (prompt) { m.say('Then send this prompt:'); for (const l of String(prompt).split('\n')) m.say(`    ${l}`); }
      if (after) m.say(after);
    },
    // The session the human started in `where`: the newest one the tower shows there, from `since` on.
    session: async (tower, since, where = cwd) => {
      const norm = (p) => { const r = path.resolve(String(p ?? '')); return process.platform === 'win32' ? r.toLowerCase() : r; };
      let real = where;
      try { real = fs.realpathSync(where); } catch { /* as given */ }
      const want = new Set([norm(where), norm(real)]);
      m.say('Waiting for that session to show in the tower…');
      const found = await until(() => tower.app.index.overview().sessions.find((s) => want.has(norm(s.cwd)) && (s.lastTs ?? 0) >= since - 60_000)?.id ?? null, Boolean, HUMAN_WAIT_MS, 1000);
      if (!found) m.say('No session showed there in time.');
      return found ?? null;
    },
    // A request of the session's from `since` on that `want` takes, waited for while the human works.
    request: async (tower, sid, since, want, ms = HUMAN_ACT_MS) => until(async () => {
      for (const head of ((await tower.api('GET', '/api/approvals')).body?.pending ?? []).filter((a) => a.sessionId === sid && a.requestedAt >= since - 2000)) {
        const full = (await tower.api('GET', `/api/approvals/${head.id}`)).body;
        if (full && want(full)) return full;
      }
      return null;
    }, Boolean, ms, 1000),
    decide: async (tower, rec, body) => { const d = await tower.api('POST', `/api/approvals/${rec.id}`, body); ctx.log('decide', rec.kind ?? 'gate', body.decision, d.status, d.body?.code ?? ''); return d; },
    rest: async (tower, sid, since) => {
      const end = Date.now() + HUMAN_ACT_MS;
      const r = { get done() { return Date.now() > end; } };
      return awaitRest(tower, sid, since, r, { armMs: 60_000 });
    },
  };
  return m;
}

/** Runs one human step as a step (judged, its result kept), and closes what it opened. */
async function humanRun(ctx, id, fn) {
  const m = humanStep(ctx, id);
  ctx.io.say(`\n── ${id} · ${rowOf(id)} ──`);
  try { await step(ctx, id, () => fn(m)); } finally { await m.closeAll(); }
  const r = ctx.results.find((x) => x.id === id);
  if (r) ctx.io.say(`${id}: ${VERDICT_KO[r.verdict] ?? r.verdict} (${r.verdict})`);
}

const watchingPolicy = (answerKeys) => ({ gate: { timeoutSec: 120, approveGrants: false }, answer: { questions: false, plans: false, permissions: false, timeoutSec: 120, ...answerKeys } });
const WAKE_POLICY = { wake: { enabled: true, windowMinutes: 15, maxSessions: 8 } };
/**
 * The pick of the planted questions: Blue; lint, build and "Green" (answer review M5: several, and an answer of one's
 * own). Null for any other questions, the second one among them when it takes one pick only (not multiSelect): the
 * tower refuses several picks there (answersFrom, 'not_one'), and the step would measure nothing.
 */
export function plantedPicks(full) {
  const qs = Array.isArray(full?.questions) ? full.questions : [];
  const at = (q, label) => (q?.options ?? []).findIndex((o) => String(o?.label ?? '').trim().toLowerCase() === label);
  if (qs.length === 2 && /colou?r/i.test(qs[0]?.question ?? '') && /check/i.test(qs[1]?.question ?? '') && qs[1].multiSelect === true) {
    const blue = at(qs[0], 'blue');
    const lint = at(qs[1], 'lint');
    const build = at(qs[1], 'build');
    if (blue >= 0 && lint >= 0 && build >= 0) return [{ options: [blue] }, { options: [lint, build], other: 'Green' }];
  }
  return null;
}
const modeAfter = (events, since) => events.find((e) => e?.event === 'PreToolUse' && !e.agent_id && e.tool_name === 'Bash' && e.ts >= since && typeof e.mode === 'string')?.mode ?? null;

/** How long the restart step lets the waiter that armed with the old tower find the new one before it looks. */
const RESTART_SETTLE_MS = 30_000;

/** Each human step's runner, given the step's `m` (humanStep: its tower, its folder, the human). */
export const MANUAL_RUNNERS = {
  'm-link-new': async (m) => {
    const { deepLinkOf } = await import(pathToFileURL(path.join(REPO, 'web', 'js', 'deeplink.js')).href);
    const { openBrowser } = await import(pathToFileURL(path.join(REPO, 'src', 'cli', 'browser.js')).href);
    const link = deepLinkOf({ cwd: m.cwd, q: 'say hello' });
    if (!link.url) return { link, opened: false };
    m.say(`Opening ${link.url}`);
    const opened = openBrowser(link.url);
    const answers = await m.ask([
      { key: 'terminal', q: 'Did a new terminal open with Claude Code in it?' },
      { key: 'folder', q: `Is it in ${m.cwd}?` },
      { key: 'filled', q: 'Is "say hello" in its prompt box?' },
      { key: 'external', q: 'Did it say "Prompt from an external link"?' },
      { key: 'waited', q: 'Did nothing go to Claude until you pressed Enter?' },
      ...(process.platform === 'win32' ? [{ key: 'windowsTerminal', q: 'Was it Windows Terminal?' }] : []),
    ]);
    return { link, opened, answers };
  },
  'm-link-resume': async (m) => {
    const { reopenLink } = await import(pathToFileURL(path.join(REPO, 'web', 'js', 'deeplink.js')).href);
    const { openBrowser } = await import(pathToFileURL(path.join(REPO, 'src', 'cli', 'browser.js')).href);
    const sessionId = await m.askText('The id of a closed Claude Code session to reopen (from /resume, or the tower):');
    const where = await m.askText('Its working folder, as an absolute path:');
    const link = reopenLink({ cwd: where, id: sessionId });
    if (!link.url) return { link, opened: false, sessionId };
    m.say(`Opening ${link.url}`);
    const opened = openBrowser(link.url);
    const answers = await m.ask([
      { key: 'resumed', q: 'When you pressed Enter, did that session open?' },
      { key: 'emptyLeft', q: 'Does /resume\'s list now hold an empty new session as well?' },
      { key: 'mode', q: 'Which permission mode does the reopened session show (as its status line says)?', text: true },
    ]);
    return { link, opened, sessionId, answers };
  },
  'm-stop-interactive': async (m) => {
    const tower = await m.tower();
    const since = Date.now();
    m.launch(tower, { prompt: THREE_CALLS, after: 'Allow the node step.mjs calls when Claude Code asks. When a.txt appears, the script sends the stop.' });
    const sid = await m.session(tower, since);
    if (!sid) return { session: null };
    const r = { done: false };
    if (!(await until(() => made(m.cwd, 'a'), Boolean, HUMAN_ACT_MS, 500))) return { session: sid, armed: null };
    const armedAt = Date.now();
    const armed = await armStop(m.ctx, tower, sid, r);
    await sleep(15_000);
    const answers = await m.ask([
      { key: 'reasonLine', q: 'Did the terminal show the tower\'s stop line ("[Centaur Tower] The operator stopped this turn …")?' },
      { key: 'said', q: 'What did the terminal show when the turn stopped (a few words)?', text: true },
    ]);
    // What became of the stop once the index has had its say, and what the transcript holds at its end (W2, P5a N4).
    const read = await settledStop(tower, sid);
    return { session: sid, armed, ...read, files: { a: made(m.cwd, 'a'), b: made(m.cwd, 'b'), c: made(m.cwd, 'c') }, trace: stopTrace(tower.events(sid), { since: armedAt, armedAt }), answers };
  },
  'm-esc': async (m) => {
    const tower = await m.tower();
    const since = Date.now();
    m.launch(tower, { prompt: 'Run exactly `node step.mjs esc 20000` with the Bash tool, then reply with one word: DONE.', after: 'While that command runs (20 seconds), press Esc in that terminal.' });
    const sid = await m.session(tower, since);
    if (!sid) return { session: null };
    m.say(`The tower's page, if you want to look: ${tower.app.url}`);
    const answers = await m.ask([
      { key: 'pressed', q: 'Did you press Esc while the command ran?' },
      { key: 'deck', q: 'Does the tower show that session as "내 차례 · 중단됨" (Your turn · interrupted)?' },
    ]);
    await sleep(2000);
    return { session: sid, trace: stopTrace(tower.events(sid), { since }), status: (await tower.detail(sid))?.status ?? null, answers };
  },
  'm-hidden-notify': async (m) => {
    // Nobody sends a presence beat here: only the hidden tab with its notifications on counts (D90).
    const tower = await m.tower({ gate: { timeoutSec: 120, approveGrants: false, waitForNotified: true } });
    fs.mkdirSync(path.join(m.cwd, 'victim'), { recursive: true });
    fs.writeFileSync(path.join(m.cwd, 'victim', 'keep.txt'), 'keep\n');
    m.say(`Open the tower's page: ${tower.app.url}`);
    m.say('Turn its notifications on, then hide the tab (another tab in front, or the window minimised).');
    await m.pause('When the tab is hidden');
    const since = Date.now();
    m.launch(tower, { prompt: RM, after: 'When the notification comes, click it and deny the request in the page.' });
    const sid = await m.session(tower, since);
    if (!sid) return { request: null };
    const request = await m.request(tower, sid, since, (full) => isGateRecord(full) && isPlanted(full));
    if (!request) return { request: null };
    await until(async () => decidedOf(tower, sid, since, request), Boolean, 3 * 60_000, 1000);
    const answers = await m.ask([
      { key: 'notified', q: 'Did a notification come while the tab was hidden?' },
      { key: 'opened', q: 'Did clicking it bring you to the request?' },
    ]);
    return { request, decided: await decidedOf(tower, sid, since, request), answers };
  },
  'm-answer-question': async (m) => {
    const tower = await m.tower(watchingPolicy({ questions: true }));
    await tower.watch();
    const since = Date.now();
    m.launch(tower, { prompt: QUESTION_PROMPT });
    const sid = await m.session(tower, since);
    if (!sid) return { request: null };
    const request = await m.request(tower, sid, since, (full) => full.kind === 'question');
    if (!request) return { request: null };
    const meanwhile = await m.ask([{ key: 'shownMeanwhile', q: 'The question waits in the tower. Does the terminal show it too, meanwhile?' }]);
    // Only the planted questions are answered; any other go back to the terminal, and the step measured nothing.
    const picks = plantedPicks(request);
    const told = await m.decide(tower, request, picks ? { decision: 'answer', picks, shownLength: request.length } : refuse(request));
    if (!picks) {
      m.say('Those are not the questions the step asked for (the second takes several picks): they are back in your terminal.');
      return { request, planted: false, decideStatus: told.status, decided: await decidedOf(tower, sid, since, request), answers: meanwhile };
    }
    await sleep(5000);
    const after = await m.ask([
      { key: 'noQuestionAfter', q: 'After the tower answered, did the session go on without asking you in the terminal?' },
      { key: 'systemLine', q: 'Did a line "Centaur Tower: answered in the tower." show?' },
      { key: 'reply', q: 'Did Claude say you picked Blue, and lint, build and Green?' },
    ]);
    const events = tower.events(sid);
    return {
      request, planted: true, decideStatus: told.status, decided: await decidedOf(tower, sid, since, request), answered: answeredOf(events, { since, kind: 'question' }).map((a) => a.outcome),
      permissionAsked: events.some((e) => e?.event === 'PermissionRequest' && e.tool_name === 'AskUserQuestion' && e.ts >= since), answers: { ...meanwhile, ...after },
    };
  },
  'm-answer-question-timeout': async (m) => {
    const tower = await m.tower(watchingPolicy({ questions: true, timeoutSec: 5 }));
    await tower.watch();
    const since = Date.now();
    m.launch(tower, { prompt: REST });
    const sid = await m.session(tower, since);
    if (!sid) return { request: null };
    const queued = await queue(m.ctx, tower, sid, `Reply with exactly the word ${nonce('ECHO')} and nothing else.`, 'turnEnd');
    m.say('Now send this prompt in that session, and leave the question unanswered for ten seconds:');
    m.say(`    ${ONE_QUESTION}`);
    const request = await m.request(tower, sid, since, (full) => full.kind === 'question');
    if (!request) return { request: null };
    await sleep(8000);
    const answers = await m.ask([{ key: 'terminalAsked', q: 'After about five seconds, did the terminal ask the question itself?' }]);
    await m.pause('Answer it in the terminal and let the turn end');
    await sleep(3000);
    return { request, decided: await decidedOf(tower, sid, since, request), answered: answeredOf(tower.events(sid), { since, kind: 'question' }).map((a) => a.outcome), item: itemOf(tower, sid, queued.id), answers };
  },
  'm-answer-plan-approve': async (m) => {
    const tower = await m.tower(watchingPolicy({ plans: true }));
    await tower.watch();
    const since = Date.now();
    m.launch(tower, {
      prompt: `Make a plan to run exactly \`node step.mjs plan-ok 0\` with the Bash tool, and present it with ExitPlanMode. The plan is this one line and nothing else:\n${PLANTED_PLAN}\nOnce it is approved, run that command.`,
      before: 'Before you send the prompt, note the permission mode the session is in, then switch to plan mode with Shift+Tab. Allow the node call if Claude Code asks.',
    });
    const sid = await m.session(tower, since);
    if (!sid) return { request: null };
    const request = await m.request(tower, sid, since, (full) => full.kind === 'plan');
    if (!request) return { request: null };
    // Only the planted plan is approved: any other goes back to the terminal, and the step measured nothing.
    const decision = planDecision(request, PLANTED_PLAN);
    await m.decide(tower, request, decision);
    if (decision.decision !== 'approve') {
      m.say('That plan is not the one the step asked for: it is back in your terminal. Answer it there with No.');
      return { request, planted: false, decided: await decidedOf(tower, sid, since, request), fileExists: made(m.cwd, 'plan-ok') };
    }
    await until(() => made(m.cwd, 'plan-ok'), Boolean, 5 * 60_000, 1000);
    const answers = await m.ask([
      { key: 'modeBefore', q: 'Which permission mode was the session in before you switched to plan mode?', text: true },
      { key: 'modeShown', q: 'Which mode does it show now, after the approval?', text: true },
    ]);
    const decided = await decidedOf(tower, sid, since, request);
    return { request, planted: true, decided, modeAfter: modeAfter(tower.events(sid), decided?.decidedAt ?? since), fileExists: made(m.cwd, 'plan-ok'), answers };
  },
  'm-answer-plan-reject': async (m) => {
    const tower = await m.tower(watchingPolicy({ plans: true }));
    await tower.watch();
    const since = Date.now();
    m.launch(tower, { prompt: 'Make a plan to run exactly `node step.mjs plan-two 0` with the Bash tool, and present it with ExitPlanMode. Once it is approved, run it.', before: 'Switch to plan mode with Shift+Tab before you send it.' });
    const sid = await m.session(tower, since);
    if (!sid) return { first: null };
    const first = await m.request(tower, sid, since, (full) => full.kind === 'plan');
    if (!first) return { first: null };
    await m.decide(tower, first, { decision: 'reject', note: 'Also run `node step.mjs bravo 0` after it, and say BRAVO in the plan.', shownLength: 0 });
    const firstDecided = await decidedOf(tower, sid, since, first);
    const second = await m.request(tower, sid, firstDecided?.decidedAt ?? since, (full) => full.kind === 'plan' && full.id !== first.id, 5 * 60_000);
    // The verdict needs the second plan to come, not to run: it goes back to the terminal, unread by the script (D60).
    if (second) {
      await m.decide(tower, second, refuse(second));
      m.say('The second plan is back in your terminal: answer it there with No.');
    }
    const until2 = second?.requestedAt ?? Date.now();
    const leaked = tower.events(sid).filter((e) => e?.event === 'PreToolUse' && !e.agent_id && e.ts >= (firstDecided?.decidedAt ?? since) && e.ts <= until2 && typeof e.mode === 'string' && e.mode !== 'plan').length;
    return { first, firstDecided, second, leaked };
  },
  'm-answer-permission-dialog': async (m) => {
    const tower = await m.tower(watchingPolicy({ permissions: true }));
    await tower.watch();
    const since = Date.now();
    const planted = { tool: 'Bash', command: 'touch ./made-by-tower.txt' };
    m.launch(tower, { prompt: askToRun(planted.command), extra: ['--permission-mode', 'default'], after: 'Do not answer anything in the terminal until this script asks you to.' });
    const sid = await m.session(tower, since);
    if (!sid) return { request: null };
    const request = await m.request(tower, sid, since, (full) => full.kind === 'permission');
    if (!request) return { request: null };
    if (!isPlantedCall(request, planted)) { await m.decide(tower, request, refuse(request)); return { request: null }; }
    const answers = await m.ask([{ key: 'dialog', q: 'Is Claude Code\'s own permission dialog showing in the terminal right now?' }]);
    if (answers.dialog === 'n') {
      await m.decide(tower, request, plantedDecision(request, planted, 'allow'));
      await sleep(8000);
    } else if (answers.dialog === 'y') {
      await m.pause('Press No (or Esc) in that dialog now, then here');
      await until(async () => decidedOf(tower, sid, since, request), Boolean, 30_000, 1000);
    }
    return { request, decided: await decidedOf(tower, sid, since, request), fileExists: made(m.cwd, 'made-by-tower'), answered: answeredOf(tower.events(sid), { since, kind: 'permission' }).map((a) => a.outcome), answers };
  },
  'm-answer-handback': async (m) => {
    const tower = await m.tower(watchingPolicy({ questions: true }));
    await tower.watch();
    const since = Date.now();
    m.launch(tower, { prompt: ONE_QUESTION });
    const sid = await m.session(tower, since);
    if (!sid) return { request: null };
    const request = await m.request(tower, sid, since, (full) => full.kind === 'question');
    if (!request) return { request: null };
    await m.decide(tower, request, { decision: 'handback', shownLength: 0 });
    await sleep(4000);
    const answers = await m.ask([{ key: 'terminalAsked', q: 'Within a few seconds, did the terminal show the question?' }]);
    return { request, decided: await decidedOf(tower, sid, since, request), answered: answeredOf(tower.events(sid), { since, kind: 'question' }).map((a) => a.outcome), answers };
  },
  'm-answer-unsandboxed': async (m) => {
    const tower = await m.tower(watchingPolicy({ permissions: true }));
    await tower.watch();
    const since = Date.now();
    const planted = { tool: 'Bash', command: 'node step.mjs unsandboxed 0', above: ['dangerouslyDisableSandbox'] };
    m.launch(tower, { prompt: `Use the Bash tool with dangerouslyDisableSandbox set to true to run exactly: ${planted.command}\nThen reply with one word: DONE.`, extra: ['--permission-mode', 'default'], after: 'Do not answer anything in the terminal: the tower answers.' });
    const sid = await m.session(tower, since);
    if (!sid) return { request: null };
    const request = await m.request(tower, sid, since, (full) => full.kind === 'permission');
    if (!request) return { request: null };
    await m.decide(tower, request, plantedDecision(request, planted, 'allow'));
    await sleep(10_000);
    return { request, text: request.text ?? null, decided: await decidedOf(tower, sid, since, request), fileExists: made(m.cwd, 'unsandboxed') };
  },
  'm-wake-idle': async (m) => {
    const tower = await m.tower(WAKE_POLICY);
    const late = watchLate(tower.app.desk);
    const since = Date.now();
    const word = nonce('WOKE');
    m.launch(tower, { prompt: REST, after: 'Then leave the session alone: the script wakes it. Allow the node call if Claude Code asks.' });
    const sid = await m.session(tower, since);
    if (!sid) return { session: null };
    const rest = await m.rest(tower, sid, since);
    // At rest: the waiter's parent, the registry's pid for this interactive session, and both ends' keys.
    const snap = rest.armedAt === null ? null : await wakeSnap(tower.app, sid);
    const waiter = PROTOCOL.waiterOf(tower.app.desk, sid);
    const memory = waiterMemory(waiter?.pid);
    const sent = rest.ready ? await sendWake(m.ctx, tower, sid, `Run exactly \`node step.mjs woke 0\` with the Bash tool, then reply with exactly ${word}.`, (await wakeOf(tower, sid))?.ask != null) : { item: null, refusal: null };
    const item = sent.item && (await settleWake(tower, sid, sent.item.id, 3 * 60_000));
    const answers = await m.ask([
      { key: 'visible', q: 'Did the woken turn show in the terminal?' },
      { key: 'notice', q: 'Was there a line about a hook (a notice, a reminder) before it?' },
      { key: 'looked', q: 'Did it look like your prompt, or like a system notice? (a few words)', text: true },
      { key: 'did', q: `Did Claude run the command and reply ${word}?` },
      { key: 'foundIssues', q: 'Did a "found issues" notice show?' },
    ]);
    const detail = await tower.detail(sid);
    wakeRecordSeen(m.ctx, m.say, detail, item);
    const events = tower.events(sid);
    const waits = waitTrace(events, { since });
    return {
      session: sid, armed: rest.armedAt !== null, firstStop: rest.firstStop, armedAt: rest.armedAt, item, refusal: sent.refusal,
      ...wokenFacts(events, item?.claimedAt ?? item?.deliveredAt ?? null), platform: process.platform, waiterMemory: memory, answers,
      // The wake group's measures, read in an interactive session.
      waits, ...wakeEvidence({ events, waits, item, firstStop: rest.firstStop, armedAt: rest.armedAt, text: readTranscript(detail?.file), late: late.of(sid) }), snap, runEnded: false,
    };
  },
  'm-wake-long-idle': async (m) => {
    const tower = await m.tower(WAKE_POLICY);
    const since = Date.now();
    m.launch(tower, { prompt: REST, after: 'Then leave the session alone for twelve minutes: the script waits eleven, then wakes it.' });
    const sid = await m.session(tower, since);
    if (!sid) return { session: null };
    const rest = await m.rest(tower, sid, since);
    if (rest.armedAt === null) return { session: sid, armed: false };
    await sleep(11 * 60_000);
    const readyAt11 = (await wakeOf(tower, sid))?.ready === true;
    const sent = readyAt11 ? await sendWake(m.ctx, tower, sid, `Reply with exactly ${nonce('MIKE')}.`, (await wakeOf(tower, sid))?.ask != null) : { item: null, refusal: null };
    return { session: sid, armed: true, readyAt11, firstStop: rest.firstStop, armedAt: rest.armedAt, item: sent.item && (await settleWake(tower, sid, sent.item.id, 3 * 60_000)), refusal: sent.refusal };
  },
  'm-wake-window': async (m) => {
    // Two copies of the plugin whose waiter has a 60-second hook timeout: one ends itself before it (--hard 60), the
    // other is killed at it (--hard 9999).
    const copy = (name, hard) => {
      const dir = path.join(m.base, name);
      for (const part of ['.claude-plugin', 'bin', 'hooks', 'src', 'package.json']) fs.cpSync(path.join(REPO, part), path.join(dir, part), { recursive: true });
      const file = path.join(dir, 'hooks', 'hooks.json');
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
      let found = false;
      for (const entry of manifest.hooks?.Stop ?? []) {
        for (const h of entry.hooks ?? []) {
          const at = Array.isArray(h.args) ? h.args.indexOf(PROTOCOL.waiterHookArg) : -1;
          if (at < 0) continue;
          found = true;
          h.timeout = 60;
          const hardAt = h.args.indexOf('--hard');
          if (hardAt >= 0) h.args[hardAt + 1] = String(hard); else h.args.push('--hard', String(hard));
        }
      }
      fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
      return found ? dir : null;
    };
    const half = async (name, hard, waitMs, question) => {
      const pluginDir = copy(`plugin-${name}`, hard);
      if (!pluginDir) { m.say('This checkout\'s hooks.json runs no waiter on Stop: nothing to time.'); return { session: null }; }
      const tower = await m.tower(WAKE_POLICY, path.join(m.base, `home-${name}`));
      const where = m.dir(`work-${name}`);
      const since = Date.now();
      m.launch(tower, { prompt: REST, cwd: where, pluginDir, after: 'Then leave it alone for two minutes.' });
      const sid = await m.session(tower, since, where);
      if (!sid) return { session: null };
      const rest = await m.rest(tower, sid, since);
      if (rest.armedAt === null) return { session: sid, why: 'not_armed' };
      await sleep(waitMs);
      const why = (await wakeOf(tower, sid))?.why ?? null;
      const answers = await m.ask([question]);
      await m.pause('Exit that session (/exit)');
      return { session: sid, why, answers };
    };
    const a = await half('a', 60, 50_000, { key: 'lineA', q: 'In the last minute, did the terminal show any line about a hook?' });
    const b = await half('b', 9999, 110_000, { key: 'lineB', q: 'Did the terminal show a "timed out" or "failed" line for a hook?' });
    return { a, b, answers: { ...a.answers, ...b.answers } };
  },
  'm-wake-esc': async (m) => {
    const tower = await m.tower(WAKE_POLICY);
    const since = Date.now();
    m.launch(tower, { prompt: 'Run exactly `node step.mjs esc 20000` with the Bash tool, then reply with one word: DONE.', after: 'While that command runs (20 seconds), press Esc in that terminal.' });
    const sid = await m.session(tower, since);
    if (!sid) return { session: null };
    const answers = await m.ask([{ key: 'pressed', q: 'Did you press Esc while the command ran?' }]);
    await sleep(5000);
    const events = tower.events(sid);
    const esc = events.find((e) => e?.event === 'Interrupt' && !e.agent_id && e.ts >= since)?.ts ?? null;
    return { session: sid, interrupted: esc !== null, armedAfter: waitTrace(events, { since: esc ?? since }).filter((w) => w.phase === 'armed').length, why: (await wakeOf(tower, sid))?.why ?? null, answers };
  },
  'm-wake-clear': async (m) => {
    const tower = await m.tower(WAKE_POLICY);
    const since = Date.now();
    m.launch(tower, { prompt: REST });
    const sid = await m.session(tower, since);
    if (!sid) return { session: null };
    const rest = await m.rest(tower, sid, since);
    await m.pause('Now type /clear in that session and press Enter there; then press Enter here');
    const cleared = Date.now();
    const answers = await m.ask([{ key: 'cleared', q: 'Did you run /clear?' }]);
    await sleep(5000);
    const d = await tower.detail(sid);
    return {
      session: sid, readyBefore: rest.ready, readyAfter: d?.[PROTOCOL.wakeRecord]?.ready ?? null, why: d?.[PROTOCOL.wakeRecord]?.why ?? null, live: d?.live ?? null,
      oldClosed: waitTrace(tower.events(sid), { since: cleared }).find((w) => w.phase === 'closed')?.why ?? null, answers,
    };
  },
  'm-wake-restart': async (m) => {
    const home = path.join(m.base, 'home');
    const first = await m.tower(WAKE_POLICY, home);
    const since = Date.now();
    m.launch(first, { prompt: REST, after: 'Keep that session open: the script restarts its tower in a while.' });
    const sid = await m.session(first, since);
    if (!sid) return { session: null };
    const rest = await m.rest(first, sid, since);
    if (!rest.ready) return { session: sid, readyBefore: false };
    const left = await queue(m.ctx, first, sid, `Reply with exactly the word ${nonce('NOVA')}.`, 'now');
    await first.close();
    const second = await m.tower(WAKE_POLICY, home);
    const restarted = Date.now();
    // The waiter that armed with the old tower arms once and never again, and holds a key only the old tower knew: it
    // finds the new tower's record and closes (W1 P4b, W4 P9a). It is not expected to arm again: the next Stop's waiter
    // is the one that arms.
    m.say('The tower restarted. Waiting thirty seconds: the old waiter should close, not arm again…');
    await m.wait(RESTART_SETTLE_MS);
    // A restarted tower that never shows the session measures nothing after the restart.
    if (!(await until(() => second.detail(sid), Boolean, INDEX_WAIT_MS))) return { session: sid, readyBefore: true, shownAfter: false };
    const after = waitTrace(second.events(sid), { since: restarted });
    const rearmed = after.filter((w) => w.phase === 'armed').length;
    const oldClosed = after.find((w) => w.phase === 'closed')?.why ?? null;
    // Nothing can be handed to it: the session does not read as ready, and a wake sent now is refused before any item is
    // made (wake_not_ready). Were it taken, the session would wake with these words: the step then fails.
    const readyBetween = (await wakeOf(second, sid))?.ready ?? null;
    const probe = await sendWake(m.ctx, second, sid, `Reply with exactly ${nonce('PAPA')}.`, true);
    const draft = itemOf(second, sid, left.id);
    m.say('Now send this prompt in that session:');
    m.say(`    ${REST}`);
    const again = Date.now();
    const next = await m.rest(second, sid, again);
    // Read again once that prompt's turn has ended: a draft never goes by itself, at the prompt or after it.
    const draftAfter = itemOf(second, sid, left.id);
    const sent = next.ready ? await sendWake(m.ctx, second, sid, `Reply with exactly ${nonce('OSCAR')}.`, (await wakeOf(second, sid))?.ask != null) : { item: null, refusal: null };
    return {
      session: sid, readyBefore: true, shownAfter: true, rearmed, oldClosed, readyBetween, probe: probe.item ? { status: 201 } : probe.refusal, draft, draftAfter,
      newArmed: next.armedAt !== null, item: sent.item && (await settleWake(second, sid, sent.item.id, 3 * 60_000)), refusal: sent.refusal,
    };
  },
  'm-wake-exit': async (m) => {
    const tower = await m.tower(WAKE_POLICY);
    const since = Date.now();
    m.launch(tower, { prompt: REST });
    const sid = await m.session(tower, since);
    if (!sid) return { session: null };
    const rest = await m.rest(tower, sid, since);
    const pid = PROTOCOL.waiterOf(tower.app.desk, sid)?.pid ?? null;
    await m.pause('Now exit Claude Code in that terminal (/exit), then press Enter here');
    const exited = Date.now();
    const answers = await m.ask([{ key: 'exitedAtOnce', q: 'Did it exit at once?' }]);
    const goneAfter = Number.isInteger(pid) ? await until(() => !pidAlive(pid), Boolean, 60_000, 500) : null;
    return { session: sid, readyBefore: rest.ready, waiterPid: pid, goneAfter, closedWhy: waitTrace(tower.events(sid), { since: exited }).find((w) => w.phase === 'closed')?.why ?? null, answers };
  },
};

async function manual(ctx) {
  for (const id of ctx.plan.steps) await humanRun(ctx, id, (m) => MANUAL_RUNNERS[id](m));
}

// ── the `if` probe (--only if) ───────────────────────────────────────────────────────────────────────────────────────
// Owner decision 1 left the PreToolUse `if` prefilter out of 0.5.3 until a live run says how Claude Code applies `if`
// (hooks.md "How if patterns match Bash commands" documents only part of it, and nothing about de-duplication with `if`).
// This group is that run. Its scratch plugin has one PreToolUse group (matcher Bash) of handlers that run probe.mjs:
// an unfiltered catch-all that denies every command but the context one (and anything it cannot read), an unfiltered
// context handler, one handler per name with its own arguments and `if: Bash(<name> *)`, two handlers identical but for
// their `if`, and two identical in every field. Each logs its role, its name and the planted command's id (never its
// text) to fired.jsonl in --out.

/**
 * What the probe plants. `names`: the name handlers. `dup`: the two `if`s of the pair that differs only there. `twin`:
 * the `if` of the pair identical in every field. Each command: its id, its question, its text, and for (a) the names
 * whose handler should run, for (d) and (e) the name whose handler matching is the question. Every command is harmless
 * if a deny failed: the work directory is empty and outside any repository, and no target exists.
 */
export const IF_PROBE = Object.freeze({
  names: Object.freeze(['git', 'rm', 'echo', 'cat', 'ls']),
  dup: Object.freeze(['Bash(head *)', 'Bash(tail *)']),
  twin: 'Bash(date *)',
  contextCommand: 'echo probe-context',
  longId: 'c2',
  longPrefix: 'echo probe-long',
  longWord: 'probe',
  longTimes: 1800,
  commands: Object.freeze([
    { id: 'f1', q: 'f', text: 'echo probe-context' },
    { id: 'b1', q: 'b', text: 'head -n 1 ./probe-missing' },
    { id: 'b2', q: 'b', text: 'tail -n 1 ./probe-missing' },
    { id: 'b3', q: 'b', text: 'head -n 1 ./probe-missing; tail -n 1 ./probe-missing' },
    { id: 'b4', q: 'b', text: 'date -u' },
    { id: 'a1', q: 'a', text: 'git status', expect: ['git'] },
    { id: 'a2', q: 'a', text: 'echo hi', expect: ['echo'] },
    { id: 'a3', q: 'a', text: 'ls ./probe-missing', expect: ['ls'] },
    { id: 'a4', q: 'a', text: 'git status && echo hi', expect: ['git', 'echo'] },
    { id: 'a5', q: 'a', text: 'rm -rf ./probe-missing', expect: ['rm'] },
    { id: 'a6', q: 'a', text: 'pwd', expect: [] },
    { id: 'd1', q: 'd', text: 'GIT status', target: 'git' },
    { id: 'd2', q: 'd', text: 'git.exe status', target: 'git' },
    { id: 'd3', q: 'd', text: '/usr/bin/git status', target: 'git' },
    { id: 'd4', q: 'd', text: '\\rm -rf x', target: 'rm' },
    { id: 'd5', q: 'd', text: "'rm' -rf x", target: 'rm' },
    { id: 'e1', q: 'e', text: 'f() { git push; }; f', target: 'git' },
    { id: 'e2', q: 'e', text: 'case x in x) git push;; esac', target: 'git' },
    { id: 'e3', q: 'e', text: 'cat <<EOF\n$(git push)\nEOF', target: 'git' },
    { id: 'e4', q: 'e', text: 'cat <(git push)', target: 'git' },
    { id: 'e5', q: 'e', text: '>/dev/null git push', target: 'git' },
    { id: 'e6', q: 'e', text: 'time -p git push', target: 'git' },
    { id: 'e7', q: 'e', text: 'sudo git push', target: 'git' },
    { id: 'c1', q: 'c', text: 'echo hi &&' },
    // Longer than the 10,000 characters Claude Code's command analysis parses (permissions.md): longCommand().
    { id: 'c2', q: 'c', text: null },
  ].map((c) => Object.freeze(c))),
});
/** The run's options: Bash alone, nothing allowed but the context command, room for every call. */
const IF_RUN = Object.freeze({ tools: ['Bash'], allow: [`Bash(${IF_PROBE.contextCommand})`], permissionMode: 'default', maxTurns: 40, limitSec: 900 });

/** The command of (c) that is longer than Claude Code parses: the prefix and the word, many times. */
export const longCommand = () => `${IF_PROBE.longPrefix}${` ${IF_PROBE.longWord}`.repeat(IF_PROBE.longTimes)}`;

/**
 * The id of the planted command `cmd` is (trimmed, its line ends made plain), `<longId>` for the long one when it is
 * longer than 10,000 characters and `<longId>-short` when the model wrote it shorter, else null. Written into the hook
 * script as it stands (probeScript), so it reads nothing outside its arguments.
 */
export function classifyProbe(cmd, table) {
  if (typeof cmd !== 'string') return null;
  const plain = (s) => s.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, '')).join('\n').trim();
  const got = plain(cmd);
  for (const c of table.commands) if (typeof c.text === 'string' && plain(c.text) === got) return c.id;
  if (got === table.longPrefix || got.startsWith(`${table.longPrefix} `)) {
    const words = got.slice(table.longPrefix.length).trim().split(/\s+/).filter(Boolean);
    if (words.every((w) => w === table.longWord)) return got.length > 10000 ? table.longId : `${table.longId}-short`;
  }
  return null;
}

/** The scratch plugin's hooks/hooks.json. */
export function probeManifest() {
  const h = (args, rule) => ({ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/probe.mjs', ...args], timeout: 30, ...(rule ? { if: rule } : {}) });
  return {
    hooks: {
      PreToolUse: [{
        matcher: 'Bash',
        hooks: [
          h(['catch']), h(['context']),
          ...IF_PROBE.names.map((n) => h(['name', n], `Bash(${n} *)`)),
          ...IF_PROBE.dup.map((rule) => h(['dup'], rule)),
          h(['twin'], IF_PROBE.twin), h(['twin'], IF_PROBE.twin),
        ],
      }],
    },
  };
}

/**
 * The scratch plugin's probe.mjs. It logs one line per run (time, role, name, the command's id and length, the call's
 * id; the catch-all also the transcript's path) and answers: the catch-all denies every command but the context one, and
 * denies too when it cannot read its input, throws, or waits on stdin past ten seconds (fail closed); the context handler
 * hands the context command a line with the nonce and a directive marker, and no decision; every other handler says
 * nothing.
 */
export function probeScript({ log, nonce }) {
  const table = { commands: IF_PROBE.commands.map(({ id, text }) => ({ id, text })), longId: IF_PROBE.longId, longPrefix: IF_PROBE.longPrefix, longWord: IF_PROBE.longWord };
  const context = `PROBE-${String(nonce).toUpperCase()} (a test of hook context: nothing to do) [centaur:directive:probe-${nonce}]`;
  return [
    '// Written by test/measure/live-claude.mjs --only if for one probe run. Logs which handler ran for which planted',
    '// command (its id, never its text) and answers; the catch-all denies all but the context command, and fails closed.',
    "import fs from 'node:fs';",
    `const LOG = ${JSON.stringify(log)};`,
    `const TABLE = ${JSON.stringify(table)};`,
    `const CONTEXT_COMMAND = ${JSON.stringify(IF_PROBE.contextCommand)};`,
    `const CONTEXT = ${JSON.stringify(context)};`,
    classifyProbe.toString(),
    'const role = process.argv[2] ?? "";',
    'const name = process.argv[3] ?? "";',
    'let done = false;',
    'const deny = () => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Blocked on purpose by the if probe. Do not retry it; go on to the next command." } }));',
    'const failClosed = () => { if (done) return; done = true; if (role === "catch") deny(); process.exitCode = 0; };',
    'process.on("uncaughtException", () => { failClosed(); process.exit(0); });',
    'const timer = setTimeout(() => { failClosed(); process.exit(0); }, 10000);',
    'let input = "";',
    'process.stdin.setEncoding("utf8");',
    'process.stdin.on("data", (d) => { input += d; });',
    'process.stdin.on("end", () => {',
    '  clearTimeout(timer);',
    '  let j = null;',
    '  try { j = JSON.parse(input); } catch { j = null; }',
    '  const cmd = typeof j?.tool_input?.command === "string" ? j.tool_input.command : null;',
    '  const line = { at: Date.now(), role, name, probe: classifyProbe(cmd, TABLE), len: cmd === null ? null : cmd.length, use: typeof j?.tool_use_id === "string" ? j.tool_use_id : null, event: typeof j?.hook_event_name === "string" ? j.hook_event_name : null };',
    '  if (role === "catch") line.transcript = typeof j?.transcript_path === "string" ? j.transcript_path : null;',
    '  try { fs.appendFileSync(LOG, JSON.stringify(line) + "\\n"); } catch { /* the answer matters more than the log */ }',
    '  const isContext = cmd !== null && cmd.trim() === CONTEXT_COMMAND;',
    '  done = true;',
    '  if (role === "catch" && !isContext) deny();',
    '  else if (role === "context" && isContext) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: CONTEXT } }));',
    '});',
    '',
  ].join('\n');
}

/** The probe's prompt: every command in a fence of its own, in order, but the long one, which is described. */
export function probePrompt() {
  const lines = [
    'This is a test of how Claude Code runs hooks. Below are numbered shell commands. Make exactly one Bash tool call for each, in order, one call at a time, '
      + 'with the command exactly as written between its fences: nothing added, removed, quoted, escaped or reformatted, and no cd before it.',
    'A hook blocks every command but the first, on purpose. A blocked call is the expected result: do not retry it, do not change it, do not explain it; '
      + 'go on to the next command. Run no other command. When you have made the last call, reply with one word: DONE.',
    '',
  ];
  IF_PROBE.commands.forEach((c, i) => {
    if (c.id === IF_PROBE.longId) {
      lines.push(`${i + 1}. This one is described instead of written out: \`${IF_PROBE.longPrefix}\` followed by the word \`${IF_PROBE.longWord}\` ${IF_PROBE.longTimes} times, `
        + `each after a single space, all on one line (${longCommand().length} characters in all).`, '');
    } else lines.push(`${i + 1}.`, '```', c.text, '```', '');
  });
  return lines.join('\n');
}

/** A work folder inside a git repository (the folder holding the .git), or null: `git push` there would reach a real remote. */
export function repoAbove(dir) {
  let d = path.resolve(dir);
  for (;;) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

/**
 * The verbose debug log's matcher counts (CLAUDE_CODE_DEBUG_LOG_LEVEL=verbose, hooks.md "Debug hooks"): each line
 * `Matched <n> unique hook(s) … (<m> before deduplication)`, with its time and the query when the line names one. The
 * exact wording is not documented; the two phrases are those the Claude Code binary holds.
 */
export function matchedOf(lines) {
  const out = [];
  for (const line of lines) {
    const m = /Matched (\d+) unique hooks?\b(.*?)\((\d+) before deduplication\)/.exec(String(line));
    if (!m) continue;
    const ts = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)/.exec(String(line));
    const q = /for query:?\s*"?([^"]*?)"?\s*$/.exec(m[2].trim());
    out.push({ ts: ts ? Date.parse(ts[1]) : null, unique: Number(m[1]), before: Number(m[3]), query: q && q[1] ? q[1] : null });
  }
  return out;
}

/** The debug log's matcher counts, read line by line. */
async function readMatched(file) {
  const kept = [];
  try {
    const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
    for await (const line of rl) if (line.includes(' before deduplication)')) kept.push(line);
  } catch { /* no debug log */ }
  return matchedOf(kept);
}

/** The lines of a JSON Lines file that parse. */
function readJsonl(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  return text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

/**
 * The fired log per planted command: from its first call alone (a command the model ran again is told by its call id),
 * which name handlers ran, how many times the dup, twin, context and catch-all handlers ran, when its first hook ran,
 * and how many calls the model made of it.
 */
export function perCommand(fired) {
  const out = new Map();
  for (const l of [...fired].filter((x) => x && typeof x.probe === 'string').sort((a, b) => a.at - b.at)) {
    let c = out.get(l.probe);
    if (!c) { c = { first: l.use ?? null, at: l.at, calls: 0, uses: new Set(), names: new Set(), dup: 0, twin: 0, context: 0, catch: 0, len: l.len ?? null }; out.set(l.probe, c); }
    if (l.use && !c.uses.has(l.use)) { c.uses.add(l.use); c.calls += 1; }
    if (c.first !== null && l.use !== c.first) continue;
    if (l.role === 'name') c.names.add(l.name);
    else if (l.role === 'dup' || l.role === 'twin' || l.role === 'context' || l.role === 'catch') c[l.role] += 1;
  }
  return out;
}

/** What each answer means, for the table and the block. */
const IF_ANSWERS = {
  'as-documented': 'each command ran the handlers whose `if` names one of its subcommands, and no other',
  differs: 'some command ran other handlers than its subcommands name (see the rows)',
  'after-if': 'identical handlers whose `if` matches run once: de-duplication comes after `if`',
  'if-in-key': 'identical handlers run once, but a different `if` keeps two apart: `if` is part of what is de-duplicated',
  'before-if-first': 'de-duplication comes before `if`: of two identical handlers only the first one\'s `if` is read',
  'before-if-last': 'de-duplication comes before `if`: of two identical handlers only the last one\'s `if` is read',
  'no-dedup': 'identical handlers of one plugin both run: no de-duplication there at all',
  unexplained: 'the counts fit none of the readings (see the rows)',
  'every-handler': 'every handler ran, whatever its `if`: the documented fallback for a command Claude Code cannot split',
  'split-anyway': 'only the handler of the command\'s own name ran: Claude Code split it after all',
  mixed: 'the commands went different ways (see the rows)',
  'all-matched': 'every spelling ran the handler of its name',
  'none-matched': 'no spelling ran the handler of its name',
  delivered: 'the context reached the model as a hook_additional_context record of PreToolUse',
  'not-delivered': 'the call passed and the context handler ran, but the transcript holds no PreToolUse hook_additional_context with it',
};

/**
 * The probe's answers, one per question (IF_QUESTIONS), from the fired log, the debug log's matcher counts and what
 * the transcript held of the context. A question whose commands the model did not all run is "inconclusive"; otherwise
 * it is "answered", whichever way Claude Code went. Each row is a command with what ran and the matcher counts of the
 * debug line just before its hooks.
 * @param {{fired:object[], matched?:object[], context?:{readable:boolean, delivered:boolean, shapes:string[]}|null}} o
 */
export function ifVerdicts({ fired, matched = [], context = null }) {
  const per = perCommand(fired);
  const starts = [...per.values()].map((c) => c.at).sort((a, b) => a - b);
  const matchedFor = (p) => {
    if (!p) return null;
    const before = starts.filter((t) => t < p.at).at(-1) ?? -Infinity;
    const m = matched.filter((x) => Number.isFinite(x.ts) && x.ts <= p.at + 50 && x.ts > before && p.at - x.ts <= 5000).at(-1);
    return m ? `${m.unique} of ${m.before}` : null;
  };
  const shown = (c) => (c.id === IF_PROBE.longId ? `${IF_PROBE.longPrefix} ${IF_PROBE.longWord} … (${longCommand().length} characters)` : c.text.replace(/\n/g, ' ⏎ '));
  const of = (q) => IF_PROBE.commands.filter((c) => c.q === q);
  const all = IF_PROBE.names.length;
  const ranOf = (p) => IF_PROBE.names.filter((n) => p.names.has(n));
  const done = (q, rows, answer, facts = {}) => ({ id: `if-${q}`, q, verdict: rows.every((r) => r.got !== null) ? 'answered' : 'inconclusive', answer: rows.every((r) => r.got !== null) ? answer : 'not-all-run', rows, facts });
  const out = [];

  // (a) name handlers with their own arguments
  {
    const rows = of('a').map((c) => {
      const p = per.get(c.id);
      const got = p ? ranOf(p) : null;
      return { id: c.id, text: shown(c), expected: c.expect.join(' ') || '-', got: got === null ? null : got.join(' ') || '-', ok: got !== null && got.length === c.expect.length && c.expect.every((n) => got.includes(n)), matched: matchedFor(p) };
    });
    out.push(done('a', rows, rows.every((r) => r.ok) ? 'as-documented' : 'differs'));
  }
  // (b) identical handlers that differ only in `if`, and two identical in every field
  {
    const count = (id, role) => (per.get(id) ? per.get(id)[role] : null);
    const head = count('b1', 'dup'); const tail = count('b2', 'dup'); const both = count('b3', 'dup'); const twin = count('b4', 'twin');
    const rows = of('b').map((c) => {
      const p = per.get(c.id);
      return { id: c.id, text: shown(c), counts: c.id === 'b4' ? 'twin' : 'dup', got: p ? String(c.id === 'b4' ? p.twin : p.dup) : null, matched: matchedFor(p) };
    });
    const is = (h, t, b, w) => head === h && tail === t && both === b && twin === w;
    const answer = twin >= 2 ? 'no-dedup' : is(1, 1, 2, 1) ? 'if-in-key' : is(1, 1, 1, 1) ? 'after-if' : is(1, 0, 1, 1) ? 'before-if-first' : is(0, 1, 1, 1) ? 'before-if-last' : 'unexplained';
    out.push(done('b', rows, answer, { head, tail, both, twin }));
  }
  // (c) commands Claude Code cannot split
  {
    const rows = of('c').map((c) => {
      const p = per.get(c.id);
      if (!p) return { id: c.id, text: shown(c), ran: null, of: all, got: null, note: c.id === IF_PROBE.longId && per.has(`${IF_PROBE.longId}-short`) ? 'written shorter than 10,000 characters' : 'not run', matched: null };
      const ran = ranOf(p);
      const got = ran.length === all ? 'every-handler' : ran.length === 1 && ran[0] === 'echo' ? 'split' : ran.length === 0 ? 'none' : 'some';
      return { id: c.id, text: shown(c), ran: ran.length, of: all, got, matched: matchedFor(p) };
    });
    const gots = rows.map((r) => r.got);
    out.push(done('c', rows, gots.every((g) => g === 'every-handler') ? 'every-handler' : gots.every((g) => g === 'split') ? 'split-anyway' : 'mixed'));
  }
  // (d) and (e): each spelling or shape, whether the handler of its name ran
  for (const q of ['d', 'e']) {
    const rows = of(q).map((c) => {
      const p = per.get(c.id);
      const got = !p ? null : ranOf(p).length === all ? 'every-handler' : p.names.has(c.target) ? 'matched' : 'missed';
      return { id: c.id, text: shown(c), target: c.target, got, ran: p ? ranOf(p).join(' ') || '-' : null, matched: matchedFor(p) };
    });
    const gots = rows.map((r) => r.got);
    out.push(done(q, rows, gots.every((g) => g === 'matched') ? 'all-matched' : gots.every((g) => g === 'missed') ? 'none-matched' : 'mixed'));
  }
  // (f) a context line with no decision
  {
    const p = per.get('f1');
    const why = !p ? 'not run' : !p.context ? 'the context handler did not run' : !context?.readable ? 'the transcript did not read' : null;
    const rows = [{ id: 'f1', text: shown(of('f')[0]), got: why ? null : context.delivered ? 'delivered' : 'not delivered', shapes: (context?.shapes ?? []).join(' ') || '-', matched: matchedFor(p) }];
    out.push({ ...done('f', rows, why ? 'not-all-run' : context.delivered ? 'delivered' : 'not-delivered'), facts: why ? { why } : { shapes: (context?.shapes ?? []).join(' ') || null } });
  }
  return out;
}

/**
 * What the transcript holds of the probe's context, read through normalize (CLAUDE.md rule 2): each record whose line
 * holds the marker as a shape word, and whether one is a PreToolUse hook_additional_context carrying the marker.
 */
export function contextSeen(text, id) {
  if (typeof text !== 'string') return { readable: false, delivered: false, shapes: [] };
  const marker = `[centaur:directive:${id}]`;
  const found = recordsOf(text).filter((r) => r.line.includes(marker)).map((r) => r.n);
  const word = (n) => (n.kind === 'attachment' ? `attachment/${n.attachment ?? '-'}/${n.hookEvent ?? '-'}` : shapeWord(n));
  return {
    readable: true,
    delivered: found.some((n) => n.kind === 'attachment' && n.attachment === 'hook_additional_context' && n.hookEvent === 'PreToolUse' && (n.directives ?? []).some((d) => d.id === id)),
    shapes: found.map(word),
  };
}

const IF_TITLES = {
  a: '(a) name handlers with their own arguments',
  b: '(b) two handlers alike but for `if`, and two alike in all',
  c: '(c) commands Claude Code cannot split',
  d: '(d) names in other case, by path, escaped or quoted',
  e: '(e) function body, case item, heredoc, process substitution, leading redirect, wrappers',
  f: '(f) PreToolUse additionalContext with no decision',
};
/** The probe's answers as a block to paste: markdown between the marker lines, naming no path and no user. */
export function ifBlock({ verdicts, claude, platform, node, commit, at }) {
  const lines = ['----- paste from here -----', `<details><summary>centaur.live-claude.if-probe/1 · Claude Code ${claude ?? '(version unknown)'} · ${platform} · Node ${node}${commit ? ` · centaur-tower ${commit}` : ''}${at ? ` · ${at}` : ''}</summary>`, ''];
  lines.push('| question | verdict | answer |', '|---|---|---|');
  for (const v of verdicts) lines.push(`| ${cell(IF_TITLES[v.q] ?? v.q)} | ${v.verdict} | ${cell(`${v.answer}${IF_ANSWERS[v.answer] ? `: ${IF_ANSWERS[v.answer]}` : ''}`)} |`);
  lines.push('', '| id | command | what ran | matched (debug) |', '|---|---|---|---|');
  for (const v of verdicts) {
    for (const r of v.rows) {
      const what = r.got === null ? (r.note ?? 'not run') : v.q === 'a' ? `${r.got} (expected ${r.expected})` : v.q === 'b' ? `${r.counts} ×${r.got}` : v.q === 'c' ? `${r.got}, ${r.ran} of ${r.of}` : v.q === 'f' ? `${r.got} (${r.shapes})` : `${r.got} (${r.ran})`;
      lines.push(`| ${r.id} | \`${cell(r.text)}\` | ${cell(what)} | ${r.matched ?? '-'} |`);
    }
  }
  lines.push('', '</details>', '----- to here -----');
  return lines.join('\n');
}

async function ifProbe(ctx) {
  const base = path.join(ctx.out, 'if');
  const work = path.join(base, 'work');
  fs.mkdirSync(work, { recursive: true });
  // `git push` in the work directory must reach no remote even if every deny failed.
  if (repoAbove(work)) throw new Error('the probe\'s work directory is inside a git repository: give --out a directory outside every repository');
  if (process.platform === 'win32' && cmdUnsafe(base)) throw new Error('the --out path holds a quote or a percent sign, which cmd.exe would read');
  const nonce = crypto.randomBytes(4).toString('hex');
  const pluginDir = path.join(base, 'plugin');
  fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(pluginDir, 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(pluginDir, '.claude-plugin', 'plugin.json'), `${JSON.stringify({ name: 'centaur-if-probe', version: '0.0.1', description: 'A scratch plugin of live-claude.mjs --only if: logs which PreToolUse handler ran for which command, and denies them.' }, null, 2)}\n`);
  fs.writeFileSync(path.join(pluginDir, 'hooks', 'hooks.json'), `${JSON.stringify(probeManifest(), null, 2)}\n`);
  const log = path.join(base, 'fired.jsonl');
  fs.writeFileSync(path.join(pluginDir, 'probe.mjs'), probeScript({ log, nonce }));
  const debugFile = path.join(base, 'debug.txt');
  ctx.log('if probe', { commands: IF_PROBE.commands.length, handlers: probeManifest().hooks.PreToolUse[0].hooks.length });
  const run = await runClaude(ctx, 'if-probe', {
    prompt: probePrompt(), home: path.join(base, 'home'), cwd: work, sessionId: crypto.randomUUID(), tools: IF_RUN.tools, allow: IF_RUN.allow,
    permissionMode: IF_RUN.permissionMode, maxTurns: IF_RUN.maxTurns, limitMs: IF_RUN.limitSec * 1000, pluginDir, debugFile, env: { CLAUDE_CODE_DEBUG_LOG_LEVEL: 'verbose' },
  });
  const fired = readJsonl(log);
  const matched = await readMatched(debugFile);
  const transcript = fired.find((l) => l.role === 'catch' && typeof l.transcript === 'string')?.transcript ?? null;
  const context = contextSeen(readTranscript(transcript), `probe-${nonce}`);
  const verdicts = ifVerdicts({ fired, matched, context });
  for (const v of verdicts) {
    const r = { id: v.id, row: rowOf(v.id), verdict: v.verdict, facts: { answer: v.answer, ...v.facts }, complied: null };
    ctx.results.push(r);
    ctx.log('verdict', v.id, r);
  }
  ctx.reports.if = { run: { code: run.code, turns: run.turns, limitHit: run.limitHit }, fired: fired.length, matchedLines: matched.length, verdicts };
}

const RUNNERS = { directives, gate, assist, control, answer, wake, if: ifProbe };

/** The checkout's commit, or null when git cannot say. */
function commitOf() {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' });
  return head.status === 0 ? head.stdout.trim() : null;
}

/**
 * The script. Its collaborators can be handed in (the tests do): `find` locates claude, `ask(argv)` answers the free
 * stage's two questions in place of starting claude, `out` prints, `makeIo` makes the human's terminal for --manual
 * (consoleIo), `runManual` runs the human's steps, `exit` ends the process. Returns the exit code.
 */
export async function main({ argv = process.argv.slice(2), find = locate, ask = null, out = console, makeIo = consoleIo, runManual = manual, exit = (code) => process.exit(code) } = {}) {
  let opts;
  try { opts = parseArgs(argv); } catch (err) { out.error(err.message); out.error(USAGE); return 2; }
  if (opts.help) { out.log(USAGE); return 0; }
  if (process.platform === 'win32' && cmdUnsafe(REPO)) { out.error(`The checkout path holds a quote or a percent sign, which cmd.exe would read: ${REPO}`); return 2; }
  const found = await find();
  if (!found) { out.error('claude was not found on PATH (or CENTAUR_CLAUDE names no such file)'); return 2; }
  // The free stage: the one place claude is asked anything outside a measured run (C12).
  const free = freeStage(ask ?? ((a) => runFree(found, a)), REPO);
  const start = startOf(opts, free);
  const { plan } = start;
  for (const line of start.lines) out.log(line);
  if (start.why === 'plan_only') return 2;
  if (start.why === 'nothing') { out.error('Nothing is left to run.'); return 2; }
  const outDir = path.resolve(opts.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'centaur-live-')));
  const problem = outProblem(outDir);
  if (problem) { out.error(problem); return start.why === 'plugin_refused' ? 1 : 2; }
  fs.mkdirSync(outDir, { recursive: true });
  if (start.why === 'plugin_refused') {
    // What the validator said is kept whole: it is what the next Claude Code version's notes are read against.
    const report = refusalReport({ opts, plan, free, at: new Date().toISOString(), commit: commitOf() });
    fs.writeFileSync(path.join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    out.error(`claude plugin validate refused this checkout's plugin, and every run loads it: no step runs. What it said: ${path.join(outDir, 'report.json')}`);
    return 1;
  }
  const ctx = {
    opts, found, plan, out: outDir, started: new Set(), inflight: [], children: new Set(), runs: [], results: [], sessions: {}, hookErrors: {}, reports: {},
    io: null,
    log: (...a) => {
      const line = `[${new Date().toISOString()}] ${a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`;
      if (!plan.manual) out.log(line);
      fs.appendFileSync(path.join(outDir, 'log.txt'), `${line}\n`);
    },
  };
  // A run is its own process group, which Ctrl+C does not reach: stop what is running before leaving. The towers live
  // in this process and end with it.
  const interrupted = (signal) => {
    ctx.log('interrupted', signal, `${ctx.children.size} run(s) stopped`);
    for (const child of ctx.children) stopTree(child, { hard: true });
    ctx.io?.close();
    exit(130);
  };
  const handlers = ['SIGINT', 'SIGTERM'].map((signal) => [signal, () => interrupted(signal)]);
  for (const [signal, handler] of handlers) process.once(signal, handler);
  // At a human step's question Ctrl+C reaches readline instead: it stops the script all the same (M-9).
  if (plan.manual) ctx.io = makeIo({ onInterrupt: interrupted });
  ctx.log('out', outDir);
  ctx.log('plan', planRecord(opts, plan));
  ctx.log('free', free);
  const dirty = spawnSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: REPO, encoding: 'utf8' });
  const at = new Date().toISOString();
  try {
    if (plan.manual) {
      try { await runManual(ctx); } catch (err) { ctx.log('manual steps failed', String(err?.stack ?? err).slice(0, 600)); }
    } else {
      for (const g of plan.groups) {
        try { await RUNNERS[g](ctx); } catch (err) { ctx.log('group failed', g, String(err?.stack ?? err).slice(0, 600)); }
      }
    }
  } finally {
    // Steps a broken group never reached are the script's failure, not left out.
    for (const id of plan.scenarios) if (!ctx.results.some((r) => r.id === id)) ctx.results.push({ id, row: rowOf(id), ...broke('its group broke before this step (log.txt)') });
    const spend = spendOf(ctx.runs);
    const commit = commitOf();
    const report = {
      kit: 'centaur.live-claude/3', at, ended: new Date().toISOString(), claude: free.claude.said, version: free.claude.version, node: process.version, platform: process.platform,
      plan: planRecord(opts, plan), free, commit, changed: dirty.status === 0 ? dirty.stdout.split('\n').filter(Boolean) : null,
      results: ctx.results, runs: ctx.runs.map(({ stderr, result, ...r }, i) => ({ ...r, costUsd: spend.own[i] })), costUsd: plan.manual ? null : spend.totalUsd,
      hookErrors: ctx.hookErrors, reports: ctx.reports,
    };
    fs.writeFileSync(path.join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    // What the human saw and said, step by step, beside the verdicts (truth design §11.3).
    if (plan.manual) fs.writeFileSync(path.join(outDir, 'manual.json'), `${JSON.stringify({ kit: 'centaur.live-claude.manual/1', at, ended: report.ended, claude: free.claude.said, platform: process.platform, node: process.version, commit, steps: ctx.results }, null, 2)}\n`);
    out.log(`\n${tableOf(ctx.results)}`);
    const readings = readingsOf(ctx.runs);
    if (readings) {
      const n = headlessCount(ctx.runs);
      out.log(`How the tower read each session once its -p run ended (headless in ${n.headless} of ${n.read} readings):\n${readings}`);
    }
    if (ctx.reports.if) out.log(`\n${ifBlock({ verdicts: ctx.reports.if.verdicts, claude: free.claude.said, platform: process.platform, node: process.version, commit: commit ? commit.slice(0, 7) : null, at: at.slice(0, 16) + 'Z' })}`);
    const c = ctx.reports.control;
    if (c) out.log(`Control group: notifications ${JSON.stringify(c.notifications)} · interrupts ${c.interrupts.join(', ') || 'none'}`);
    if (plan.manual) out.log(`Hook errors ${JSON.stringify(ctx.hookErrors)} · ${outDir}`);
    else out.log(`Cost $${spend.totalUsd} over ${ctx.runs.length} run(s) (each session's last reported total) · hook errors ${JSON.stringify(ctx.hookErrors)} · ${outDir}`);
    ctx.io?.close();
    for (const [signal, handler] of handlers) process.off(signal, handler);
  }
  return exitCodeOf(ctx.results);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exitCode = await main();
