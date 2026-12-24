// A believable fleet for `centaur demo`: ten sessions across eight projects (one also in a worktree), one in every state the
// tower distinguishes. All content is invented.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FakeSession, encodeCwd, writeTree } from './fabricate.js';
import { wakeText } from '../core/wake.js';

const MIN = 60_000;
const id = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;
const S = (n, cwd, extra = {}) => new FakeSession({ id: id(n), cwd, start: 0, ...extra });

function explore(s, dir, names, gap = 2500) {
  for (const n of names) s.tool('Read', { file_path: `${dir}/${n}` }, { text: `// ${n}`, ms: gap });
  return s;
}

/**
 * A background agent hands its result back to its session: its own SubagentHandback call, in its transcript, and then the
 * message that opens the session's next turn and names that call (GROUND-TRUTH §2). The input of the call is not measured.
 * @param {FakeSession} s @param {FakeSession} sub the agent, as its build was given it @param {string} text
 */
function handBack(s, sub, text) {
  sub.clock = s.clock - 2000;      // answered before the message comes
  sub.tool('SubagentHandback', { report: text }, { text: 'ok' });
  return s.wake('peer', { handback: true, from: sub.agentId, toolUseId: sub.openedLast, text });
}

const PLAN = [
  '# 가맹점 정산 내보내기 계획',
  '',
  '## 목표',
  '- 가맹점이 일 정산 내역을 CSV와 엑셀로 내려받게 한다. 한 달치(최대 200만 행)도 서버 메모리를 크게 쓰지 않고 스트리밍으로 보낸다.',
  '- 기존 정산 API(`GET /settlements`)의 응답 형식은 바꾸지 않는다. 회계 팀의 대사 스크립트가 그대로 동작해야 한다.',
  '',
  '## 단계',
  '1. **조회 경계**: `settlements.ts`에 `exportRows(merchantId, range)`를 추가한다. 커서 기반으로 1,000행씩 읽고, 정산일과 거래 id 순으로 정렬해 같은 행이 두 번 나오지 않게 한다.',
  '2. **직렬화**: CSV는 RFC 4180을 따르고 BOM을 붙인다(엑셀이 한글을 깨뜨리지 않게). 엑셀은 스트리밍 쓰기로 시트당 100만 행까지 쓰고 넘으면 시트를 나눈다.',
  '3. **금액 표기**: 통화별 최소 단위로 쓴다. 원화는 원 단위 정수, 달러는 소수점 둘째 자리까지. 수수료와 부가세는 열을 나눠 합계가 정산액과 맞는지 검산 행을 둔다.',
  '4. **API**: `POST /exports`에 `{ merchantId, from, to, format }`. 작은 요청(1만 행 이하)은 바로 내려보내고, 큰 요청은 작업으로 만들어 `202`와 상태 조회 주소를 준다.',
  '5. **작업 처리**: 큰 내보내기는 작업 큐에서 돈다. 끝나면 서명된 내려받기 주소를 24시간 동안 준다. 실패하면 마지막으로 쓴 커서에서 다시 시작한다.',
  '6. **관측**: 내보내기 요청, 작업 상태, 내려받기를 같은 상관 id로 남긴다. 행 수와 바이트 수는 남기되 계좌 번호는 남기지 않는다.',
  '7. **상태 조회**: `GET /exports/:id`는 `queued`, `running`, `ready`, `failed`, `expired` 가운데 하나와 진행률을 준다. 상태가 바뀌면 웹훅 `export.updated`를 보낸다. 웹훅 본문은 기존 `settlement.updated`와 같은 봉투를 쓴다.',
  '8. **문서**: `docs/exports.md`에 요청과 응답 예시, 열 설명 표, 금액 표기 예시(원화 1,005원, 달러 10.01)를 넣는다. 회계 팀에 보낼 변경 공지 초안도 같은 문서 끝에 둔다.',
  '',
  '## 데이터 모델',
  '| 테이블 | 바뀌는 것 | 비고 |',
  '|---|---|---|',
  '| `exports` | 새 테이블: `id`, `merchant_id`, `range_from`, `range_to`, `format`, `status`, `cursor`, `rows`, `bytes`, `created_at`, `updated_at` | `merchant_id, created_at`에 색인 |',
  '| `settlement_lines` | `(settled_on, txn_id)` 복합 색인 추가 | 커서 조회용 |',
  '| `settlements` | 바뀌지 않음 | 합계는 내보내기마다 검산 행으로 확인한다 |',
  '',
  '## 오류 코드',
  '| 코드 | HTTP | 뜻 |',
  '|---|---|---|',
  '| `range_too_long` | 400 | 기간이 93일을 넘는다 |',
  '| `format_unsupported` | 400 | `csv`, `xlsx`가 아닌 형식이다 |',
  '| `merchant_not_found` | 404 | 가맹점이 없거나 이 키로 볼 수 없다 |',
  '| `export_expired` | 410 | 내려받기 주소의 24시간이 지났다. 다시 요청한다 |',
  '| `too_many_exports` | 429 | 가맹점당 동시에 도는 큰 내보내기 3개를 넘었다 |',
  '',
  '## 검증',
  '- 단위: CSV 이스케이프 표(쉼표, 따옴표, 줄바꿈, 이모지), 금액 표기(통화 6종 × 경계값), 커서가 행을 빠뜨리거나 겹치지 않는다는 성질(무작위 페이지 1,000회).',
  '- 통합: 1만 행 경계의 바로 응답과 작업 전환, 작업 중단 뒤 다시 시작.',
  '- e2e: 요청 → 작업 → 상태 조회 → 내려받기 → 검산 행 확인. `npm run e2e`로 돌리고 결과를 그대로 보고한다.',
  '- 부하: `scripts/load-test.mjs`로 동시 내보내기 200건에서 조회 잠금과 메모리가 버티는지 본다. 실패하면 페이지 크기부터 줄인다.',
  '',
  '## 하지 않는 것',
  '- PDF 내보내기, 예약 내보내기, 관리자 화면. 별도 작업으로 나눈다.',
  '- 회계 팀의 공개 타입(`SettlementResponse`, `WebhookEvent`) 변경.',
  '',
  '## 위험과 확인할 것',
  '- 커서 조회가 정산 마감 배치와 같은 행을 잡으면 마감이 늦어질 수 있다. 부하 테스트에서 p99를 본다.',
  '- 마이그레이션 015(복합 색인)는 큰 테이블에 걸리므로 배포 전에 온라인 색인 생성으로 먼저 적용해야 한다.',
  '- 서명된 주소가 로그에 남지 않게 한다. 남으면 24시간 동안 누구나 내려받을 수 있다.',
  '- 작업이 다시 시작될 때 이미 쓴 행을 다시 쓰면 파일에 같은 행이 두 번 들어간다. 커서는 마지막으로 쓴 행 다음을 가리켜야 한다.',
  '',
  '## 순서와 체크포인트',
  '1. 조회 경계와 CSV 이스케이프 표 테스트가 통과하면 첫 체크포인트로 보고한다.',
  '2. 직렬화와 API 핸들러가 들어가면 통합 테스트까지 돌리고 보고한다.',
  '3. 작업 처리와 상태 조회가 들어가면 e2e를 백그라운드로 돌리고, 끝나면 결과를 그대로 보고한다.',
  '4. 부하 테스트에서 p99가 1초를 넘으면 페이지 크기를 줄이고 다시 잰다. 줄일 수 없으면 멈추고 묻는다.',
  '5. 마지막으로 변경 요약과 배포 전 확인 사항을 쓴다.',
  '',
  '## 되돌리기',
  '- 기능 플래그 `exports.v2`를 끄면 `POST /exports`는 404를 주고, 이미 도는 작업은 끝까지 마무리한다.',
  '- 마이그레이션 015는 색인을 더하기만 하므로 되돌리지 않는다. 새 테이블 `exports`는 플래그를 끈 뒤 한 주 동안 남겨 두고 지운다.',
  '- 이미 내려받은 파일은 되돌릴 수 없다. 잘못된 내용이 나갔다면 회계 팀에 알리고, 고친 파일을 같은 기간으로 다시 만들어 준다.',
  '- 작업 큐에 남은 내보내기는 플래그를 다시 켜면 마지막 커서에서 이어 간다. 큐를 비우려면 `exports` 상태를 `failed`로 바꾼다.',
].join('\n');

