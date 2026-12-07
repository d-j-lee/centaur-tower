// Names as a real fleet gives them, for the rack (D79): a 40-character name, and a pair that share everything but the
// last character — branches and worktrees of one repository differ in their tail. Each is in a state that leaves a name
// the least room: waiting on the human (the strip is pulled out of the rack), a report carrying an evidence mark, work
// with the context's figure beside the gauge. Written into a demo tower's root by the layout e2e and by
// test/measure/rack-widths.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { FakeSession, writeTree } from '../../../src/demo/fabricate.js';

const MIN = 60_000;
/** 40 characters. */
export const LONG_NAME = 'feat/settlement-export-streaming-cursors';
/** Told apart by their last character only. */
export const PAIR = ['feat/refund-api-a', 'feat/refund-api-b'];
export const LONG_IDS = {
  long: 'e0000071-de00-4000-8000-000000000071',
  a: 'e0000072-de00-4000-8000-000000000072',
  b: 'e0000073-de00-4000-8000-000000000073',
};
/**
 * Ages a fleet shows its sessions at: how far back (`back`, ms) to write the three sessions for the 40-character name's
 * age to read `ko` (`en`) — one digit and two, minutes, hours and days, the widest label of each language among them
 * (10시간, 25m). writeLongNames(root, Date.now() - back).
 */
export const AGES = [
  { ko: '4분', en: '4m', back: 0 },
  { ko: '25분', en: '25m', back: 21 * MIN },
  { ko: '3시간', en: '3h', back: 176 * MIN },
  { ko: '10시간', en: '10h', back: 596 * MIN },
  { ko: '2일', en: '2d', back: 2876 * MIN },
];

/**
 * Writes the three sessions into `root` (a demo tower's Claude root) with registry entries that name them. The entries
 * are written here, with pids of their own: writeTree numbers its entries from 4100 on every call, and the demo's own
 * sessions hold those.
 * @param {string} root @param {number} [now]
 */
export function writeLongNames(root, now = Date.now()) {
  const cwd = '/work/shop-api';
  const long = new FakeSession({ id: LONG_IDS.long, cwd, start: 0, branch: LONG_NAME })
    .prompt('정산 내보내기를 커서 기반 스트리밍으로 바꿔줘.')
    .say('커서 방식을 정해야 합니다.')
    .pending('AskUserQuestion', { questions: [{ question: '커서를 정산일 기준으로 둘까요, 거래 id 기준으로 둘까요?', header: '커서', multiSelect: false, options: [{ label: '정산일', description: '같은 날의 행을 한 번에 읽습니다.' }, { label: '거래 id', description: '행마다 한 번씩 읽습니다.' }] }] })
    .endAt(now - 4 * MIN);
  const a = new FakeSession({ id: LONG_IDS.a, cwd, start: 0, branch: PAIR[0] })
    .prompt('부분 환불 API의 응답에 남은 금액을 더해줘.')
    .tool('Bash', { command: 'npm test -- refunds' }, { text: '18 passing', ms: 9000 })
    .tool('Edit', { file_path: `${cwd}/src/refunds/respond.ts`, old_string: 'amount', new_string: 'amount, remaining' })
    .end('응답에 remaining을 더했습니다.')
    .endAt(now - 9 * MIN);
  const b = new FakeSession({ id: LONG_IDS.b, cwd, start: 0, branch: PAIR[1], context: 158_000 })
    .prompt('부분 환불 API에 멱등 키를 붙여줘.')
    .say('테스트를 돌립니다.')
    .pending('Bash', { command: 'npm test -- refunds' })
    .endAt(now - 40_000);
  const sessions = [long, a, b];
  writeTree(root, sessions);
  const registry = [[long, 'waiting', 'question'], [a, 'idle', null], [b, 'busy', null]];
  const dir = path.join(root, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  registry.forEach(([s, status, waitingFor], i) => {
    const pid = 9101 + i;
    const at = Date.parse(s.records.at(-1).timestamp);
    fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({
      pid, sessionId: s.id, cwd: s.cwd, startedAt: Date.parse(s.records[0].timestamp), version: s.version, kind: 'interactive',
      entrypoint: s.entrypoint, name: s.branch, status, ...(waitingFor ? { waitingFor } : {}), updatedAt: at, statusUpdatedAt: at,
    }));
  });
  return sessions;
}
