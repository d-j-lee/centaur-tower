// Strings of the page's view popover: brightness, faces and the switch for terminal links (D97). Korean is the source
// language; English mirrors it key for key.
export const ko = {
  'view.btn': '보기', 'view.h': '보기 — 밝기와 얼굴', 'view.h.snap': '보기 — 밝기',
  'view.theme': '밝기', 'view.theme.system': '시스템을 따름', 'view.theme.light': '밝게', 'view.theme.dark': '어둡게',
  'view.faces': '얼굴 보이기',
  'view.faces.p': '세션마다 그 일의 갈래 얼굴(추정)과, 비거나 조용한 화면의 관제탑 얼굴입니다. 움직이지 않습니다. 끄면 그림을 하나도 받지 않습니다. 이 브라우저에만 남습니다.',
  // The terminal links' switch (D89, D97): off by default — a link opens on the computer it is clicked on, and loopback
  // does not prove that is the tower's (ssh -L, WSL, a container's forwarded port: review-truth 6).
  'view.local': '이 브라우저는 관제탑과 같은 컴퓨터에 있음',
  'view.local.p': '켜면 닫힌 세션과 풀의 초안 곁에 터미널을 여는 링크가 섭니다(Claude Code의 링크 처리기, Enter는 그 터미널에서 당신이). 링크는 누른 컴퓨터에서 열리므로 ssh -L·WSL·컨테이너의 포트 전달로 볼 때는 켜지 마세요. 처리기의 상태는 관제탑 컴퓨터의 것입니다. 이 브라우저에만 남습니다.',
};

export const en = {
  'view.btn': 'View', 'view.h': 'View — brightness and faces', 'view.h.snap': 'View — brightness',
  'view.theme': 'Brightness', 'view.theme.system': 'Follow the system', 'view.theme.light': 'Light', 'view.theme.dark': 'Dark',
  'view.faces': 'Show faces',
  'view.faces.p': 'Each session wears the face of its kind of work (inferred), and an empty or quiet screen the tower\'s own. Nothing moves. Off, no picture is fetched. Kept in this browser only.',
  'view.local': 'This browser is on the tower\'s computer',
  'view.local.p': 'On, links that open a terminal stand beside closed sessions and the pool\'s drafts (Claude Code\'s link handler; you press Enter in that terminal). A link opens on the computer it is clicked on, so leave this off when you look through ssh -L, WSL or a container\'s forwarded port. The handler\'s state is the tower computer\'s. Kept in this browser only.',
};