const REQUESTS = [
  '정산 조회에 커서를 붙여줘', '정렬 키가 겹치지 않게 해줘', 'CSV 직렬화를 만들어줘', 'BOM을 붙여서 엑셀에서 한글이 안 깨지게 해줘',
  'CSV 이스케이프를 표로 테스트해줘', 'API 핸들러를 만들어줘', '금액 표기를 통화별로 맞춰줘', '큰 요청은 작업으로 넘겨줘',
  '작업이 중단되면 커서에서 다시 시작하게 해줘', '상관 id로 로그를 남겨줘', '계좌 번호가 로그에 안 남는지 확인해줘', '엑셀 스트리밍 쓰기를 붙여줘',
  '시트가 100만 행을 넘으면 나눠줘', '기간이 93일을 넘으면 400으로 거절해줘', '마이그레이션 015를 써줘', '상태 조회 API를 만들어줘',
  '타입 정의를 정리해줘', '커서 성질 테스트를 추가해줘', '부하 테스트 스크립트를 고쳐줘', '페이지 크기를 줄여줘',
  'p99를 다시 재줘', '문서에 예시를 넣어줘', '오류 코드 표를 정리해줘', '웹훅 봉투가 그대로인지 확인해줘',
  '검산 행 계산을 리팩터링해줘', 'e2e 시나리오를 하나 더 넣어줘', '린트 경고를 정리해줘', '변경 요약을 써줘', '리뷰 지적을 반영해줘',
];

/**
 * Yesterday's long day in a worktree: sixty turns over six hours, half of them started by background work (a
 * command's notice, a monitor's stream, CI webhooks, a background agent's hand-back), four compactions, a workflow run that
 * finished (with its record), one the session stopped (killed, by its record), one lost to a container restart (no
 * files), background commands that exit 0 and 144 with their output files, a Monitor, a directive a Stop hook
 * delivered, masked checks, a three-line first prompt and a 3,000-character plan, the later prompts in acceptEdits
 * mode. It ended fourteen hours ago (parked), and nothing in it is hooked: it has no hook telemetry.
 */
