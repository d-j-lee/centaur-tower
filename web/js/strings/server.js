// Strings the tower's routes and the index give for the page and the terminals to show: refusals with a code and
// the words of facts the index computes. Korean is the source language; English mirrors it key for key.
export const ko = {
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
};

export const en = {
  'err.code.bad_page': 'A page of commands takes whole numbers: how many (1–1000), and the line number to read before or after.',
  'err.code.no_hook': 'No Centaur hook has been seen from this session, so it cannot be stopped.',
  'err.code.nothing_to_stop': 'A resting session has no turn to stop, nor does one where only background work runs.',
  'err.code.waits_terminal': 'There is no hook point until the question or permission prompt is answered in the terminal. Press Esc there.',
  'err.code.already_applied': 'The stop has already gone to the session.',
  'err.code.stop_unknown': 'There is no stop request to take back: it ended or was taken back already.',
  'err.code.answer_kind': 'The tower answers questions, plans and permission checks only.',
  'err.code.unshowable': 'A card could not show this request whole, so it was not sent to the tower. Answer it in the terminal.',
  'err.code.input_mismatch': 'The input the hook sent is not the one it hashed, so the request was not taken. Answer it in the terminal.',
};
