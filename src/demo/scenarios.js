// A believable fleet for `centaur demo`: nine sessions across six projects, one in every state the
// tower distinguishes. All content is invented.
import fs from 'node:fs';
import path from 'node:path';
import { FakeSession, encodeCwd, writeTree } from './fabricate.js';

const MIN = 60_000;
const id = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;
const S = (n, cwd, extra = {}) => new FakeSession({ id: id(n), cwd, start: 0, ...extra });

function explore(s, dir, names, gap = 2500) {
  for (const n of names) s.tool('Read', { file_path: `${dir}/${n}` }, { text: `// ${n}`, ms: gap });
  return s;
}

/** @returns {{sessions: FakeSession[], after:(desk:import('../store/desk.js').Desk, state:import('../store/state.js').State)=>void, pulse:FakeSession}} */
export function buildDemo(now = Date.now()) {
  const sessions = [];

  // 1 ── needs you: an unanswered question ──────────────────────────────────────────────────────
  const shop = '/work/shop-api';
  const s1 = S(1, shop, { branch: 'feat/refund-api', name: 'refund-api' })
    .prompt('결제 모듈을 리팩터링하고 부분 환불 API를 추가해줘. 기존 /charge 응답 형식은 바꾸면 안 돼.')
    .say('먼저 현재 결제 흐름과 테스트 범위를 파악하겠습니다.');
  explore(s1, `${shop}/src/payments`, ['charge.ts', 'gateway.ts', 'ledger.ts']).tool('Grep', { pattern: 'refund', path: `${shop}/src` }, { text: '4 matches' })
    .tick(3 * MIN).say('게이트웨이 호출부를 어댑터로 분리합니다.')
    .tool('Write', { file_path: `${shop}/src/payments/adapter.ts`, content: 'export interface Gateway {\n  charge(): Promise<void>;\n  refund(): Promise<void>;\n}\n' })
    .tool('Edit', { file_path: `${shop}/src/payments/charge.ts`, old_string: 'gateway.post(\n  body\n)', new_string: 'adapter.charge(\n  toChargeRequest(body),\n  idempotencyKey\n)' })
    .tool('Bash', { command: 'npm test -- payments', description: '결제 테스트 실행' }, { text: '42 passing', ms: 38_000 })
    .tick(2 * MIN).say('환불 금액 검증 방식은 정책 결정이 필요합니다.')
    .pending('AskUserQuestion', { questions: [{ question: '부분 환불 금액을 서버에서 원장 기준으로 다시 계산할까요, 아니면 요청 값을 그대로 신뢰할까요?', options: [{ label: '원장 기준 재계산' }, { label: '요청 값 신뢰' }] }] })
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

  // 5 ── your turn: finished, but edited after the last check ───────────────────────────────────
  const docs = '/work/docs-site';
  const s5 = S(5, docs, { branch: 'docs/v2-spec', name: 'api-docs-v2' })
    .prompt('API 문서를 v2 스펙에 맞춰 갱신해줘.')
    .say('스펙 파일과 현재 문서의 차이를 뽑습니다.')
    .tool('Bash', { command: 'node scripts/diff-spec.mjs v1 v2' }, { text: '14 endpoints changed', ms: 3000 })
    .tool('Edit', { file_path: `${docs}/docs/api/orders.md`, old_string: 'v1/orders', new_string: 'v2/orders\n\n> v1은 2027-03에 종료됩니다.' })
    .tool('Edit', { file_path: `${docs}/docs/api/refunds.md`, old_string: 'v1/refunds', new_string: 'v2/refunds' })
    .tool('Bash', { command: 'npm run build' }, { text: 'built in 8.1s', ms: 9000 })
    .tool('Edit', { file_path: `${docs}/docs/api/webhooks.md`, old_string: 'v1/hooks', new_string: 'v2/webhooks\n\n서명 헤더가 바뀌었습니다.' })
    .tool('Edit', { file_path: `${docs}/sidebars.js`, old_string: "'api/hooks'", new_string: "'api/webhooks'" })
    .end('v2 스펙의 14개 엔드포인트 변경을 문서에 반영했습니다. 웹훅 문서는 파일명이 바뀌어 사이드바도 수정했습니다.')
    .endAt(now - 58 * MIN);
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
  const s7 = S(7, shop, { branch: 'chore/ts-migration', name: 'ts-migration', context: 61_000 })
    .prompt('주문 서비스 전체를 TypeScript로 옮겨줘. 한 번에 하나의 모듈씩, 매번 테스트를 통과시키면서.')
    .say('모듈 의존 순서를 정하고 잎 모듈부터 옮깁니다.');
  for (const [i, mod] of ['money', 'address', 'inventory', 'pricing', 'cart'].entries()) {
    s7.tick(6 * MIN).say(`${mod} 모듈을 옮깁니다.`)
      .tool('Read', { file_path: `${shop}/src/orders/${mod}.js` }, { text: '…' })
      .tool('Write', { file_path: `${shop}/src/orders/${mod}.ts`, content: 'export {};\n'.repeat(30 + i * 12) })
      .tool('Bash', { command: 'npx tsc --noEmit' }, i === 3 ? { error: 'Exit code 2\nsrc/orders/pricing.ts(41,7): error TS2322', ms: 16_000 } : { text: '', ms: 15_000 });
    if (i === 3) s7.tool('Edit', { file_path: `${shop}/src/orders/pricing.ts`, old_string: 'rate: any', new_string: 'rate: Decimal' }).tool('Bash', { command: 'npx tsc --noEmit' }, { text: '', ms: 15_000 });
    s7.tool('Bash', { command: 'npm test -- orders' }, { text: `${60 + i * 9} passing`, ms: 40_000 });
    s7.context += 21_000;
  }
  s7.end('잎 모듈 5개를 옮겼고 테스트는 모두 통과합니다. 다음은 checkout과 fulfillment입니다.')
    .tick(14 * MIN).prompt('좋아. 계속 진행해. checkout은 결제 팀 코드와 맞닿아 있으니 공개 타입은 바꾸지 마.')
    .say('checkout 모듈을 옮깁니다. 공개 타입은 그대로 둡니다.')
    .tool('Read', { file_path: `${shop}/src/orders/checkout.js` }, { text: '…' })
    .tool('Write', { file_path: `${shop}/src/orders/checkout.ts`, content: 'export {};\n'.repeat(140) })
    .compact({ preTokens: 182_000 });
  s7.context = 148_000;
  s7.say('fulfillment 모듈을 옮깁니다.')
    .tool('Read', { file_path: `${shop}/src/orders/fulfillment.js` }, { text: '…' })
    .tool('Write', { file_path: `${shop}/src/orders/fulfillment.ts`, content: 'export {};\n'.repeat(90) })
    .tool('Bash', { command: 'npx tsc --noEmit' }, { text: '', ms: 17_000 });
  s7.context = 171_000;
  s7.say('마지막으로 통합 테스트를 돌립니다.').pending('Bash', { command: 'npm test' })
    .endAt(now - 50_000).live('busy');
  sessions.push(s7);

  // 8 ── idle: reviewed days ago ────────────────────────────────────────────────────────────────
  const s8 = S(8, '/work/analytics', { branch: 'main', name: 'weekly-report' })
    .prompt('주간 리포트 쿼리가 느려. 실행 계획을 보고 인덱스를 제안해줘.')
    .tool('Bash', { command: 'psql -c "EXPLAIN ANALYZE SELECT …"' }, { text: 'Seq Scan on events', ms: 8000 })
    .end('events(created_at, account_id) 복합 인덱스를 제안합니다. 예상 실행 시간은 41초에서 0.6초입니다.')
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

  const after = (desk, state) => {
    desk.requestApproval({ sessionId: s6.id, tool: 'Bash', command: 'git push --force-with-lease origin release/2.4', segment: 'git push --force-with-lease origin release/2.4', rule: 'force-push', why: '원격 이력을 덮어씁니다', cwd: app, timeoutSec: 86_400 });
    desk.setNorthStar(s7.id, '주문 서비스를 TypeScript로 이전한다. 모듈 하나씩, 매번 테스트 통과. checkout의 공개 타입은 바꾸지 않는다.');
    desk.queueDirective(s4.id, '같은 테스트를 반복하지 말고 docker compose의 healthcheck 설정부터 확인해줘.');
    state.markSeen(s8.id, Date.parse(s8.records.at(-1).timestamp));
    state.appendEvent(s2.id, { event: 'SessionStart', source: 'startup' });
  };
  return { sessions, after, pulse: s2 };
}