function longDay(now, { tmp } = {}) {
  const dir = '/work/shop-api/.claude/worktrees/settlement';
  const s = S(10, dir, { branch: 'feat/settlement-export', name: 'settlement-export', version: '2.1.334', context: 38_000, tmp });
  const file = (n) => `${dir}/src/exports/${n}`;
  s.prompt('가맹점 정산 내보내기를 이 워크트리에서 만들어줘.\nCSV와 엑셀 둘 다, 한 달치도 스트리밍으로 내려보내고 기존 /settlements 응답 형식은 그대로 둬.\n끝나면 e2e까지 돌려서 결과를 그대로 보고해줘.')
    .say('현재 정산 조회와 데이터 구조를 먼저 읽고 계획을 세우겠습니다.');
  explore(s, `${dir}/src/settlements`, ['settlements.ts', 'lines.ts', 'webhooks.ts'], 4000)
    .tool('ExitPlanMode', { plan: PLAN }, { text: 'User has approved your plan. You can now start coding.' })
    .tool('Write', { file_path: file('cursor.ts'), content: 'export function exportRows() {}\n'.repeat(12) })
    .tool('Bash', { command: 'npm test -- exports' }, { text: '12 passing', ms: 22_000 })
    .end('계획대로 조회 경계부터 만들었습니다. 다음 요청을 기다립니다.');
  const remote = () => s.tick(6 * MIN).wake('remote').tool('ReadNotifications', {}, { text: '<wake reason="external-event">check_run completed</wake>', structured: { notifications: [{ notification_id: 'n', origin: 'github_webhook', queued_at: new Date(s.clock).toISOString(), content: 'check_run completed', arrived_at: new Date(s.clock).toISOString() }], remaining: 0, read_at: new Date(s.clock).toISOString() } }).end('CI가 통과했습니다. 조치할 것이 없습니다.');
  const shellWake = (taskId, { exit = 0 } = {}) => {
    const shell = s.shells.find((x) => x.taskId === taskId);
    const status = exit === 0 ? 'completed' : 'failed';
    const summary = exit === 0 ? `Background command "${shell.desc}" completed (exit code 0)` : `Background command "${shell.desc}" failed with exit code ${exit}`;
    s.tick(4 * MIN).shellDone(taskId, { exit }).wake('task', { taskId, toolUseId: shell.toolUseId, status, summary })
      .tool('Read', { file_path: shell.outputPath }, { text: shell.output ?? '' });
    return exit === 0 ? s.end(`${shell.desc}: 통과했습니다.`) : s.end(`${shell.desc}: 종료 코드 ${exit}로 실패했습니다. 다음 턴에서 원인을 보겠습니다.`);
  };
  let shellN = 0;
  let docs = null;      // the background agent that hands its result back at the end of the day
  for (let i = 0; i < 29; i += 1) {
    const mode = i >= 14 ? 'acceptEdits' : 'default';
    s.tick(6 * MIN).prompt(REQUESTS[i], { mode }).say(`${REQUESTS[i].replace(/해줘$|줘$/, '')}합니다.`)
      .tool('Edit', { file_path: file(`step-${i}.ts`), old_string: 'TODO', new_string: `// ${REQUESTS[i]}\nexport const step${i} = true;` });
    // Every third check reads through a pipe: its exit status is the pipe's, so it proves nothing (masked).
    s.tool('Bash', { command: i % 3 === 2 ? 'npm test -- exports 2>&1 | tail -5' : 'npm test -- exports' }, { text: `${30 + i} passing`, ms: 20_000 });
    if (i === 6) s.tool('Monitor', { description: '스테이징 배포 지켜보기', timeout_ms: 1_800_000, command: 'kubectl rollout status deploy/exports -w' }, { text: 'Monitor started (task bmonstg01, expires in 30m unless the source ends first).', structured: { taskId: 'bmonstg01', timeoutMs: 1_800_000, persistent: false } });
    if (i === 9) s.workflow({ name: 'export-review', record: 'completed', agents: [
      { label: 'review:api', phase: 'Review', build: (a) => explore(a, `${dir}/src/exports`, ['api.ts', 'schema.ts'], 3000) },
      { label: 'review:cursor', phase: 'Review', build: (a) => explore(a, `${dir}/src/exports`, ['cursor.ts'], 3000) },
      { label: 'review:tests', phase: 'Review', build: (a) => a.tool('Grep', { pattern: 'describe\\(', path: `${dir}/test` }, { text: '41 matches' }) },
      { label: 'fix:csv-escape', phase: 'Fix', build: (a) => a.tool('Read', { file_path: file('csv.ts') }, { text: '…' }) },
      { label: 'fix:docs', phase: 'Fix', build: (a) => a.tool('Read', { file_path: `${dir}/docs/exports.md` }, { text: '…' }) },
      { label: 'fix:types', phase: 'Fix', build: (a) => a.tool('Read', { file_path: file('types.ts') }, { text: '…' }) },
    ] });
    if (i === 15) s.workflow({ name: 'load-review', record: 'killed', agents: [
      { label: 'load:cursor-lock', phase: 'Review', build: (a) => a.tool('Read', { file_path: file('cursor.ts') }, { text: '…' }), done: false },
      { label: 'load:memory', phase: 'Review', build: (a) => a.tool('Read', { file_path: file('xlsx.ts') }, { text: '…' }), done: false },
    ], queued: [{ label: 'fix:page-size', phase: 'Fix' }, { label: 'fix:retry', phase: 'Fix' }] });
    if (i === 16) s.stopTask(s.workflows[1].taskId, 'local_workflow', 'load-review');
    if (i === 21) s.workflow({ name: 'nightly-audit', lost: true });
    if (i === 28) s.agent({ type: 'general-purpose', description: '내보내기 문서 검토', background: true, build: (a) => { docs = a.tool('Read', { file_path: `${dir}/docs/exports.md` }, { text: '…' }); } })
      .tool('Edit', { file_path: file('summary.md'), old_string: '', new_string: '변경 요약' }).tool('Bash', { command: 'npm test' }, { text: '214 passing', ms: 41_000 });
    if (i % 3 === 0) {
      shellN += 1;
      const load = i === 18;
      s.background(load ? 'node scripts/load-test.mjs --concurrency 200' : 'npm run e2e', {
        desc: load ? '부하 테스트 (동시 내보내기 200건)' : 'e2e 실행', taskId: `b10sh${String(shellN).padStart(4, '0')}`,
        output: load ? 'concurrency=200 p99=2.8s heap=1.9GB\nError: settlement_lines cursor lock wait timeout (export 1182)\n[exited with code 144]\n' : `  ${50 + i} passed (2.1m)\n[exited with code 0]\n`,
      });
    }
    if (i === 27) s.end('요약을 썼습니다.').stopFeedback('mq3z-7f2a91c4d0', '요약 끝에 배포 전 확인 사항(마이그레이션 015)을 넣어줘').say('배포 전 확인 사항을 덧붙입니다.')
      .tool('Edit', { file_path: file('summary.md'), old_string: '변경 요약', new_string: '변경 요약\n\n배포 전: 마이그레이션 015' });
    s.end(i === 28 ? '리뷰 지적을 반영했고 전체 테스트 214개가 통과합니다. 배포 전에 마이그레이션 015를 먼저 적용해야 합니다.' : `${REQUESTS[i]}: 끝났습니다.`);
    // The automatic turn that follows: a background command's notice, a monitor's events, the run's notice, CI webhooks.
    if (i % 3 === 0) shellWake(`b10sh${String(shellN).padStart(4, '0')}`, { exit: i === 18 ? 144 : 0 });
    else if (i === 7) { s.tick(3 * MIN).monitorEvent('bmonstg01', 'exports: 1 of 3 updated', { desc: '스테이징 배포 지켜보기' }).monitorEvent('bmonstg01', 'exports: 2 of 3 updated', { desc: '스테이징 배포 지켜보기' }).monitorEvent('bmonstg01', 'deployment "exports" successfully rolled out', { desc: '스테이징 배포 지켜보기', end: true }); remote(); }
    else if (i === 11) s.tick(8 * MIN).notify(s.workflows[0].taskId, { toolUseId: s.workflows[0].toolUseId, summary: 'Dynamic workflow "export-review" completed' }).wake('task', { taskId: s.workflows[0].taskId, toolUseId: s.workflows[0].toolUseId }).end('검토 워크플로가 끝났습니다. 지적 세 건은 다음 턴에 반영합니다.');
    else if (i === 23) { s.tick(10 * MIN).restart([{ desc: 'nightly-audit', taskId: s.workflows[2].taskId }]); remote(); }
    else remote();
    if (i === 4 || i === 10 || i === 17 || i === 24) s.compact({ preTokens: 160_000 + i * 1000 });
  }
  handBack(s.tick(4 * MIN), docs, '문서 검토를 마쳤습니다. 예시 두 곳의 금액 표기를 고쳤습니다.').end('문서 검토 결과를 확인했습니다. 더 할 일은 없습니다.');
  return s.endAt(now - 14 * 60 * MIN);
}

