// Strings the tower's routes and the index give for the page and the terminals to show: refusals with a code and
// the words of facts the index computes. Korean is the source language; English mirrors it key for key.
export const ko = {
  'err.code.weave_unavailable': 'Weave 연결에는 이 PC의 127.0.0.1에서 인증을 켠 실제 관제탑이 필요합니다.',
  'err.code.weave_connected': '이미 Weave와 연결되어 있습니다. 다른 작업을 연결하려면 먼저 연결을 끊으세요.',
  'err.code.weave_offline': 'Weave 연결이 끊어졌습니다. 새 코드로 다시 연결하세요.',
  'err.code.weave_pending': '앞선 화면 이동 요청의 응답을 기다리고 있습니다.',
  'err.code.weave_stale': '작업 상태가 바뀌었거나 요청 시간이 지났습니다. 현재 상태를 확인하고 다시 선택하세요.',
  'err.code.weave_refused': 'Weave 연결을 확인할 수 없습니다. 새 코드로 다시 연결하세요.',
  'err.code.weave_invalid': 'Weave 연결 요청의 형식이 맞지 않습니다. 두 앱이 같은 연결 규격을 지원하는지 확인하세요.',
  'err.code.bad_page': '명령 목록을 나눠 받을 때는 정수를 씁니다: 개수(1–1000)와, 그 앞이나 뒤의 기준 줄 번호.',
  // The stop routes' refusals (D85, src/server/routes/stop.js).
  'err.code.no_hook': '이 세션에서 Centaur 훅이 보이지 않아 멈출 수 없습니다.',
  'err.code.nothing_to_stop': '쉬는 세션에는 멈출 턴이 없습니다. 백그라운드 작업만 도는 세션도 그렇습니다.',
  'err.code.waits_terminal': '터미널의 질문이나 권한 프롬프트에 답하기 전에는 훅 지점이 없습니다. 그 터미널에서 Esc로 멈추세요.',
  'err.code.already_applied': '멈춤이 이미 세션에 갔습니다.',
  'err.code.stop_unknown': '거둘 멈춤 요청이 없습니다. 이미 끝났거나 거둬졌습니다.',
  // The answer route's refusals (D91, src/server/routes/answer.js): only a hook meets them, and then the terminal asks.
  'err.code.answer_kind': '관제탑이 답하는 것은 질문, 계획, 권한 확인뿐입니다.',
  'err.code.unshowable': '카드에 다 보일 수 없는 요청이라 관제탑에 올리지 않았습니다. 터미널에서 답하세요.',
  'err.code.input_mismatch': '훅이 보낸 입력이 훅이 셈한 것과 달라 요청을 받지 않았습니다. 터미널에서 답하세요.',
  // Waking a resting session (D93, src/server/routes/wake.js and the directive routes). The page words wake_not_ready by
  // its `why` (wake.why.*); these words are for the surfaces that have only the code.
  'err.code.wake_off': '깨우기가 꺼져 있습니다(정책 wake.enabled).',
  'err.code.wake_not_ready': '지금은 이 세션을 깨울 수 없습니다. 깨우기 창이 닫혔거나, 대기자가 응답하지 않거나, 세션이 다시 일하기 시작했습니다. 보낸 글은 그대로 남아 있습니다.',
  'err.code.wake_question': '마지막 응답이 질문으로 끝났거나 알 수 없습니다. 읽었다고 표시하고 보내세요.',
  'err.code.wake_when': '깨워서 보낼 수 있는 것은 「지금」 지시뿐입니다.',
  // Only a waiter meets these (it ends with 0 on them, and the session is not woken).
  'err.code.bad_waiter': '깨우기 대기자의 id가 32자리 16진수가 아닙니다.',
  'err.code.unknown_waiter': '관제탑이 이 깨우기 대기자를 모릅니다. 관제탑이 다시 시작했거나 대기자가 닫혔습니다.',
  'err.code.bad_outcome': '깨우기 대기자가 알린 끝을 관제탑이 모릅니다.',
};

export const en = {
  'err.code.weave_unavailable': 'Weave needs a non-demo tower on this PC at 127.0.0.1 with authentication on.',
  'err.code.weave_connected': 'Weave is already connected. Disconnect first to link different projects.',
  'err.code.weave_offline': 'Weave is disconnected. Link it again with a new code.',
  'err.code.weave_pending': 'Still waiting for Weave to answer the previous navigation request.',
  'err.code.weave_stale': 'The project changed or the request expired. Check the current state and choose again.',
  'err.code.weave_refused': 'Could not verify the Weave link. Connect again with a new code.',
  'err.code.weave_invalid': 'Invalid Weave message. Check that both apps support the same link protocol.',
  'err.code.bad_page': 'A page of commands takes whole numbers: how many (1–1000), and the line number to read before or after.',
  'err.code.no_hook': 'No Centaur hook has been seen from this session, so it cannot be stopped.',
  'err.code.nothing_to_stop': 'A resting session has no turn to stop, nor does one where only background work runs.',
  'err.code.waits_terminal': 'There is no hook point until the question or permission prompt is answered in the terminal. Press Esc there.',
  'err.code.already_applied': 'The stop has already gone to the session.',
  'err.code.stop_unknown': 'There is no stop request to take back: it ended or was taken back already.',
  'err.code.answer_kind': 'The tower answers questions, plans and permission checks only.',
  'err.code.unshowable': 'A card could not show this request whole, so it was not sent to the tower. Answer it in the terminal.',
  'err.code.input_mismatch': 'The input the hook sent is not the one it hashed, so the request was not taken. Answer it in the terminal.',
  'err.code.wake_off': 'Waking is off (policy wake.enabled).',
  'err.code.wake_not_ready': 'This session cannot be woken right now: its wake window closed, its waiter is not answering, or it started working again. What you sent is still where it was.',
  'err.code.wake_question': 'The last reply ended on a question, or that cannot be told. Mark it read, then send.',
  'err.code.wake_when': 'Only a "now" directive can be sent by waking.',
  'err.code.bad_waiter': 'The wake waiter\'s id is not 32 hex digits.',
  'err.code.unknown_waiter': 'The tower does not know this wake waiter: it restarted, or the waiter was closed.',
  'err.code.bad_outcome': 'The tower does not know the end the wake waiter reported.',
};