/** Writes the demo fleet into `root` (a fake Claude config dir) and seeds what the human "already did". */
export function writeDemo(root, desk, state, now = Date.now()) {
  const demo = buildDemo(now);
  writeTree(root, demo.sessions);
  demo.after(desk, state);
  return demo;
}

/**
 * Keeps one demo session moving so the live view has something to show.
 * @returns {() => void} stop function
 */
export function startPulse(root, session, intervalMs = 6000) {
  const file = path.join(root, 'projects', encodeCwd(session.cwd), `${session.id}.jsonl`);
  const steps = [
    (s) => s.tool('Read', { file_path: `${s.cwd}/src/dashboard/SalesChart.tsx` }, { text: '…' }),
    (s) => s.say('포커스 순서를 범례 → 차트 → 표로 맞춥니다.'),
    (s) => s.tool('Edit', { file_path: `${s.cwd}/src/dashboard/SalesChart.tsx`, old_string: 'tabIndex={0}', new_string: 'tabIndex={0}\n  aria-describedby="sales-summary"' }),
    (s) => s.tool('Bash', { command: 'npx playwright test dashboard --grep keyboard' }, { text: '6 passed', ms: 4000 }),
    (s) => s.tool('Grep', { pattern: 'outline: none', path: `${s.cwd}/src` }, { text: '2 matches' }),
  ];
  let n = 0;
  const timer = setInterval(() => {
    const before = session.records.length;
    session.clock = Date.now();
    session.openMsg = null;
    steps[n % steps.length](session);
    n += 1;
    try { fs.appendFileSync(file, session.records.slice(before).map((r) => JSON.stringify(r)).join('\n') + '\n'); } catch { /* demo dir removed */ }
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