/** @returns {{sessions: FakeSession[], after:(desk:import('../store/desk.js').Desk, state:import('../store/state.js').State)=>void, pulse:FakeSession}} */
export function buildDemo(now = Date.now(), opts = {}) {
  const sessions = [];

  // 1 ── needs you: an unanswered question ──────────────────────────────────────────────────────
  const shop = '/work/shop-api';
  const s1 = S(1, shop, { branch: 'feat/refund-api', name: 'refund-api' })
    .route()
    .prompt('결제 모듈을 리팩터링하고 부분 환불 API를 추가해줘. 기존 /charge 응답 형식은 바꾸면 안 돼.')
    .say('먼저 현재 결제 흐름과 테스트 범위를 파악하겠습니다.');
  explore(s1, `${shop}/src/payments`, ['charge.ts', 'gateway.ts', 'ledger.ts']).tool('Grep', { pattern: 'refund', path: `${shop}/src` }, { text: '4 matches' })
    .tick(3 * MIN).say('게이트웨이 호출부를 어댑터로 분리합니다.')
    .tool('Write', { file_path: `${shop}/src/payments/adapter.ts`, content: 'export interface Gateway {\n  charge(): Promise<void>;\n  refund(): Promise<void>;\n}\n' })
    .tool('Edit', { file_path: `${shop}/src/payments/charge.ts`, old_string: 'gateway.post(\n  body\n)', new_string: 'adapter.charge(\n  toChargeRequest(body),\n  idempotencyKey\n)' })
    .tool('Bash', { command: 'npm test -- payments', description: '결제 테스트 실행' }, { text: '42 passing', ms: 38_000 })
    .tick(2 * MIN).say('환불 금액 검증 방식은 정책 결정이 필요합니다.')
    .pending('AskUserQuestion', { questions: [{ question: '부분 환불 금액을 서버에서 원장 기준으로 다시 계산할까요, 아니면 요청 값을 그대로 신뢰할까요?', header: '환불 금액', multiSelect: false, options: [{ label: '원장 기준 재계산', description: '서버가 원장의 결제 금액에서 이미 환불된 금액을 빼서 다시 계산합니다. 안전하지만 원장 조회가 한 번 더 듭니다.' }, { label: '요청 값 신뢰', description: '클라이언트가 보낸 금액을 그대로 씁니다. 빠르지만 잘못된 금액이 그대로 들어갈 수 있습니다.' }] }] })
    .endAt(now - 7 * MIN).live('waiting', { waitingFor: 'question' });
  sessions.push(s1);

  // 2 ── working: tasks, a finished subagent, one still running ────────────────────────────────
  const web = '/work/web-console';
  const s2 = S(2, web, { branch: 'feat/live-charts', name: 'live-charts', context: 96_000 })
    .prompt('대시보드에 실시간 매출 차트를 붙여줘. 키보드만으로 조작 가능해야 하고, 다크 모드에서도 대비가 맞아야 해.')
    .tool('TaskCreate', { subject: '차트 데이터 스트림 연결', description: 'SSE 연결', activeForm: '데이터 스트림을 연결하는 중' }, { text: 'Task #1 created successfully' })
    .tool('TaskCreate', { subject: '차트 컴포넌트 구현', description: '', activeForm: '차트 컴포넌트를 구현하는 중' }, { text: 'Task #2 created successfully' })
    .tool('TaskCreate', { subject: '키보드 조작과 포커스 순서', description: '', activeForm: '키보드 조작을 붙이는 중' }, { text: 'Task #3 created successfully' })
    .tool('TaskCreate', { subject: '다크 모드 대비 점검', description: '', activeForm: '대비를 점검하는 중' }, { text: 'Task #4 created successfully' })
    .tool('TaskCreate', { subject: '빌드와 E2E 확인', description: '', activeForm: '빌드와 E2E를 확인하는 중' }, { text: 'Task #5 created successfully' })
    .tool('TaskUpdate', { taskId: '1', status: 'in_progress' }, { text: 'Updated task #1 status' })
    .say('기존 대시보드 구조는 탐색 에이전트에게 맡기고, 그동안 스트림 훅을 작성합니다.')
    .agent({ type: 'Explore', description: '대시보드 컴포넌트 구조 파악', prompt: 'src/dashboard 아래 컴포넌트 구조와 상태 흐름을 정리해 줘', build: (a) => explore(a, `${web}/src/dashboard`, ['index.tsx', 'Panel.tsx', 'store.ts']).tool('Grep', { pattern: 'useQuery' }, { text: '11 matches' }).end('패널은 store.ts의 selector를 구독합니다. 차트는 Panel 슬롯에 넣으면 됩니다.') })
    .tool('Write', { file_path: `${web}/src/dashboard/useSalesStream.ts`, content: 'export function useSalesStream() {\n  // …\n}\n'.repeat(8) })
    .tool('TaskUpdate', { taskId: '1', status: 'completed' }, { text: 'Updated task #1 status' })
    .tool('TaskUpdate', { taskId: '2', status: 'in_progress' }, { text: 'Updated task #2 status' })
    .tick(4 * MIN)
    .tool('Write', { file_path: `${web}/src/dashboard/SalesChart.tsx`, content: 'export function SalesChart() {\n  return null;\n}\n'.repeat(20) })
    .tool('Edit', { file_path: `${web}/src/dashboard/Panel.tsx`, old_string: '<Slot />', new_string: '<Slot>\n  <SalesChart />\n</Slot>' })
    .tool('Bash', { command: 'npx tsc --noEmit' }, { text: '', ms: 21_000 })
    .tool('TaskUpdate', { taskId: '2', status: 'completed' }, { text: 'Updated task #2 status' })
    .tool('TaskUpdate', { taskId: '3', status: 'in_progress' }, { text: 'Updated task #3 status' })
    .say('대비 점검은 별도 에이전트로 병렬 진행합니다.')
    .agent({ type: 'general-purpose', description: '다크 모드 대비 측정', background: true, build: (a) => a.tool('Bash', { command: 'node scripts/contrast.mjs --theme dark' }, { text: '3 pairs below 4.5:1', ms: 9000 }).tool('Read', { file_path: `${web}/src/theme/tokens.css` }, { text: ':root{}' }) })
    .tool('Edit', { file_path: `${web}/src/dashboard/SalesChart.tsx`, old_string: '<svg>', new_string: '<svg role="img" tabIndex={0}\n  onKeyDown={onKey}>' })
    .setTasks([
      { subject: '차트 데이터 스트림 연결', status: 'completed' }, { subject: '차트 컴포넌트 구현', status: 'completed' },
      { subject: '키보드 조작과 포커스 순서', status: 'in_progress', activeForm: '키보드 조작을 붙이는 중' }, { subject: '다크 모드 대비 점검' }, { subject: '빌드와 E2E 확인' },
    ])
    .endAt(now - 20_000).live('busy');
  sessions.push(s2);

  // 3 ── your turn: finished and verified, after a background agent's report woke it ────────────
  const etl = '/work/data-pipeline';
  const s3 = S(3, etl, { branch: 'incremental-etl', name: 'nightly-etl' })
    .prompt('야간 ETL을 전체 적재에서 증분 적재로 바꿔줘. 재실행해도 결과가 같아야 해.')
    .say('현재 적재 경로와 워터마크로 쓸 컬럼을 확인합니다.');
  explore(s3, `${etl}/jobs`, ['nightly.py', 'load.py']).tool('Bash', { command: 'python -m pytest tests/test_load.py -q' }, { text: '18 passed', ms: 14_000 })
    .tick(5 * MIN).say('워터마크 테이블과 MERGE 기반 적재로 교체합니다.')
    .tool('Write', { file_path: `${etl}/jobs/watermark.py`, content: 'def read_watermark():\n    ...\n'.repeat(12) })
    .tool('Edit', { file_path: `${etl}/jobs/load.py`, old_string: 'TRUNCATE target;\nINSERT INTO target', new_string: 'MERGE INTO target USING staging\n  ON target.id = staging.id\n  WHEN MATCHED THEN UPDATE\n  WHEN NOT MATCHED THEN INSERT' })
    .tool('Write', { file_path: `${etl}/tests/test_incremental.py`, content: 'def test_rerun_is_idempotent():\n    ...\n'.repeat(9) })
    .say('같은 구간이 실제로 두 번 적재된 날이 있었는지는 지난달 로그를 봐야 합니다. 백그라운드 에이전트에게 맡깁니다.')
    .agent({ type: 'Explore', description: '재실행된 적재 구간 찾기', prompt: 'logs/ 아래 지난달 야간 적재 로그에서 같은 구간이 두 번 적재된 날을 찾아 줘', background: true,
      build: (a) => explore(a, `${etl}/logs`, ['nightly-2026-11.log'], 40_000).tool('Grep', { pattern: 'rerun of window', path: `${etl}/logs` }, { text: '3 matches', ms: 3 * MIN }).end('11월 3일, 14일, 22일에 같은 구간이 두 번 적재됐습니다. 세 번 모두 두 번째 실행에서 워터마크가 한 구간 더 나갔습니다.') })
    .end('로그 조사가 끝나면 그 결과로 테스트를 돌리겠습니다.');
  // The agent reports back through the prompt queue, and its notice starts the next turn: nobody typed anything.
  const scout = s3.agents.at(-1);
  s3.tick(4 * MIN).notify(scout.agentId, { toolUseId: scout.meta.toolUseId, summary: '재실행된 적재 구간 찾기' })
    .wake('task', { taskId: scout.agentId, toolUseId: scout.meta.toolUseId })
    .say('재실행 사례 세 건이 모두 같은 증상입니다. 테스트로 재현합니다.')
    .tool('Bash', { command: 'python -m pytest -q' }, { error: 'Exit code 1\nFAILED tests/test_incremental.py::test_rerun_is_idempotent', ms: 19_000 })
    .say('재실행 시 워터마크가 한 번 더 전진하는 문제입니다. 커밋 순서를 고칩니다.')
    .tool('Edit', { file_path: `${etl}/jobs/watermark.py`, old_string: 'advance()\ncommit()', new_string: 'commit()\nadvance_if_committed()' })
    .tool('Bash', { command: 'python -m pytest -q' }, { text: '27 passed', ms: 21_000 })
    .end('증분 적재로 전환했습니다. 워터마크는 적재 커밋 뒤에만 전진하고, 같은 구간을 다시 돌려도 결과가 같다는 테스트(test_rerun_is_idempotent)를 추가했습니다. 전체 27개 테스트 통과. 운영 반영 전에 워터마크 테이블 마이그레이션(migrations/014)을 먼저 적용해야 합니다.')
    .endAt(now - 26 * MIN);
  sessions.push(s3);

  // 4 ── working, but going in circles — while a workflow sorts the failures in the background ──
  const infra = '/work/infra';
  const s4 = S(4, infra, { branch: 'fix/ci-flake', name: 'ci-flake' })
    .prompt('main의 CI가 간헐적으로 실패해. 원인을 찾아서 고쳐줘.')
    .say('최근 실패 로그부터 확인합니다.')
    .tool('Bash', { command: 'gh run list --limit 20 --json conclusion,name' }, { text: '6 of 20 failed', ms: 4000 })
    .tool('Bash', { command: 'gh run view 88213 --log-failed' }, { text: 'Error: connect ECONNREFUSED 127.0.0.1:5432', ms: 6000 })
    .say('나머지 실패 다섯 건의 로그는 워크플로로 나눠 분류해 두겠습니다.')
    .workflow({ name: 'ci-failure-triage', agents: [
      { label: '실패 로그 분류: 88190, 88197', phase: 'Classify', build: (a) => explore(a, `${infra}/.ci-logs`, ['88190.log', '88197.log'], 9000).tool('Grep', { pattern: 'ECONNREFUSED|ETIMEDOUT', path: `${infra}/.ci-logs` }, { text: '2 matches', ms: 4000 }) },
      { label: '실패 로그 분류: 88201, 88206, 88209', phase: 'Classify', done: false, build: (a) => explore(a, `${infra}/.ci-logs`, ['88201.log', '88206.log', '88209.log'], 28_000) },
    ] })
    .say('DB 컨테이너가 준비되기 전에 테스트가 시작되는 것으로 보입니다. 대기 로직을 넣습니다.')
    .tool('Edit', { file_path: `${infra}/.github/workflows/ci.yml`, old_string: 'run: npm test', new_string: 'run: |\n  ./scripts/wait-for-db.sh\n  npm test' })
    .tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\nECONNREFUSED 127.0.0.1:5432', ms: 31_000 })
    .tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\nECONNREFUSED 127.0.0.1:5432', ms: 30_000 })
    .tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\nECONNREFUSED 127.0.0.1:5432', ms: 33_000 })
    .pending('Bash', { command: 'npm test' })
    .endAt(now - 45_000).live('busy');
  sessions.push(s4);

  // 5 ── your turn: finished, but edited after the last check — its terminal still open, a resting session the live demo
  // can wake (D93): hooked, on a Claude Code that can be woken (2.1.345 or newer), its process alive by the registry ────
  const docs = '/work/docs-site';
  // It also writes, one of each, the four auxiliary records measured in a cloud session (GROUND-TRUTH §2), made-up values.
  const s5 = S(5, docs, { branch: 'docs/v2-spec', name: 'api-docs-v2', version: '2.1.346' })
    .derivedFrom()
    .prompt('API 문서를 v2 스펙에 맞춰 갱신해줘.')
    .say('스펙 파일과 현재 문서의 차이를 뽑습니다.')
    .startedCall('Bash', { command: 'node scripts/diff-spec.mjs v1 v2' }, { text: '14 endpoints changed', ms: 3000 })
    .dataFlow()
    .tool('Edit', { file_path: `${docs}/docs/api/orders.md`, old_string: 'v1/orders', new_string: 'v2/orders\n\n> v1은 2027-03에 종료됩니다.' })
    .tool('Edit', { file_path: `${docs}/docs/api/refunds.md`, old_string: 'v1/refunds', new_string: 'v2/refunds' })
    .tool('Bash', { command: 'npm run build' }, { text: 'built in 8.1s', ms: 9000 })
    .dataFlowIncomplete()
    .tool('Edit', { file_path: `${docs}/docs/api/webhooks.md`, old_string: 'v1/hooks', new_string: 'v2/webhooks\n\n서명 헤더가 바뀌었습니다.' })
    .tool('Edit', { file_path: `${docs}/sidebars.js`, old_string: "'api/hooks'", new_string: "'api/webhooks'" })
    .end('v2 스펙의 14개 엔드포인트 변경을 문서에 반영했습니다. 웹훅 문서는 파일명이 바뀌어 사이드바도 수정했습니다.')
    .endAt(now - 58 * MIN).live('idle');
  sessions.push(s5);

  // 6 ── needs you: an irreversible command waiting at the gate ─────────────────────────────────
  const app = '/work/mobile-app';
  const s6 = S(6, app, { branch: 'release/2.4', name: 'release-cleanup' })
    .prompt('release/2.4 브랜치를 main 위로 리베이스하고 정리해줘.')
    .say('리베이스 전에 원격과 로컬 차이를 확인합니다.')
    .tool('Bash', { command: 'git fetch origin && git log --oneline origin/release/2.4..HEAD' }, { text: '7 commits', ms: 3500 })
    .tool('Bash', { command: 'git rebase origin/main' }, { text: 'Successfully rebased', ms: 5000 })
    .tool('Bash', { command: 'npm test' }, { text: '311 passing', ms: 52_000 })
    .say('리베이스가 끝났고 테스트가 통과했습니다. 원격 브랜치를 갱신합니다.')
    .pending('Bash', { command: 'git push --force-with-lease origin release/2.4', description: '리베이스한 릴리스 브랜치 푸시' })
    .endAt(now - 3 * MIN).live('busy');
  sessions.push(s6);

  // 7 ── working: a long session that has been compacted and is running out of context ─────────
  const orders = '/work/order-service';
  const s7 = S(7, orders, { branch: 'chore/ts-migration', name: 'ts-migration', context: 61_000 })
    .prompt('주문 서비스 전체를 TypeScript로 옮겨줘. 한 번에 하나의 모듈씩, 매번 테스트를 통과시키면서.')
    .say('모듈 의존 순서를 정하고 잎 모듈부터 옮깁니다.');
  for (const [i, mod] of ['money', 'address', 'inventory', 'pricing', 'cart'].entries()) {
    s7.tick(6 * MIN).say(`${mod} 모듈을 옮깁니다.`)
      .tool('Read', { file_path: `${orders}/src/orders/${mod}.js` }, { text: '…' })
      .tool('Write', { file_path: `${orders}/src/orders/${mod}.ts`, content: 'export {};\n'.repeat(30 + i * 12) })
      .tool('Bash', { command: 'npx tsc --noEmit' }, i === 3 ? { error: 'Exit code 2\nsrc/orders/pricing.ts(41,7): error TS2322', ms: 16_000 } : { text: '', ms: 15_000 });
    if (i === 3) s7.tool('Edit', { file_path: `${orders}/src/orders/pricing.ts`, old_string: 'rate: any', new_string: 'rate: Decimal' }).tool('Bash', { command: 'npx tsc --noEmit' }, { text: '', ms: 15_000 });
    s7.tool('Bash', { command: 'npm test -- orders' }, { text: `${60 + i * 9} passing`, ms: 40_000 });
    s7.context += 21_000;
  }
  s7.end('잎 모듈 5개를 옮겼고 테스트는 모두 통과합니다. 다음은 checkout과 fulfillment입니다.')
    .tick(14 * MIN).prompt('좋아. 계속 진행해. checkout은 결제 팀 코드와 맞닿아 있으니 공개 타입은 바꾸지 마.')
    .say('checkout 모듈을 옮깁니다. 공개 타입은 그대로 둡니다.')
    .tool('Read', { file_path: `${orders}/src/orders/checkout.js` }, { text: '…' })
    .tool('Write', { file_path: `${orders}/src/orders/checkout.ts`, content: 'export {};\n'.repeat(140) })
    .compact({ preTokens: 182_000 });
  s7.context = 148_000;
  s7.say('fulfillment 모듈을 옮깁니다.')
    .tool('Read', { file_path: `${orders}/src/orders/fulfillment.js` }, { text: '…' })
    .tool('Write', { file_path: `${orders}/src/orders/fulfillment.ts`, content: 'export {};\n'.repeat(90) })
    .tool('Bash', { command: 'npx tsc --noEmit' }, { text: '', ms: 17_000 });
  s7.context = 171_000;
  s7.say('마지막으로 통합 테스트를 돌립니다.').pending('Bash', { command: 'npm test' })
    .endAt(now - 50_000).live('busy');
  sessions.push(s7);

  // 8 ── idle: reviewed days ago, and what followed the person's decisions: an allowed call that ended, a directive with a
  // file and a passing test after it, a subagent that changed files and later handed back ──────────────────────────────
  const reports = '/work/analytics';
  const drop = 'psql analytics -c "DROP TABLE tmp_weekly_report"';
  let writer = null;
  const s8 = S(8, reports, { branch: 'main', name: 'weekly-report' })
    .prompt('주간 리포트 쿼리가 느려. 실행 계획을 보고 인덱스를 제안해줘.')
    .tool('Bash', { command: 'psql -c "EXPLAIN ANALYZE SELECT …"' }, { text: 'Seq Scan on events', ms: 8000 })
    .end('events(created_at, account_id) 복합 인덱스를 제안합니다. 예상 실행 시간은 41초에서 0.6초입니다.')
    .tick(12 * MIN).prompt('그 인덱스로 가자. 쿼리는 하위 에이전트에게 맡기고, 실험에 쓴 표는 지워줘.')
    .agent({ type: 'general-purpose', description: '주간 리포트 쿼리 고치기', background: true, build: (a) => {
      writer = a.tool('Read', { file_path: `${reports}/queries/weekly.sql` }, { text: 'SELECT …' })
        .tool('Edit', { file_path: `${reports}/queries/weekly.sql`, old_string: 'WHERE date(created_at) >= :from', new_string: 'WHERE created_at >= :from\n  AND created_at < :to' })
        .tool('Write', { file_path: `${reports}/migrations/021_events_index.sql`, content: 'CREATE INDEX CONCURRENTLY events_created_account\n  ON events (created_at, account_id);\n' })
        .say('쿼리와 마이그레이션 021을 썼습니다.');
    } })
    .say('실험에 쓴 표를 지웁니다.')
    .tool('Bash', { command: drop }, { text: 'DROP TABLE', ms: 2 * MIN });
  const dropped = s8.openedLast;
  s8.end('쿼리와 마이그레이션을 고쳤고 실험용 표를 지웠습니다.')
    .stopFeedback('mq2c-5d1e80b7a6', '예전 쿼리와 결과가 같은지도 테스트로 확인해줘.')
    .say('고친 쿼리의 결과를 예전 결과와 견줍니다.')
    .tool('Write', { file_path: `${reports}/tests/test_weekly.py`, content: 'def test_same_rows_as_before():\n    ...\n'.repeat(6) })
    .tool('Bash', { command: 'python -m pytest tests/test_weekly.py -q' }, { text: '6 passed', ms: 9000 })
    .end('예전 쿼리와 결과가 같습니다. 테스트 6개가 통과합니다.');
  handBack(s8.tick(3 * MIN), writer, '마이그레이션 021의 되돌리기도 확인했습니다.')
    .end('되돌리기까지 확인됐습니다. 더 할 일은 없습니다.')
    .endAt(now - 3 * 24 * 60 * MIN);
  sessions.push(s8);

  // 9 ── idle: interrupted yesterday ────────────────────────────────────────────────────────────
  const s9 = S(9, web, { branch: 'spike/table-virtualization', name: 'table-spike' })
    .prompt('주문 테이블에 가상 스크롤을 붙이는 스파이크를 해봐.')
    .say('후보 라이브러리 두 개를 비교합니다.')
    .tool('WebSearch', { query: 'react virtual table 2026 comparison' }, { text: '…' })
    .pending('Bash', { command: 'npm install @tanstack/react-virtual' })
    .endAt(now - 20 * 60 * MIN);
  sessions.push(s9);

  // 10 ── idle: yesterday's long day in a worktree — sixty turns over six hours, background work of every kind ─────────
  sessions.push(longDay(now, opts));

  const after = (desk, state) => {
    // What the person decided in 8, as the desk's journals hold it, at the times of the transcript. The desk reads them
    // again before anything is asked of it below: that lets go of every request still waiting.
    const came = Date.parse(s8.records.find((r) => r.message?.content?.[0]?.tool_use_id === dropped).timestamp);
    const told = Date.parse(s8.records.find((r) => r.attachment?.hookEvent === 'Stop').timestamp);
    state.appendLog('approvals', { id: 'ap-demo-drop', sessionId: s8.id, tool: 'Bash', command: drop, segment: drop, rule: 'drop-data', why: 'Deletes data.', cwd: reports, toolUseId: dropped,
      requestedAt: came - 2 * MIN + 400, deadline: came + 8 * MIN, decision: 'allow', decidedAt: came - 5000, decidedBy: 'human' });
    state.write(s8.id, 'directives', [{ id: 'mq2c-5d1e80b7a6', text: '예전 쿼리와 결과가 같은지도 테스트로 확인해줘.', when: 'now', status: 'delivered', queuedAt: told - 90_000, deliveredAt: told, via: 'Stop' }]);
    desk.readApprovals?.();
    desk.readSession?.(s8.id);
    const asked = desk.requestApproval({ sessionId: s6.id, tool: 'Bash', toolUseId: s6.openedLast, command: 'git push --force-with-lease origin release/2.4', segment: 'git push --force-with-lease origin release/2.4', rule: 'force-push', why: '원격 이력을 덮어씁니다', cwd: app, timeoutSec: 86_400 });
    desk.setNorthStar(s7.id, '주문 서비스를 TypeScript로 이전한다. 모듈 하나씩, 매번 테스트 통과. checkout의 공개 타입은 바꾸지 않는다.');
    desk.queueDirective(s4.id, '같은 테스트를 반복하지 말고 docker compose의 healthcheck 설정부터 확인해줘.');
    state.markSeen(s8.id, Date.parse(s8.records.at(-1).timestamp));
    state.appendEvent(s2.id, { event: 'SessionStart', source: 'startup' });
    state.appendEvent(s5.id, { event: 'SessionStart', source: 'startup' });
    state.appendEvent(s6.id, { event: 'SessionStart', source: 'startup' });
    return asked?.id ?? null;
  };
  return { sessions, after, pulse: s2, waking: s5, gated: s6 };
}

