// Interface strings. Korean is the source language; English mirrors it key for key.
import { ko as glanceKo, en as glanceEn } from './strings/glance.js';
import { ko as pageKo, en as pageEn } from './strings/page.js';
import { ko as cockpitKo, en as cockpitEn } from './strings/cockpit.js';
import { ko as feedKo, en as feedEn } from './strings/feed.js';
import { ko as ttyKo, en as ttyEn } from './strings/tty.js';
import { ko as jobsKo, en as jobsEn } from './strings/jobs.js';
import { ko as authKo, en as authEn } from './strings/auth.js';
import { ko as deskKo, en as deskEn } from './strings/desk.js';
import { ko as keysKo, en as keysEn } from './strings/keys.js';
import { ko as mdKo, en as mdEn } from './strings/md.js';
import { ko as assistKo, en as assistEn } from './strings/assist.js';
import { ko as panelsKo, en as panelsEn } from './strings/panels.js';
import { ko as notesKo, en as notesEn } from './strings/notes.js';
import { ko as overlaysKo, en as overlaysEn } from './strings/overlays.js';
import { ko as infoKo, en as infoEn } from './strings/info.js';
import { ko as serverKo, en as serverEn } from './strings/server.js';
import { ko as deliveryKo, en as deliveryEn } from './strings/delivery.js';
import { ko as statesKo, en as statesEn } from './strings/states.js';
import { ko as stopKo, en as stopEn } from './strings/stop.js';
import { ko as answerKo, en as answerEn } from './strings/answer.js';
import { ko as wakeKo, en as wakeEn } from './strings/wake.js';
import { ko as launchKo, en as launchEn } from './strings/launch.js';
import { ko as viewKo, en as viewEn } from './strings/view.js';
import { ko as touchKo, en as touchEn } from './strings/touch.js';
import { ko as pilotKo, en as pilotEn } from './strings/pilot.js';
const KO = {
  'nav.timeline': '타임라인', 'nav.board': '브리핑', 'nav.search': '검색 ( / )', 'nav.lang': 'EN',
  'live.on': '실시간', 'live.off': '연결 끊김', 'live.snapshot': '스냅샷',
  'snapshot.banner': '{at}에 내보낸 스냅샷입니다. 읽기 전용이며 세션에 개입할 수 없습니다.',
  'state.needs_you': '나를 기다림', 'state.working': '작업 중', 'state.your_turn': '내 차례', 'state.idle': '쉬는 중',
  'bay.empty.needs_you': '기다리는 세션이 없습니다.', 'bay.empty.working': '작업 중인 세션이 없습니다.', 'bay.empty.your_turn': '확인할 결과가 없습니다.',
  'bay.more': '{n}개 더 보기', 'bay.less': '접기', 'bay.show': '펼치기', 'bay.hide': '접기',
  'reason.question': '질문', 'reason.plan': '계획 검토', 'reason.permission': '권한 요청', 'reason.approval': '승인 대기', 'reason.waiting': '입력 대기',
  'reason.maybe_blocked': '응답 없음', 'reason.busy': '실행 중', 'reason.recent_activity': '실행 중', 'reason.turn_done': '보고', 'reason.interrupted': '중단됨',
  'reason.reviewed': '확인함', 'reason.parked': '오래됨', 'reason.abandoned': '멈춤', 'reason.empty': '비어 있음',
  'sig.question': '질문', 'sig.plan': '계획 검토', 'sig.permission': '권한 요청', 'sig.approval': '승인 대기', 'sig.waiting': '입력 대기', 'sig.maybe_blocked': '응답 없음(추정)',
  'sig.error_loop': '연속 실패 {n}회', 'sig.blocked_loop': '연속 차단 {n}회', 'sig.context_high': '컨텍스트 {n}%', 'sig.review': '보고 도착', 'sig.failing': '검사 실패 중', 'sig.unverified': '수정 후 미검증',
  'sig.interrupted': '중단됨',
  'basis.observed': '관측',
  'basis.observed.tip': '레지스트리·훅·대기 중인 질문처럼 직접 확인한 근거입니다.', 'basis.inferred.tip': '트랜스크립트 꼬리와 경과 시간으로 추정했거나, 세션 레지스트리가 말하는 상태이지만 그 프로세스가 이 세션의 것인지 확인하지 못했습니다(Windows와 macOS에서는 늘 그렇습니다).',
  'brief.h.needs': '세션 {n}개가 당신을 기다립니다', 'brief.h.work': '기다리는 세션은 없습니다. {n}개가 작업 중입니다', 'brief.h.turn': '확인할 보고가 {n}개 있습니다', 'brief.h.look': '확인할 세션이 {n}개 있습니다', 'brief.h.calm': '지금은 조용합니다',
  'brief.limit.n': '세션 {n}개',
  'brief.sub': '급한 순서대로입니다. 위에서부터 처리하면 됩니다.', 'brief.sub.calm': '주의가 필요한 일이 생기면 여기에 올라옵니다.',
  'brief.timeline': '최근 {h}시간', 'brief.timeline.sub': '세션별 활동',
  'empty.h': '아직 보이는 세션이 없습니다',
  'act.open': '열기', 'act.allow': '허용', 'act.deny': '거부', 'act.seen': '확인함으로 표시', 'act.copy': '재개 명령 복사', 'act.copied': '복사됨', 'act.back': '← 목록',
  'act.send': '지시 남기기', 'act.cancel': '취소', 'act.edit': '고치기', 'act.save': '저장', 'act.raw': '원본', 'act.more': '더 보기', 'act.less': '접기', 'act.close': '닫기',
  'deck.north': '북극성', 'deck.north.first': '첫 프롬프트에서 가져옴', 'deck.north.human': '직접 고정함', 'deck.north.tip': '이 세션이 붙들어야 할 의도입니다. 첫 프롬프트에서 가져온 것은 보여 주기만 합니다. 정책 northStar를 켜면 관제탑이 떠 있는 동안 여기서 고정한 글만, 켠 때에(압축 뒤 · 재개 뒤 · 정해 둔 프롬프트마다) 사실로 세션에 넣고 그때마다 알립니다.',
  'deck.since': '{t}째', 'deck.ago': '{t} 전', 'deck.justNow': '방금',
  'g.context': '컨텍스트', 'g.context.of': '{used} / {window} (창 크기 가정)', 'g.context.exact': '{used} / {window}', 'g.context.measured': '창 {window} · Claude Code가 잰 사용률', 'g.evidence': '검증', 'g.changes': '변경', 'g.changes.v': '파일 {files}개',
  'g.changes.v.min': '파일 {files}개 이상', 'g.changes.min.tip': '셸 명령이 바꾼 파일은 세지 않습니다',
  'g.changes.v.unnamed': '셸 명령만(파일 모름)', 'g.changes.v.unnamed.scratch': '프로젝트는 셸 명령만(파일 모름)',
  'g.changes.unnamed.tip': '파일을 바꾸는 셸 명령만(바뀐 파일은 모름)', 'g.changes.unnamed.scratch.tip': '프로젝트 파일은 셸 명령으로만 바꿈(어느 파일인지 모름)',
  'g.agents.v': '에이전트 {run}/{total} 실행 중',
  'g.cost': '비용',
  'g.errors': '도구 오류',
  'ev.verified': '검증됨', 'ev.stale': '수정 후 미검증', 'ev.none': '검사 없음', 'ev.failing': '실패 중', 'ev.na': '변경 없음',
  'ev.tip': '실제로 실행된 테스트·타입 검사·린트·빌드만 봅니다. 검증됨은 이 세션의 마지막 변경 뒤에 검사가 통과했다는 뜻이지 코드가 옳다는 뜻이 아닙니다. 변경에는 Edit/Write 도구로 한 수정뿐 아니라 셸 명령(sed -i, 리다이렉트 등)과 서브에이전트가 바꾼 파일도 셉니다.',
  'ev.last': '마지막 검사', 'ev.editsAfter': '이후 수정 {n}건',
  'compose.h': '이 세션에 지시 남기기',
  'compose.nohook': '이 세션에서는 Centaur 훅 신호가 아직 관측되지 않았습니다. 훅이 없으면 지시는 대기열에만 남습니다.',
  'compose.ph': '예: 같은 테스트를 반복하지 말고 설정 파일부터 확인해줘', 'dir.pending': '대기 중', 'dir.delivered': '전달됨 · {via}',
  'approval.h': '승인이 필요한 명령', 'approval.note': '거부 사유(선택)', 'approval.note.label': '거부 사유(선택): 거부할 때만 세션에 전해집니다',
  'tab.commands': '명령',
  'turn.continued': '이전 대화에서 이어진 작업', 'turn.noText': '(글 없는 프롬프트)', 'turn.state.open': '진행 중', 'turn.state.waiting': '답을 기다림', 'turn.state.interrupted': '중단됨', 'turn.state.stopped': '멈춤', 'turn.state.done': '완료',
  'turn.tools': '도구 {n}', 'turn.files': '파일 {n}', 'turn.errors': '오류 {n}', 'turn.notRun': '실행되지 않음 {n}', 'turn.thinking': '사고 {t}',
  'phase.fold': '국면 {n}개 접힘', 'phase.compact': '컨텍스트 압축 — 이 지점 이전의 대화가 요약됐습니다 ({n} 토큰)', 'phase.compact.plain': '컨텍스트 압축 — 이 지점 이전의 대화가 요약됐습니다',
  'cls.explore': '탐색', 'cls.edit': '편집', 'cls.run': '실행', 'cls.delegate': '위임', 'cls.ask': '질문', 'cls.skill': '스킬', 'cls.mcp': '외부 도구', 'cls.plan': '계획', 'cls.other': '기타',
  'report.label': 'AI의 보고', 'items.more': '외 {n}건', 'item.running': '실행 중',
  'files.path': '경로', 'files.reads': '읽기', 'files.edits': '수정', 'files.lines': '줄(대략)', 'files.last': '마지막', 'files.empty': '이 세션은 파일을 건드리지 않았습니다.',
  'cmd.all': '전체 {n}', 'cmd.verify': '검증만 {n}', 'cmd.failed': '실패 {n}', 'cmd.cmd': '명령', 'cmd.kind': '종류', 'cmd.time': '소요', 'cmd.result': '결과', 'cmd.ok': '오류 기록 없음', 'cmd.fail': '오류로 끝남 (종료 코드 {n})', 'cmd.fail.plain': '오류로 끝남', 'cmd.denied': '실행되지 않음 (거부됨)', 'cmd.cut': '중간에 끊김', 'cmd.running': '실행 중', 'cmd.bg': '백그라운드', 'cmd.empty': '실행한 명령이 없습니다.',
  'cat.test': '테스트', 'cat.typecheck': '타입 검사', 'cat.lint': '린트', 'cat.build': '빌드', 'cat.git': 'git', 'cat.install': '설치', 'cat.other': '기타',
  'agents.type': '종류', 'agents.what': '맡긴 일', 'agents.status': '상태', 'agents.tools': '도구', 'agents.said': '마지막 말', 'agents.empty': '서브에이전트를 쓰지 않았습니다.',
  'agent.completed': '완료', 'agent.running': '실행 중', 'agent.quiet': '조용함', 'agent.failed': '실패', 'agent.back': '← 상위 세션',
  'tasks.empty': '작업 목록이 없습니다.', 'intent.empty': '사람이 쓴 프롬프트가 없습니다.',
  'raw.h': '원본 레코드', 'raw.line': '{n}번째 줄', 'raw.err': '원본을 불러오지 못했습니다. {why}', 'raw.none': '이 줄에는 레코드가 없습니다.',
  'search.h': '"{q}" 검색 결과 {n}건', 'search.none': '일치하는 내용이 없습니다.',
  'tl.h': '함대 타임라인', 'tl.range': '{h}시간', 'tl.legend.turn': '턴', 'tl.legend.prompt': '사람의 프롬프트', 'tl.legend.error': '도구 오류', 'tl.legend.compact': '컨텍스트 압축', 'tl.empty': '이 구간에 활동한 세션이 없습니다.',
  'err.locked': '잠겨 있습니다. 관제탑을 시작한 터미널에 출력된 링크를 여세요.', 'err.locked.new': '링크가 없거나 이미 썼으면, 관제탑을 띄운 터미널에서 t를 치고 Enter, 화면에 나온 page link 숫자를 치고 Enter를 누르세요(5초 안에). 새 링크가 나옵니다.', 'err.load': '불러오지 못했습니다: {m}', 'err.gone': '이 세션을 찾을 수 없습니다.',
  'reason.turn_failed': '오류로 끝남', 'reason.background': '백그라운드 작업 중', 'reason.rate_limited': '사용 한도로 멈춤', 'reason.headless_done': '-p 실행 끝남',
  'sig.turn_failed': '오류로 턴이 끝남', 'sig.unclear': '검사 결과 가려짐',
  'sig.rate_limited': '사용 한도로 멈춤', 'sig.rate_limited.until': '사용 한도로 멈춤 · {at}에 풀림',
  'ev.unclear': '결과 가려짐', 'ev.unclear.tip': '검사는 돌았지만 기록만으로는 통과했는지 알 수 없습니다. 뒤의 무언가가 줄의 종료 코드를 정했거나(pipefail 없는 파이프, `||`, `;`, `&`, 끝날 때 종료하는 trap, 기다리지 않는 setsid), 줄이 grep이나 git diff 같은 명령으로 끝나 Claude Code가 종료 코드 1을 오류로 적지 않습니다.',
  'flag.directive': '지시 {n}', 'flag.hook': '훅 연결됨',
  'dir.claimed': '전달 중 · {via}', 'dir.stale': '관제탑 재시작으로 무효 — 다시 보내세요', 'dir.undelivered': '전달 확인 실패', 'dir.cancelled': '취소됨',
  'approval.full': '실행하려는 명령 전체 · {n}자', 'approval.rule': '걸린 규칙', 'approval.restrict': '허용해도 Claude Code 자체의 권한 규칙은 그대로 적용됩니다. 관제탑은 막을 수만 있습니다.',
  'policy.changed': '게이트 정책 파일(config.json)이 관제탑 실행 중에 바뀌었습니다. 직접 바꾼 것이 아니라면 내용을 확인하세요.', 'policy.ack': '확인했음',
  'phase.steer': '중간 지시', 'item.orphan': '답 없이 넘어감',
  'watch.tip': '이 탭이 보이거나 관제 터미널을 쓰는 동안에만 승인 게이트가 관제탑에서 기다립니다.',
  't.now': '방금', 't.s': '{n}초', 't.m': '{n}분', 't.h': '{n}시간', 't.d': '{n}일', 't.ms': '{m}분 {s}초', 't.hm': '{h}시간 {m}분', 't.lt1s': '1초 미만',
  'live.connecting': '연결 중', 'rack.label': '세션', 'act.confirm': '확인',
  'offline.banner': '관제탑이 응답하지 않습니다. {at}에 마지막으로 받은 상태를 보여 주고 있고, 지시, 북극성, 승인은 보낼 수 없습니다. 관제탑이 다시 응답하면 이 화면은 저절로 돌아옵니다. 관제탑을 새로 띄웠으면 새 링크가 필요합니다.',
  'offline.held': '관제탑이 응답하지 않아 지금은 보낼 수 없습니다. 다시 응답하면 보낼 수 있습니다. 관제탑을 새로 띄웠으면 새 링크가 필요합니다.',
  // Hooks skipped this tower after it did not answer in time (health.hooks.unanswered; approvals.js skippedWords).
  'pg.hooks.skipped': '훅이 {at}부터 {s}초 동안 이 관제탑을 건너뛰었습니다: 제때 답하지 않았습니다. 그동안 게이트에 걸린 명령은 터미널에서 물었고, 멈춤과 지시는 세션에 닿지 않았습니다.',
  'pg.hooks.skipped.control': '훅이 {at}부터 {s}초 동안 이 관제탑을 건너뛰었습니다: 제때 답하지 않았습니다. 그동안 멈춤과 지시는 세션에 닿지 않았습니다.',
  'err.restarted': '이 화면의 접근 토큰이 더 이상 통하지 않아 잠겼습니다. 관제탑이 다시 시작되었거나 토큰이 바뀌었습니다. 다시 시작했다면 터미널에 새로 출력된 링크를 여세요.',
  'err.locked.how': '관제 터미널(cockpit)이 띄운 관제탑이면 거기서 세션을 고르고 o를 누른 뒤 화면에 나온 숫자를 치세요. 링크를 이 탭의 주소창에 붙여 넣어도 됩니다. 접근 토큰은 관제탑이 시작할 때와 토큰을 바꿀 때 새로 만들어집니다.',
  'err.unreachable': '관제탑이 응답하지 않습니다. 다시 연결된 뒤에 한 번 더 시도하세요.', 'err.internal': '관제탑 안에서 오류가 났습니다. 관제탑을 실행한 터미널의 출력을 확인하세요.', 'err.refused': '관제탑이 요청을 받지 않았습니다: {m}',
  'err.unloaded.h': '이 세션을 지금 불러올 수 없습니다', 'err.unloaded.p': '관제탑이 응답하지 않습니다. 다시 연결되면 저절로 불러옵니다.',
  'dock.label': '승인 요청', 'dock.h': '승인을 기다리는 명령', 'dock.live': '승인을 기다리는 명령 {n}건', 'dock.show': '검토하기',
  'approval.part': '규칙에 걸린 부분', 'approval.scroll': '상자 안에서 스크롤하면 끝까지 볼 수 있습니다', 'approval.agent': '서브에이전트가 요청',
  'approval.gone': '이 요청은 더 이상 기다리고 있지 않습니다. 방금 누른 결정은 전달되지 않았습니다.',
  'approval.left': '여기서 {s}초 안에 결정이 나지 않았습니다.', 'approval.waited.more': '기다림이 끝난 요청 {n}개 더',
  'approval.was.withdrawn': '세션이 기다리기를 멈추고 터미널의 권한 프롬프트로 돌아갔습니다.', 'approval.was.allow': '이미 허용으로 결정돼 있었습니다.', 'approval.was.deny': '이미 거부로 결정돼 있었습니다.',
  'approval.err': '결정을 전하지 못했습니다. {why}',
  'gate.why.force-push': '원격 이력을 덮어씁니다.', 'gate.why.delete-remote': '원격의 브랜치, 저장소 또는 릴리스를 지웁니다.', 'gate.why.discard-changes': '커밋하지 않은 변경이나 브랜치가 사라집니다.',
  'gate.why.recursive-delete': '파일이나 디스크 · 볼륨을 되돌릴 수 없게 지웁니다.', 'gate.why.merge-pr': '풀 리퀘스트를 기준 브랜치에 병합합니다.', 'gate.why.publish': '패키지, 이미지 또는 릴리스를 바깥에 공개합니다.',
  'gate.why.infra-destroy': '운영 중인 인프라를 지웁니다.', 'gate.why.drop-data': '데이터를 지웁니다.', 'gate.why.mcp-destructive': '이름으로 보아 삭제 · 병합 · 공개 · 배포 도구입니다.',
  'deck.north.unconfirmed': '관제탑이 다시 시작되기 전에 고정한 내용입니다. 확인하기 전에는 세션에 적용되지 않습니다.',
  'north.err': '저장하지 못했습니다. {why}', 'north.count': '{n} / {max}자', 'north.clipped': '원문이 {max}자를 넘어 앞부분만 가져왔습니다.',
  'compose.err': '보내지 못했습니다. {why}', 'resume.failed': '복사하지 못했습니다. 직접 선택해 복사하세요.',
  'ev.check.pass': '{what} 통과', 'ev.check.old': '{what} 통과(그 뒤 파일이 바뀜)', 'ev.check.fail': '{what} 실패', 'ev.check.masked': '{what} 결과 가려짐',
  'ev.what.test': '테스트', 'ev.what.typecheck': '타입 검사', 'ev.what.lint': '린트', 'ev.what.build': '빌드', 'ev.byAgent': '서브에이전트가 실행',
  'ev.stale.mark': '수정 후 미검증 — 마지막 변경 뒤에는 검사가 돌지 않았습니다', 'ev.none.mark': '검사 없음 — 파일은 바뀌었는데 검사가 한 번도 관측되지 않았습니다', 'ev.unclear.mark': '결과 가려짐 — 검사는 돌았지만 통과했는지 알 수 없습니다',
  'ev.failing.mark': '실패 중 — 한 종류(테스트 · 타입 검사 · 린트 · 빌드)의 마지막 검사가 실패했습니다',
  'legend.h': '표식', 'legend.directive': '전달을 기다리는 지시', 'strip.error': '읽지 못함',
  'empty.noroot.h': '프로젝트 디렉터리를 찾지 못했습니다', 'empty.noroot.p': 'Claude Code가 세션을 기록하는 곳으로, 이 PC에서 Claude Code를 한 번 실행하면 생깁니다. 설정 디렉터리가 다른 곳에 있으면 관제탑을 --root <경로>로 다시 시작하세요.',
  'empty.archived.h': '오래된 세션 {n}개가 보관돼 있습니다', 'empty.archived.p': '한동안 움직이지 않은 세션은 보드에 올리지 않습니다. 목록에서 열면 보드에 다시 올라옵니다.',
  'archive.open': '보관된 세션 보기', 'archive.h': '보관된 세션', 'archive.p': '오래 움직이지 않아 보드에서 내린 세션입니다. 열면 기록을 읽어 들이고 보드에 다시 올립니다.',
  'archive.session': '세션', 'archive.project': '프로젝트 디렉터리', 'archive.last': '마지막 활동', 'archive.size': '크기', 'archive.empty': '보관된 세션이 없습니다.', 'archive.err': '목록을 불러오지 못했습니다. {why}',
  'policy.problems': 'config.json에 문제가 있습니다. 적은 대로가 아니라 기본값이 적용되고 있을 수 있습니다.',
  'state.unwritable': '상태 디렉터리에 쓸 수 없습니다. 지시, 북극성, 승인 기록이 저장되지 않을 수 있습니다. 디스크 공간과 권한을 확인하세요.',
  // tower.json could not be written, so no hook finds this tower (health.state.found): words.js unfoundWords.
  'state.notFound': '훅이 이 관제탑을 찾지 못합니다', 'state.notFound.gate': '승인 게이트가 여기서 묻지 않고, 멈춤도 지시도 세션에 가지 않습니다',
  'state.notFound.left': '남은 것은 Claude Code 자신의 권한 확인뿐입니다', 'state.notFound.look': '디스크 공간과 상태 디렉터리의 tower.json을 확인하세요',
  'state.foundAgain': '훅이 이 관제탑을 다시 찾습니다',
  'deck.error': '이 세션의 기록을 읽다가 실패했습니다. 화면의 내용은 마지막으로 읽은 데까지입니다.', 'deck.records': '해석하지 못한 레코드 {n}개. 요약에 빠진 것이 있을 수 있습니다.',
  'brief.timeline.any': '최근 활동',
  'turn.wake.task_done': '백그라운드 작업이 끝나 이어진 턴', 'turn.wake.peer': '다른 에이전트나 세션이 보낸 메시지로 시작된 턴', 'turn.wake.peer.handback': '서브에이전트의 결과를 받아 이어진 턴', 'turn.wake.schedule': '예약된 확인으로 시작된 턴', 'turn.wake.other': '자동으로 시작된 턴',
  'turn.wake.ci_review': 'PR·CI 알림으로 시작된 턴', 'turn.wake.monitor': '모니터가 본 사건으로 시작된 턴', 'turn.wake.restart': '컨테이너가 다시 시작되어 이어진 턴',
  'search.more': '결과가 더 있습니다. 검색어를 더 구체적으로 적어 보세요.', 'search.short.h': '"{q}" 검색', 'search.short': '검색어는 두 글자 이상이어야 합니다. 한글처럼 한 글자가 낱말이 되는 문자는 한 글자도 됩니다.',
  'search.agent': '서브에이전트', 'search.err': '검색하지 못했습니다. {why}',
  'err.code.too_long': '너무 깁니다. {limit}자까지 보낼 수 있습니다.', 'err.code.body_too_large': '관제탑이 한 번에 받는 크기를 넘었습니다. 글을 줄여 다시 보내세요.', 'err.code.not_pending': '더 이상 기다리고 있지 않습니다. 이미 처리됐거나 취소됐습니다.', 'err.code.unknown_session': '관제탑이 이 세션을 알지 못합니다.',
  'err.code.not_pinned': '이 세션에는 고정한 북극성이 없습니다.', 'err.code.read_only': '이 관제탑은 읽기 전용이라 여기서는 바꿀 수 없습니다.', 'err.code.limit': '기다리는 것이 너무 많아 더 받을 수 없습니다. 먼저 있는 것을 처리한 뒤 다시 시도하세요.',
  'tl.err': '타임라인을 불러오지 못했습니다. {why}',
  'turn.wake.task_done.failed': '백그라운드 작업이 실패해 이어진 턴', 'turn.wake.task_done.update': '백그라운드 작업의 알림으로 이어진 턴',
  'turn.wake.tower': '관제탑이 깨워 시작된 턴',
  'g.context.tip': '창 크기는 추정입니다. Claude Code가 트랜스크립트에 남기지 않아 관제탑이 가정한 값입니다.',
  'ev.run.failing': '실패한 검사', 'ev.run.verified': '통과한 검사', 'ev.run.stale': '마지막으로 통과한 검사', 'ev.run.unclear': '결과가 가려진 검사', 'ev.editsAfter.min': '이후 수정 {n}건 이상',
  'run.workflow': '워크플로 실행', 'run.other': '백그라운드 작업', 'run.since': '{t} 시작',
  'mark.tip': '보이지 않는 문자입니다. 둘레 글자가 그려지는 순서나 줄을 바꿀 수 있어 코드 포인트로 보여 줍니다. 원래 글에는 이 문자가 그대로 들어 있습니다.',
  'w.you': '나', 'w.steer': '나 (작업 중에)', 'w.skipped': '앞선 국면 {n}개는 생략했습니다', 'w.report': '보고', 'w.noReport': '보고 없이 끝났습니다', 'w.failed': '턴 실패',
  'w.pass': '{what} 통과', 'w.fail': '{what} 실패', 'w.masked': '{what} 결과가 가려짐', 'w.elsewhere': '다른 트리', 'w.agent': '서브에이전트',
  'w.waiting': '{dir}에서 세션을 기다립니다. 이 폴더에서 Claude Code를 시작하면 여기에 나타납니다.', 'w.waiting.all': '최근 세션이 없습니다. Claude Code를 시작하면 여기에 나타납니다.', 'w.waiting.short': '세션을 기다리는 중',
  'w.hint': '모든 세션을 따라가려면 centaur watch --all, 한 세션만 보려면 --session <id>', 'w.noSession': '세션 {id}를 찾지 못했습니다.',
  'w.following': '── 여기부터 실시간 · 세션 {n}개 · 끝내려면 Ctrl+C ──', 'w.error': '읽다가 오류가 났습니다',
};