/** The two sessions of a second account (tests only): both stopped at its five-hour limit, their terminals open. */
function workFleet(now) {
  const stopped = (n, cwd, branch, name, prompt, said, ago) => S(n, cwd, { branch, name }).prompt(prompt).say(said)
    .rateLimited('five_hour', now + 96 * MIN).endAt(now - ago * MIN).live('idle');
  // No 11: its id would begin as the first session's does, and a screen shows the first eight characters.
  return [
    stopped(12, '/work/billing', 'feat/invoice-sync', 'invoice-sync', '청구서 동기화를 하루 한 번에서 한 시간마다로 바꿔줘.', '동기화 작업의 주기와 잠금을 확인합니다.', 12),
    stopped(13, '/work/support-desk', 'fix/macro-search', 'macro-search', '상담 매크로 검색이 한글 초성으로도 되게 해줘.', '검색 색인을 만드는 코드를 봅니다.', 11),
  ];
}

/**
 * Writes the demo fleet into `to` (a fake Claude config dir) and seeds what the human "already did". Given two folders it
 * writes a second account's two stopped sessions into the second (tests only). What answers the person in a live demo rides
 * with the pulse (`pulse.alongside`): startPulse starts the resting session's fake waiter and the end of the asked call
 * (startGate), and stops them with the pulse, so a demo that runs no pulse (a snapshot, `--once`) has neither, and its
 * policy is left as it was. `pulse.mail` is what the moving session takes from the desk, and `pulse.halted` whether the
 * person stopped it, asked as a hook asks at a tool call.
 * @param {string|string[]} to
 * @returns what buildDemo makes, `asked` (the id of the approval that waits) and, given two folders, `work`: the sessions
 *   of the second, which `sessions` does not hold
 */
export function writeDemo(to, desk, state, now = Date.now()) {
  const [root, second] = [to].flat();
  // Background commands write their output under the demo's own temporary directory, inside the tree.
  const demo = buildDemo(now, { tmp: path.join(root, 'tmp') });
  writeTree(root, demo.sessions);
  if (second) {
    demo.work = workFleet(now);
    writeTree(second, demo.work, { pid: 4200 });      // a process is one session's, whichever account it is of
  }
  demo.asked = demo.after(desk, state);
  demo.pulse.alongside = () => {
    const stops = [startWaiter({ root, desk, state, session: demo.waking }), startGate({ root, desk, session: demo.gated, asked: demo.asked })];
    return () => { for (const stop of stops) stop(); };
  };
  demo.pulse.mail = (waited = DEMO_TAKE_MS) => desk.claim?.(demo.pulse.id, { via: 'PreToolUse', only: (d) => Date.now() - d.queuedAt >= waited }) ?? [];
  demo.pulse.halted = () => stopAt(desk, demo.pulse);
  return demo;
}

/** The live stop the desk hands the demo session at a tool call, taken as a hook takes it; null when there is none. */
const stopAt = (desk, session) => desk.stopFor?.(session.id, { via: 'PreToolUse' }) ?? null;
/** The result of a call the tower's hook denied, as Claude Code records it (GROUND-TRUTH §3). */
const deniedBy = (why) => ({ error: `PreToolUse:Bash hook error: ${why}`, denial: 'permission-rule' });
/** What a hook that took a stop says of the call it denies (src/hooks/hook.js). */
const STOPPED = 'Stopped in Centaur Tower: the operator stopped this turn. Do not retry this call; wait for the user.';