const EN = {
  'nav.timeline': 'Timeline', 'nav.board': 'Briefing', 'nav.search': 'Search ( / )', 'nav.lang': '한국어',
  'live.on': 'Live', 'live.off': 'Disconnected', 'live.snapshot': 'Snapshot',
  'snapshot.banner': 'Snapshot exported {at}. Read-only: you cannot intervene in sessions from here.',
  'state.needs_you': 'Needs you', 'state.working': 'Working', 'state.your_turn': 'Your turn', 'state.idle': 'Idle',
  'bay.empty.needs_you': 'Nothing is waiting for you.', 'bay.empty.working': 'Nothing is running.', 'bay.empty.your_turn': 'No results to review.',
  'bay.more': 'Show {n} more', 'bay.less': 'Show fewer', 'bay.show': 'Show', 'bay.hide': 'Hide',
  'reason.question': 'Question', 'reason.plan': 'Plan review', 'reason.permission': 'Permission', 'reason.approval': 'Approval', 'reason.waiting': 'Waiting for input',
  'reason.maybe_blocked': 'No response', 'reason.busy': 'Running', 'reason.recent_activity': 'Running', 'reason.turn_done': 'Report', 'reason.interrupted': 'Interrupted',
  'reason.reviewed': 'Reviewed', 'reason.parked': 'Old', 'reason.abandoned': 'Stopped', 'reason.empty': 'Empty',
  'sig.question': 'Question', 'sig.plan': 'Plan review', 'sig.permission': 'Permission', 'sig.approval': 'Approval', 'sig.waiting': 'Waiting for input', 'sig.maybe_blocked': 'No response (inferred)',
  'sig.error_loop': '{n} failures in a row', 'sig.blocked_loop': '{n} calls blocked in a row', 'sig.context_high': 'Context {n}%', 'sig.review': 'Report ready', 'sig.failing': 'Checks failing', 'sig.unverified': 'Unchecked edits',
  'sig.interrupted': 'Interrupted',
  'basis.observed': 'observed',
  'basis.observed.tip': 'Seen directly: the session registry, a hook, or a pending question.', 'basis.inferred.tip': 'Estimated from the end of the transcript and elapsed time, or what the session registry says while its process cannot be confirmed as this session\'s (always so on Windows and macOS).',
  'brief.h.needs': '{n} session(s) are waiting for you', 'brief.h.work': 'Nothing is waiting. {n} session(s) are working', 'brief.h.turn': '{n} report(s) to review', 'brief.h.look': '{n} session(s) to look at', 'brief.h.calm': 'All quiet',
  'brief.limit.n': '{n} sessions',
  'brief.sub': 'Most urgent first. Work from the top.', 'brief.sub.calm': 'Anything that needs your attention will show up here.',
  'brief.timeline': 'Last {h} hours', 'brief.timeline.sub': 'activity per session',
  'empty.h': 'No sessions yet',
  'act.open': 'Open', 'act.allow': 'Allow', 'act.deny': 'Deny', 'act.seen': 'Mark as reviewed', 'act.copy': 'Copy resume command', 'act.copied': 'Copied', 'act.back': '← All sessions',
  'act.send': 'Leave directive', 'act.cancel': 'Cancel', 'act.edit': 'Edit', 'act.save': 'Save', 'act.raw': 'Raw', 'act.more': 'Show more', 'act.less': 'Show less', 'act.close': 'Close',
  'deck.north': 'North star', 'deck.north.first': 'taken from the first prompt', 'deck.north.human': 'pinned by you', 'deck.north.tip': 'The intent this session holds on to. One taken from the first prompt is only shown. Turned on in the northStar policy, while the tower runs, only a goal pinned here goes into the session, as a fact, at the points it was turned on for (after compaction, on resume, every N prompts), and each time is shown.',
  'deck.since': 'for {t}', 'deck.ago': '{t} ago', 'deck.justNow': 'just now',
  'g.context': 'Context', 'g.context.of': '{used} of {window} (assumed window)', 'g.context.exact': '{used} of {window}', 'g.context.measured': '{window} window · as Claude Code measured it', 'g.evidence': 'Verification', 'g.changes': 'Changes', 'g.changes.v': '{files} file(s)',
  'g.changes.v.min': 'at least {files} file(s)', 'g.changes.min.tip': 'Files changed by shell commands are not counted',
  'g.changes.v.unnamed': 'shell only (files unknown)', 'g.changes.v.unnamed.scratch': 'project: shell only (files unknown)',
  'g.changes.unnamed.tip': 'only shell commands that change files (which files is not known)', 'g.changes.unnamed.scratch.tip': 'project files changed only by shell commands (which files is not known)',
  'g.agents.v': 'agents {run} of {total} running',
  'g.cost': 'Cost',
  'g.errors': 'Tool errors',
  'ev.verified': 'Verified', 'ev.stale': 'Unchecked edits', 'ev.none': 'No checks run', 'ev.failing': 'Failing', 'ev.na': 'No changes',
  'ev.tip': 'Counts only tests, type checks, linters and builds that actually ran. Verified means a check passed after this session\'s last change, not that the code is right. Changes made by shell commands (sed -i, redirects) and by subagents count too, not only the Edit/Write tools.',
  'ev.last': 'Last check', 'ev.editsAfter': '{n} edit(s) since',
  'compose.h': 'Leave a directive for this session',
  'compose.nohook': 'No Centaur hook signal has been seen from this session yet. Without hooks a directive stays in the queue.',
  'compose.ph': 'e.g. Stop re-running the same test and check the config file first', 'dir.pending': 'pending', 'dir.delivered': 'delivered · {via}',
  'approval.h': 'A command needs your approval', 'approval.note': 'Deny reason', 'approval.note.label': 'Reason for denying (optional): sent to the session only with a deny',
  'tab.commands': 'Commands',
  'turn.continued': 'Work continued from an earlier conversation', 'turn.noText': '(prompt without text)', 'turn.state.open': 'in progress', 'turn.state.waiting': 'waiting for an answer', 'turn.state.interrupted': 'interrupted', 'turn.state.stopped': 'stopped', 'turn.state.done': 'done',
  'turn.tools': '{n} tools', 'turn.files': '{n} files', 'turn.errors': '{n} errors', 'turn.notRun': '{n} not run', 'turn.thinking': 'thinking {t}',
  'phase.fold': '{n} phases folded', 'phase.compact': 'Context compacted — everything before this point was summarised ({n} tokens)', 'phase.compact.plain': 'Context compacted — everything before this point was summarised',
  'cls.explore': 'Explore', 'cls.edit': 'Edit', 'cls.run': 'Run', 'cls.delegate': 'Delegate', 'cls.ask': 'Ask', 'cls.skill': 'Skill', 'cls.mcp': 'External tool', 'cls.plan': 'Plan', 'cls.other': 'Other',
  'report.label': "The AI's report", 'items.more': '+{n} more', 'item.running': 'running',
  'files.path': 'Path', 'files.reads': 'Reads', 'files.edits': 'Edits', 'files.lines': 'Lines (approx.)', 'files.last': 'Last', 'files.empty': 'This session touched no files.',
  'cmd.all': 'All {n}', 'cmd.verify': 'Checks {n}', 'cmd.failed': 'Failed {n}', 'cmd.cmd': 'Command', 'cmd.kind': 'Kind', 'cmd.time': 'Took', 'cmd.result': 'Result', 'cmd.ok': 'no error recorded', 'cmd.fail': 'ended with an error (exit code {n})', 'cmd.fail.plain': 'ended with an error', 'cmd.denied': 'did not run (denied)', 'cmd.cut': 'cut off', 'cmd.running': 'running', 'cmd.bg': 'background', 'cmd.empty': 'No commands were run.',
  'cat.test': 'test', 'cat.typecheck': 'typecheck', 'cat.lint': 'lint', 'cat.build': 'build', 'cat.git': 'git', 'cat.install': 'install', 'cat.other': 'other',
  'agents.type': 'Type', 'agents.what': 'Brief', 'agents.status': 'Status', 'agents.tools': 'Tools', 'agents.said': 'Last words', 'agents.empty': 'No subagents were used.',
  'agent.completed': 'done', 'agent.running': 'running', 'agent.quiet': 'quiet', 'agent.failed': 'failed', 'agent.back': '← Parent session',
  'tasks.empty': 'No task list.', 'intent.empty': 'No human prompts.',
  'raw.h': 'Raw records', 'raw.line': 'line {n}', 'raw.err': 'Could not load the raw records. {why}', 'raw.none': 'There is no record at these lines.',
  'search.h': '{n} result(s) for "{q}"', 'search.none': 'Nothing matches.',
  'tl.h': 'Fleet timeline', 'tl.range': '{h}h', 'tl.legend.turn': 'turn', 'tl.legend.prompt': 'human prompt', 'tl.legend.error': 'tool error', 'tl.legend.compact': 'context compaction', 'tl.empty': 'No session was active in this window.',
  'err.locked': 'Locked. Open the link printed in the terminal where the tower was started.', 'err.locked.new': 'With no link, or one already used: in the terminal running the tower, type t and Enter, then the digit it shows for a page link and Enter (within 5 seconds). It prints a new one.', 'err.load': 'Could not load: {m}', 'err.gone': 'This session could not be found.',
  'reason.turn_failed': 'Ended on an error', 'reason.background': 'Background work running', 'reason.rate_limited': 'Stopped by a usage limit', 'reason.headless_done': '-p run finished',
  'sig.turn_failed': 'Turn ended on an error', 'sig.unclear': 'Check result hidden',
  'sig.rate_limited': 'Stopped by a usage limit', 'sig.rate_limited.until': 'Stopped by a usage limit · lifts at {at}',
  'ev.unclear': 'Result hidden', 'ev.unclear.tip': 'A check ran, but the record alone does not say whether it passed: something after it decided the line\'s exit status (a pipe without pipefail, `||`, `;`, `&`, a trap that exits, a setsid that does not wait), or the line ends in a command such as grep or git diff, where Claude Code does not record exit code 1 as an error.',
  'flag.directive': '{n} directive(s)', 'flag.hook': 'hooks connected',
  'dir.claimed': 'delivering · {via}', 'dir.stale': 'invalidated by a tower restart — send it again', 'dir.undelivered': 'delivery not confirmed', 'dir.cancelled': 'cancelled',
  'approval.full': 'The whole command · {n} characters', 'approval.rule': 'Rule', 'approval.restrict': "Allowing still leaves Claude Code's own permission rules in force. The tower can only block.",
  'policy.changed': 'The gate policy file (config.json) changed while the tower was running. If that was not you, check it.', 'policy.ack': 'Acknowledged',
  'phase.steer': 'Mid-turn steer', 'item.orphan': 'left unanswered',
  'watch.tip': 'The approval gate waits in the tower only while this tab is visible or a cockpit is in use.',
  't.now': 'now', 't.s': '{n}s', 't.m': '{n}m', 't.h': '{n}h', 't.d': '{n}d', 't.ms': '{m}m {s}s', 't.hm': '{h}h {m}m', 't.lt1s': '<1s',
  'live.connecting': 'Connecting', 'rack.label': 'Sessions', 'act.confirm': 'Confirm',
  'offline.banner': 'The tower is not answering. This is the last known state, from {at}. Directives, the north star and approvals cannot be sent meanwhile. If the tower answers again, the page comes back by itself. If it was started anew, a new link is needed.',
  'offline.held': 'The tower is not answering, so this cannot be sent right now. It can be if the tower answers again. If it was started anew, a new link is needed.',
  'pg.hooks.skipped': 'Hooks skipped this tower for {s} s from {at}: it did not answer in time; gated commands asked in the terminal, and stops and directives did not reach the sessions.',
  'pg.hooks.skipped.control': 'Hooks skipped this tower for {s} s from {at}: it did not answer in time; stops and directives did not reach the sessions meanwhile.',
  'err.restarted': 'This page\'s access token no longer works, so the page is locked: the tower was restarted, or its token was rotated. If it was restarted, open the link it printed this time.',
  'err.locked.how': 'If a cockpit started the tower, pick a session there, press o and type the code it shows. Pasting the link into this tab works too. The access token is new each time the tower starts and each time it is rotated.',
  'err.unreachable': 'The tower is not answering. Try again once it is back.', 'err.internal': 'The tower hit an internal error. Check the output of the terminal it runs in.', 'err.refused': 'The tower refused the request: {m}',
  'err.unloaded.h': 'This session cannot be loaded right now', 'err.unloaded.p': 'The tower is not answering. It loads by itself once the tower is back.',
  'dock.label': 'Approval requests', 'dock.h': 'waiting for your approval', 'dock.live': '{n} command(s) waiting for your approval', 'dock.show': 'Review',
  'approval.part': 'The part that matched the rule', 'approval.scroll': 'scroll inside the box to read all of it', 'approval.agent': 'asked by a subagent',
  'approval.gone': 'This request is no longer waiting. The decision you just made was not delivered.',
  'approval.left': 'No decision here within {s}s.', 'approval.waited.more': '{n} more request(s) whose wait ran out',
  'approval.was.withdrawn': 'The session stopped waiting and went back to the permission prompt in its terminal.', 'approval.was.allow': 'It had already been allowed.', 'approval.was.deny': 'It had already been denied.',
  'approval.err': 'The decision was not delivered. {why}',
  'gate.why.force-push': 'Overwrites history on the remote.', 'gate.why.delete-remote': 'Deletes a branch, repository or release on the remote.', 'gate.why.discard-changes': 'Uncommitted changes or a branch would be lost.',
  'gate.why.recursive-delete': 'Deletes files, or wipes a disk or volume, for good.', 'gate.why.merge-pr': 'Merges a pull request into its base branch.', 'gate.why.publish': 'Publishes a package, image or release to the outside world.',
  'gate.why.infra-destroy': 'Deletes live infrastructure.', 'gate.why.drop-data': 'Deletes data.', 'gate.why.mcp-destructive': 'Its name says it deletes, merges, publishes or deploys.',
  'deck.north.unconfirmed': 'Pinned before the tower restarted — not in force until you confirm it.',
  'north.err': 'Could not save. {why}', 'north.count': '{n} / {max} characters', 'north.clipped': 'The original is longer than {max} characters, so only its beginning was brought in.',
  'compose.err': 'Could not send. {why}', 'resume.failed': 'Could not copy. Select the text and copy it yourself.',
  'ev.check.pass': '{what} passed', 'ev.check.old': '{what} passed before the last change', 'ev.check.fail': '{what} failed', 'ev.check.masked': '{what}: result hidden',
  'ev.what.test': 'tests', 'ev.what.typecheck': 'type check', 'ev.what.lint': 'lint', 'ev.what.build': 'build', 'ev.byAgent': 'run by a subagent',
  'ev.stale.mark': 'Unchecked edits — no check has run since the last change', 'ev.none.mark': 'No checks run — files changed and no check was ever observed', 'ev.unclear.mark': 'Result hidden — a check ran, but whether it passed is unknown',
  'ev.failing.mark': 'Failing — the latest check of a kind (tests, type check, lint, build) failed',
  'legend.h': 'Marks', 'legend.directive': 'directive waiting to be delivered', 'strip.error': 'Could not be read',
  'empty.noroot.h': 'The projects directory was not found', 'empty.noroot.p': 'This is where Claude Code records its sessions; it appears once Claude Code has run on this computer. If your config directory is somewhere else, restart the tower with --root <path>.',
  'empty.archived.h': '{n} older session(s) are archived', 'empty.archived.p': 'Sessions that have not moved for a while are kept off the board. Opening one from the list puts it back.',
  'archive.open': 'Show archived sessions', 'archive.h': 'Archived sessions', 'archive.p': 'Sessions taken off the board because they have not moved for a long time. Opening one reads its transcript and puts it back on the board.',
  'archive.session': 'Session', 'archive.project': 'Project directory', 'archive.last': 'Last activity', 'archive.size': 'Size', 'archive.empty': 'No archived sessions.', 'archive.err': 'Could not load the list. {why}',
  'policy.problems': 'config.json has problems — defaults may be in force instead of what it says.',
  'state.unwritable': 'The state directory cannot be written. Directives, the north star and approval records may not be saved. Check disk space and permissions.',
  'state.notFound': 'Hooks cannot find this tower', 'state.notFound.gate': 'the approval gate asks nothing here, and no stop and no directive reaches a session',
  'state.notFound.left': 'only Claude Code\'s own permission prompts remain', 'state.notFound.look': 'check disk space and tower.json in the state directory',
  'state.foundAgain': 'Hooks find this tower again',
  'deck.error': 'Reading the transcript of this session failed. What is shown stops where reading last worked.', 'deck.records': '{n} record(s) could not be interpreted. The summary may be missing something.',
  'brief.timeline.any': 'Recent activity',
  'turn.wake.task_done': 'Started when a background task finished', 'turn.wake.peer': 'Started by a message from another agent or session', 'turn.wake.peer.handback': 'Started when a subagent handed back its result', 'turn.wake.schedule': 'Started by a scheduled check-in', 'turn.wake.other': 'Started automatically',
  'turn.wake.ci_review': 'Started by a PR or CI notification', 'turn.wake.monitor': 'Started by an event a monitor saw', 'turn.wake.restart': 'Started after the container restarted',
  'search.more': 'More results exist — refine the search.', 'search.short.h': 'Search for "{q}"', 'search.short': 'A query needs at least two characters. One is enough for a character that is a word by itself, such as a Korean syllable.',
  'search.agent': 'subagent', 'search.err': 'Could not search. {why}',
  'err.code.too_long': 'It is too long: the tower takes up to {limit} characters.', 'err.code.body_too_large': 'It is larger than the tower takes in one request. Shorten it and send it again.', 'err.code.not_pending': 'It is no longer waiting: it was already handled or cancelled.', 'err.code.unknown_session': 'The tower does not know this session.',
  'err.code.not_pinned': 'Nothing is pinned for this session.', 'err.code.read_only': 'This tower is read-only, so nothing can be changed from here.', 'err.code.limit': 'Too much is already waiting, so the tower cannot take more. Deal with what is there, then try again.',
  'tl.err': 'Could not load the timeline. {why}',
  'turn.wake.task_done.failed': 'Started when a background task failed', 'turn.wake.task_done.update': 'Started by an update from a background task',
  'turn.wake.tower': 'Started when the tower woke it',
  'g.context.tip': 'The window size is an estimate: Claude Code does not write it into the transcript, so the tower assumes one.',
  'ev.run.failing': 'Failing check', 'ev.run.verified': 'Passing check', 'ev.run.stale': 'Last passing check', 'ev.run.unclear': 'Check with a hidden result', 'ev.editsAfter.min': 'at least {n} edit(s) since',
  'run.workflow': 'Workflow run', 'run.other': 'Background work', 'run.since': 'started {t}',
  'mark.tip': 'An invisible character, shown by its code point: it can change the order or the lines in which the text around it is drawn. The text holds the character itself.',
  'w.you': 'You', 'w.steer': 'You (mid-turn)', 'w.skipped': '{n} earlier phase(s) left out', 'w.report': 'Report', 'w.noReport': 'Ended without a report', 'w.failed': 'Turn failed',
  'w.pass': '{what} passed', 'w.fail': '{what} failed', 'w.masked': '{what} result hidden', 'w.elsewhere': 'another tree', 'w.agent': 'subagent',
  'w.waiting': 'Waiting for a session in {dir}. Start Claude Code in this folder and it shows up here.', 'w.waiting.all': 'No recent session. Start Claude Code and it shows up here.', 'w.waiting.short': 'Waiting for a session',
  'w.hint': 'To follow every session: centaur watch --all. To follow one: --session <id>', 'w.noSession': 'No session {id}.',
  'w.following': '── Live from here · {n} session(s) · Ctrl+C to quit ──', 'w.error': 'Reading failed',
};