/** The session rests, in the registry too. Never throws. */
function restIn(session) {
  try {
    const now = Date.now();
    fs.writeFileSync(session.registryFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(session.registryFile, 'utf8')), status: 'idle', updatedAt: now, statusUpdatedAt: now }));
  } catch { /* demo dir removed */ }
}

/** How long a directive waits before the demo's moving session takes it: long enough to be seen waiting, edited or cancelled. */
export const DEMO_TAKE_MS = 8_000;

/** Adds to a demo session what `work` makes it do now, in its own transcript. Never throws. */
function appendTo(root, session, work) {
  const before = session.records.length;
  session.clock = Math.max(session.clock, Date.now());
  session.openMsg = null;
  work(session);
  try { fs.appendFileSync(path.join(root, 'projects', encodeCwd(session.cwd), `${session.id}.jsonl`), `${session.records.slice(before).map((r) => JSON.stringify(r)).join('\n')}\n`); } catch { /* demo dir removed */ }
}

/**
 * The end of the demo's one asked call, once the person decides: what Claude Code would leave behind. Denied, the call's
 * result is the hook's refusal with what the person wrote (GROUND-TRUTH §3) and the turn ends; allowed, the push has run
 * and the turn ends. Denied by a stop, the hook that waited takes the stop, and the turn ends there: the model is not asked
 * again (what a stopped turn leaves behind is assumed: nobody measured it, GROUND-TRUTH). It looks at the desk now and then
 * rather than wait on it, so nothing holds the process open. Never throws.
 * @param {{root:string, desk:object, session:FakeSession, asked:string|null, stepMs?:number}} o asked: the approval's id
 * @returns {() => void} stop
 */