// What t() reads: i18n.js's own words above, then each feature file's (no key is in two). One Object.assign per language
// and no spreads in the literals above: V8 builds an object literal with two dozen spreads key by key, about 40 ms at
// import (measured, D108), which every surface and every status line run paid. KO and EN stay plain literals
// because the strings check reads them as text (scripts/string-use.js).
const TABLES = {
  ko: Object.assign({}, KO, feedKo, ttyKo, jobsKo, authKo, deskKo, keysKo, mdKo, assistKo, glanceKo, pageKo, cockpitKo, panelsKo, notesKo, overlaysKo, infoKo, serverKo, deliveryKo, statesKo, stopKo, answerKo, wakeKo, launchKo, viewKo, pilotKo, touchKo),
  en: Object.assign({}, EN, feedEn, ttyEn, jobsEn, authEn, deskEn, keysEn, mdEn, assistEn, glanceEn, pageEn, cockpitEn, panelsEn, notesEn, overlaysEn, infoEn, serverEn, deliveryEn, statesEn, stopEn, answerEn, wakeEn, launchEn, viewEn, pilotEn, touchEn),
};
// In a page the document says the language. A terminal (centaur watch) has no document and sets it with setLang().
const page = globalThis.document?.documentElement ?? null;
let current = page?.lang === 'en' ? 'en' : 'ko';

export function getLang() { return current; }
export function setLang(lang) {
  current = lang === 'en' ? 'en' : 'ko';
  if (page) page.lang = current;
}
export function langKeys() { return { ko: Object.keys(TABLES.ko), en: Object.keys(TABLES.en) }; }

/** Looks up a string and fills `{name}` placeholders. Unknown keys are returned as-is so they are easy to spot. */
export function t(key, vars) {
  const text = TABLES[current][key] ?? TABLES.ko[key] ?? key;
  return vars ? text.replace(/\{(\w+)\}/g, (_, name) => (vars[name] ?? '')) : text;
}

/** t() for a key built from data (a rule id, a status the tower reported): `fallback` when the interface has no string for it. */
export function tOr(key, fallback, vars) {
  return Object.hasOwn(TABLES.ko, key) ? t(key, vars) : fallback;
}