export function startGate({ root, desk, session, asked, stepMs = 1000 }) {
  if (!asked || typeof desk?.getApproval !== 'function') return () => {};
  const timer = setInterval(() => {
    const a = desk.getApproval(asked);
    if (a?.decision === null) return;
    clearInterval(timer);
    if (a?.decision !== 'deny' && a?.decision !== 'allow') return;   // withdrawn: nobody decided, the call still waits in its terminal
    const stopped = stopAt(desk, session) !== null;
    appendTo(root, session, (s) => {
      if (stopped) s.result(deniedBy(STOPPED));
      else if (a.decision === 'deny') s.result(deniedBy(`Denied in Centaur Tower (${a.rule} — ${a.why}).${a.note ? ` Reason: ${a.note}` : ''}`)).end('강제 푸시가 거부되어 원격은 그대로 두었습니다. 리베이스한 이력은 로컬에만 있습니다. 새 브랜치로 올릴까요?');
      else s.result({ text: ' + 4be1c07...9d20f6a release/2.4 -> release/2.4 (forced update)' }).end('원격의 release/2.4를 리베이스한 이력으로 갱신했습니다. 테스트는 푸시 전에 통과했습니다.');
    });
    restIn(session);
  }, stepMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** How long each of the fake waiter's polls waits: inside the 40 s a waiter that stops polling is taken for gone (src/core/wake.js WAKE_LOST_MS). */
export const DEMO_POLL_MS = 20_000;
/** The fake waiter's hook timeout, as a waiter's window is cut by it (src/core/wake.js wakeUntil). */
const DEMO_HARD_SEC = 3600;

/**
 * The live demo's fake waiter (D93, I7): what a real one (src/hooks/waiter.js) does at a resting session's Stop, done
 * through the desk itself — arms with it (armWake), keeps polling it more often than a waiter is taken for gone
 * (pollWake), and when the desk hands it directives, does what a woken Claude Code would leave behind: the waiter's
 * telemetry line that it woke with them (`Wait`, phase `woke`), then the turn that wake opens — its reminder with their
 * markers as a plain user record (where a wake's text lands is not measured: this is the shape src/core/normalize.js
 * reads as the tower's, isWakeText, I6), the answer, and the turn's end, which arms the next waiter. It arms with the transcript as it stands — its newest assistant record, and no
 * prompt newer than its newest user record — as the tower's own route arms a real waiter (the index's wakeArmFacts):
 * armed with none, the tower's first read would take the rest for a new turn and close the waiter. Waking is turned on in
 * the demo's own policy (its scratch home; D94 keeps it off everywhere else). A desk without armWake (a tower before the
 * wake server) starts none. Never throws; the timers hold no process open and are cleared by what it returns.
 * @param {{root:string, desk:object, state:object, session:FakeSession, pollMs?:number, stepMs?:number}} o
 * @returns {() => void} stop
 */
export function startWaiter({ root, desk, state, session, pollMs = DEMO_POLL_MS, stepMs = 1000 }) {
  if (!session || typeof desk?.armWake !== 'function' || typeof desk?.pollWake !== 'function' || desk.readOnly === true) return () => {};
  let stopped = false;
  let waiter = null;
  const timers = new Set();
  const later = (ms, fn) => { const tm = setTimeout(() => { timers.delete(tm); if (!stopped) fn(); }, ms); tm.unref?.(); timers.add(tm); };
  try {
    const file = state.configFile();
    let config = {};
    try { config = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
    fs.writeFileSync(file, JSON.stringify({ ...config, wake: { ...(config.wake ?? {}), enabled: true } }, null, 2));
  } catch { return () => {}; }
  const append = (work) => appendTo(root, session, work);
  const woke = (items, ack) => {
    try { state.appendEvent(session.id, { event: 'Wait', phase: 'woke', ids: items.map((d) => d.id) }); } catch { /* observed nothing */ }
    // The turn the wake opens: its reminder carries the markers (delivered), then the answer.
    later(stepMs, () => append((s) => s.promptRaw(wakeText(items, ack)).say('관제탑에서 온 지시를 확인했습니다. 진행합니다.')));
    // The turn's end: the session rests again with a new waiter.
    later(stepMs * 4, () => {
      append((s) => s.end('지시대로 정리했습니다. 다음 지시를 기다립니다.'));
      later(stepMs, arm);
    });
  };
  const poll = async (id) => {
    while (!stopped && waiter === id) {
      let answer;
      try { answer = await desk.pollWake(id, pollMs, { policy: state.config() }); } catch { return; }
      if (stopped || waiter !== id || !answer || typeof answer !== 'object' || answer.exit !== undefined) return;
      const items = Array.isArray(answer.wake?.items) ? answer.wake.items : [];
      if (items.length) { waiter = null; woke(items, answer.wake.ack ?? null); return; }
    }
  };
  // The newest time of the session's main records of a type, in the transcript's own clock (null: none).
  const newest = (type) => {
    let ts = null;
    for (const r of session.records) {
      const at = r.type === type && !r.isSidechain ? Date.parse(r.timestamp) : NaN;
      if (Number.isFinite(at) && (ts === null || at > ts)) ts = at;
    }
    return ts;
  };
  function arm() {
    const id = crypto.randomBytes(16).toString('hex');
    let armed;
    try {
      armed = desk.armWake({ sessionId: session.id, waiter: id, endsOnQuestion: false, background: 0, stopActive: false, ppid: null, pid: null, hardSec: DEMO_HARD_SEC, endKey: null },
        { policy: state.config(), known: true, headless: false, version: session.version, turnTs: newest('assistant'), promptTs: newest('user') });
    } catch { return; }
    if (!armed || typeof armed !== 'object' || armed.exit !== undefined) return;
    waiter = id;
    poll(id);
  }
  arm();
  return () => {
    stopped = true;
    for (const tm of timers) clearTimeout(tm);
    timers.clear();
    if (waiter) { try { desk.wakeDone?.(waiter, 'deadline'); } catch { /* it ends either way */ } }
    waiter = null;
  };
}

/**
 * Keeps one demo session moving so the live view has something to show. A directive the person left it goes in with its
 * next shell command, as a real session's does (`session.mail`: what the desk hands over, once it has waited a while). A
 * stop is taken there too, before any directive (`session.halted`): that call is denied, the turn ends with it and the
 * session moves no more.
 * @returns {() => void} stop function
 */
export function startPulse(root, session, intervalMs = 6000) {
  // What rides with the pulse (writeDemo: the fake waiter of the resting session the demo can wake) starts and stops with it.
  let along = () => {};
  try { along = typeof session.alongside === 'function' ? session.alongside() ?? (() => {}) : () => {}; } catch { /* the pulse goes on alone */ }
  const mail = () => { try { return session.mail?.() ?? []; } catch { return []; } };
  const halted = () => { try { return (session.halted?.() ?? null) !== null; } catch { return false; } };
  const check = { command: 'npx playwright test dashboard --grep keyboard' };
  const steps = [
    (s) => s.tool('Read', { file_path: `${s.cwd}/src/dashboard/SalesChart.tsx` }, { text: '…' }),
    (s) => s.say('포커스 순서를 범례 → 차트 → 표로 맞춥니다.'),
    (s) => s.tool('Edit', { file_path: `${s.cwd}/src/dashboard/SalesChart.tsx`, old_string: 'tabIndex={0}', new_string: 'tabIndex={0}\n  aria-describedby="sales-summary"' }),
    (s) => {
      if (halted()) {
        // Its background agent has reported by then, so what rests is the whole session.
        s.notify(s.agents.at(-1).agentId, { summary: `Agent "${s.agents.at(-1).meta.description}" completed`, delivered: true }).tool('Bash', check, deniedBy(STOPPED));
        return true;
      }
      const items = mail();
      s.tool('Bash', check, { text: '6 passed', ms: 4000 });
      if (items.length) s.directivesIn(items).say('관제탑에서 온 지시를 확인했습니다. 먼저 반영합니다.');
      return false;
    },
    (s) => s.tool('Grep', { pattern: 'outline: none', path: `${s.cwd}/src` }, { text: '2 matches' }),
  ];
  let n = 0;
  const timer = setInterval(() => {
    let over = false;
    appendTo(root, session, (s) => { over = steps[n % steps.length](s) === true; });
    if (over) { clearInterval(timer); restIn(session); }
    n += 1;
  }, intervalMs);
  timer.unref?.();
  return () => { clearInterval(timer); try { along(); } catch { /* stopped either way */ } };
}
