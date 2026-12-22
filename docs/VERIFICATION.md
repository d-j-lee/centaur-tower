# 검증 기록

Centaur Tower를 무엇으로 어떻게 확인했는지, 무엇을 한계로 받아들였는지, 무엇을 돌려 보지 못했는지 적는다. 수와 결과에는 잰 커밋과 날짜를 붙이고, 시각은 UTC다. "통과"는 그 커밋에서, 여기 적힌 범위 안에서만 성립한다. 어떻게 동작하는지는 [ARCHITECTURE](ARCHITECTURE.md), 왜 그렇게 정했는지는 [DECISIONS](DECISIONS.md), Claude Code가 무엇을 남기는지와 그 근거는 [GROUND-TRUTH](GROUND-TRUTH.md)에 있다. 1차 · 2차 · 3차와 물결 · 파도(A1, W0…W5 같은 것)의 이름은 [근거 기록](#근거-기록)의 첫머리가 푼다.

측정 컨테이너는 이 저장소를 지은 세션들이 돈 Linux 클라우드 컨테이너다: Ubuntu 24.04.5, CPU 4개, Node 22.23.5. Node 26.14.0으로 잰 것은 그렇게 적는다. 이 저장소를 지은 Claude Code 세션들의 트랜스크립트가 그 안에 있어, 긴 세션의 측정과 말뭉치 비교와 도그푸딩이 그것이나 그 사본을 읽었다. 이 문서가 어디서 쟀는지 따로 말하지 않은 값은 측정 컨테이너의 것이다.

## 이 판을 믿어도 되나

0.5.3에 대해 한 화면으로 말한다. 0.5.3은 main f1a330a(0.5.2) 위에서, 소유자가 Centaur 때문에 세션과 터미널 전체가 느려진다고 알린 것을 받아 그 원인으로 짚은 다섯을 고친 속도 판이다: 도구 호출마다 뜨는 훅 프로세스, 상태 줄 한 번의 비용, 관제탑이 스스로 색인하며 드는 메모리, 세션이 1,000개를 넘으면 생기는 절벽, 기본으로 켜진 북극성(D103–D110). 그 속도의 수는 모두 측정 컨테이너(Linux) 한 곳에서 쟀고, Windows에서는 아무것도 재지 않았다. 사람의 PC에서 저장소의 측정 도구(`test/measure/perf-kit.mjs`)로 재는 것은 출시 뒤의 일이다. 0.5.2가 게이트의 읽기를 고친 것은 [0.5.2 게이트](#052-게이트)에, 0.5.1이 0.5.0(2366415) 위에 다듬은 것은 [0.5.1 다듬기](#051-다듬기)에 있다. 수는 [마지막 결과](#마지막-결과)에, 그 수를 받치는 기록은 [근거 기록](#근거-기록)에 있다.

| 물음 | 확인한 범위 |
|---|---|
| 코드가 의도대로 계산하는가 | 단위 테스트, 터미널 그림, 실제 서버와 Chromium의 E2E가 측정 컨테이너(Linux)와 Windows 러너의 CI에서 통과한다(수는 마지막 결과, CI는 Windows에서만 돈다, D101). Windows는 POSIX에만 있는 것을 건너뛴다. CI의 `install` 잡이 README의 시작하기를 Windows 러너에서 ZIP으로 받은 동료처럼 걷는다 |
| 고친 결함이 되살아나지 않는가 | 감사에서 나온 결함마다 재현 스크립트가 있다. 0.4.0의 트리에서 54개 가운데 FIXED 49 · PARTIAL 5였고, 0.5의 코드로는 다시 돌리지 않았다. CI는 이것을 돌리지 않는다 |
| 검사가 조용히 무력해지지 않는가 | 정합성 검사가 문구의 짝, 문서의 링크, 훅 코드와 판의 짝을 보고, 테스트가 0개 돌면 실패한다. 실측 스크립트의 단계마다 [실측 시나리오](#실측-시나리오)에 행이 있는지도 단위 테스트가 본다 |
| 빨라졌는가 | 측정 컨테이너(Linux, CPU 4개, Node 22.23.5) 한 곳에서, 다른 일이 함께 돌던 때에 갈래의 작성자들이 저장소에 없는 스크래치 스크립트로 쟀다(보고, 2026-12-19). 훅 한 번(관제탑 없이 이벤트마다 25번, 부하 0.9–2.4): 게이트가 보는 `PreToolUse`·`UserPromptSubmit`·`Stop`이 불러오는 파일이 15개 615 KB에서 7개 102 KB로, 중앙값이 68–70 ms에서 45–51 ms로(9d5199c → b0d0607. 잰 것은 제품 코드가 이 둘과 같은 갈래의 커밋이다). 상태 줄 한 번(40번씩 번갈아, 부하 2.0–2.2): 벽시계 중앙값 134 → 68 ms, CPU 173 → 75 ms(c0692c9 → 223386e). 만든 함대(세션 30개, 글 482.6 MB)를 다 읽은 뒤의 힙 증가 372.1 → 30.3 MB(c0692c9 → 5578e5f, 한 번씩). 2,500행 함대의 한눈 재생성 535–1,265 ms → 처음 165–166 ms, 그다음 11–40 ms(c0692c9 → eb83bfd, 부하 11–15). 도구 배치마다 뜨던 `PostToolBatch` 훅은 매니페스트에서 빠졌다(잰 것이 아니라 `hooks/hooks.json`). Windows에서는 아무것도 재지 않았고, 실제 Claude Code 세션 안의 훅 시간도 다시 재지 않았다. 사람의 PC에서 `test/measure/perf-kit.mjs`로 재는 것은 출시 뒤다 |
| 실제 Claude Code에서 제어 루프가 닿는가 | 2차 코드(d9b76fe)로 Claude Code 2.1.337에서 지시·게이트·보좌 세션의 열세 단계가 통과했다. 0.5.1은 실제 Windows 11 데스크톱의 2.1.347에서 마켓플레이스로 설치해 `claude -p`로 훅의 발화, 보는 사람이 없을 때의 게이트, 폴더 설정으로 빼기만 봤다([Windows 데스크톱 파일럿](#windows-데스크톱-파일럿)). 0.5.2가 바꾼 게이트의 읽기는 실제 Claude Code에서 돌리지 않았다. 0.5.3이 바꾼 훅의 자리(턴 도중 지시를 `PostToolBatch` 대신 통과하는 `PreToolUse`에서, 답할 것이 없는 시작·끝을 백그라운드에서)도 돌리지 않았고, 그것이 기대는 Claude Code의 동작은 문서 등급이다([GROUND-TRUTH §3](GROUND-TRUTH.md#3-훅)). 지시 전달과 사람이 관제탑에서 내리는 결정은 0.3.0부터의 판으로 아직이다. 0.5에 더한 멈춤·답하기·깨우기·딥 링크는 실제 Claude Code에서 한 번도 돌지 않았다 |
| 다른 눈이 봤는가 | 패키지마다, 그리고 W2·W3·W4의 통합 머리를 결론이 아니라 산출물만 받는 검증 에이전트가 봤다(D11). W0·W1의 합친 머리는 통합 검증을 거치지 않았다. 출시 전에는 아직 아무도 읽지 않은 437dc12부터 출시 커밋까지를 네 렌즈(코드, 출시, 문서, 새 동료)가 봤다([R](#r-출시)). 0.5.1은 머지 뒤의 점검 네 렌즈와 완결성 비평이 찾은 것을 고친 판이고, 그 고침도 결론 없이 다시 읽혔다([0.5.1 다듬기](#051-다듬기)). 0.5.2는 0.5.1의 확인 검증(0.5.1의 병합 전에 끝난 919c7d1의 라운드와 그 뒤의 라운드)이 찾은 0.5.0 대비 회귀를 닫은 판이고, 고칠 때마다 확인 검증이 결론 없이 다시 읽었다([0.5.2 게이트](#052-게이트)). 0.5.3의 일곱 갈래(훅 둘, 상태 줄, 관제탑, 메모리, 측정 도구, 멈춤 판정과 문구)는 저마다 작성자가 돌린 검사로 끝났고 갈래 안에서는 검증 에이전트를 띄우지 못했다. 갈래를 합친 머리(ea810e6)를 네 렌즈와 반박 검증자가 결론 없이 읽었고, 그 고침을 확인 검증이 두 번 다시 읽었으며, 마지막 고침(6c99adc)과 출시 커밋은 출시 전 확인이 읽었다. 그 확인의 지적을 고친 마지막 커밋은 아무도 읽지 않았다([0.5.3 속도](#053-속도)). 0.5.0의 라운드는 [0.5.0의 파도](#050의-파도)에, 받지 않은 커밋은 [독립 검증을 거치지 않은 커밋](#독립-검증을-거치지-않은-커밋)에 있다 |

확인하지 못한 것 가운데 이 판을 믿기 전에 먼저 볼 여섯이다. 나머지는 [확인하지 못한 것](#확인하지-못한-것)에 있다.

1. **0.5.3의 속도는 사람의 PC에서 재지 않았다.** 위 표의 속도 수는 측정 컨테이너(Linux) 한 곳의 것이다. 소유자가 느리다고 알린 Windows PC에서 훅 · 상태 줄 · 관제탑 프로세스를 재지 않았고, Claude Code가 실제 세션에서 잰 0.5.3 훅의 시간도 없다. Windows에서 빨라졌다는 말은 줄어든 훅 프로세스 수와 불러오는 모듈, Linux의 시간에서 미룬 것이다. 첫 파일럿 PC에서 node 하나를 띄우는 데 든 약 120 ms([훅 한 번](#훅-한-번))와 Claude Code가 상태 줄을 Git Bash로 띄우는 비용은 0.5.3도 줄이지 않는다. 그 PC에서 `test/measure/perf-kit.mjs`로 재는 것은 출시 뒤다.
2. **0.5의 개입은 실제 Claude Code에서 돌리지 않았다.** 멈춤, 관제탑에서 답하기, 쉬는 세션 깨우기, 딥 링크는 단위 테스트, 가짜와 진짜 관제탑, 만든 트랜스크립트, Chromium으로만 확인했다. 깨우기는 Claude Code가 대기자의 종료 2로 쉬는 세션을 깨우는지, 깨운 글이 어느 레코드로 남는지부터 재지 않았다. 답하기와 깨우기가 기본으로 꺼져 있는 까닭의 하나다(D91, D94). 0.5.1의 훅이 실제 Claude Code에서 발화하고, 보는 사람이 없을 때 게이트의 `ask`가 `claude -p`에서 거부가 되는 것은 [Windows 데스크톱 파일럿](#windows-데스크톱-파일럿)이 봤다. 0.3.0부터의 지시 · 북극성 변경은 아직 실측하지 않았다. 0.5.3이 옮긴 턴 도중 지시의 자리(`PostToolBatch` 대신 통과하는 `PreToolUse`)와 바꾼 북극성(관제탑에 고정한 목표만, 켰을 때만)도 그렇다. 실측 스크립트 `test/measure/live-claude.mjs`에 0.5.0의 단계가 있고 사람이 돌린다(돈이 든다, D60).
3. **사람이 이 화면으로 실제로 더 잘 관제하는지는 재지 않았다.** 사용 평가가 없고, 주의 신호가 맞았는지를 세는 장치도 없다.
4. **실제 Windows 데스크톱, macOS, WSL.** 실제 Windows 데스크톱은 첫 파일럿 PC 한 대에서 설치 · 검사 · 훅 시간 · `claude -p`를 봤다([Windows 데스크톱 파일럿](#windows-데스크톱-파일럿)). 그 밖에 Windows에서 돈 것은 CI 러너다(시험과, README의 설치 길을 걷는 `install` 잡). 대화형 세션의 훅, Windows Terminal이 탭에 그리는 진행 표시, `watch` · `cockpit`의 실제 화면은 보지 않았다. 깨우기의 대기자는 Windows의 Claude Code 아래 돈 적이 없고, 관제 터미널이 딥 링크를 여는 `rundll32`와 링크 처리기를 확인하는 `reg.exe`는 실제로 실행된 적이 없다(시험은 가짜 실행이다). macOS와 WSL에서는 아무것도 돌리지 않았다([플랫폼](#플랫폼)).
5. **마켓플레이스 갱신과 팀 배포.** README가 안내하는 `claude plugin marketplace add`·`install`은 첫 파일럿 PC에서 사용자 범위로 돌렸다. 판 고정(`#v0.5.3`), `marketplace update`·`plugin update`, 저장소 설정으로 팀에 퍼뜨리는 길은 돌리지 않았다. ZIP을 받아 띄우는 길은 `git archive`로 만든 ZIP으로 쟀다(Linux 컨테이너와 Windows 러너의 `install` 잡). GitHub에서 받은 ZIP과 Explorer의 압축 풀기는 아니다.
6. **Firefox와 Safari.** E2E는 Chromium만 띄운다. 등록되지 않은 `claude-cli://` 링크를 그 브라우저들이 어떻게 다루는지도 보지 않았다.

알고 받아들인 한계도 있다. 게이트는 실행할 때에야 정해지는 명령(`eval`, 다른 명령을 거쳐 셸로 가는 글)을 읽지 못하고, 마스킹은 아는 형태까지만 가리며, 같은 사용자 권한으로 도는 프로세스는 범위 밖이다. 답하기를 켜면 그런 프로세스가 세운 가짜 관제탑의 답도 효력을 갖고, 관제탑은 그것을 경보로 드러낼 뿐이다(D92). 목록은 [알려진 한계](#알려진-한계)에 있다.

## 마지막 결과

| 무엇 | 결과 (커밋, 날짜) | 어디서 |
|---|---|---|
| 정합성 검사 `node scripts/check.js --no-tests` | 종료 0: 구문 434 파일, 훅 이벤트 10, 훅 닫힘 18 파일(0.5.3으로 기록, D62), UI 문자열 키 2,006개(파일 24개, 글자 그대로 쓰인 키 1,036, 실행 중에 짓는 접두어 75), 스타일시트 규칙 908개(파일 6개, 클래스 접두어 9), 문서 26 파일의 상대 링크 1,243개(절로 가는 것 1,039), 판 고정 6곳 (77b0fe5, 2026-12-20. 그 위의 커밋은 이 문서만 바꾼다) | Linux 컨테이너, Node 22.23.5 |
| 단위 테스트 `node scripts/check.js` | 3,186개 가운데 3,185 통과, 1 건너뜀 (77b0fe5, 2026-12-20). CI의 잡마다의 수는 아래 CI 실행의 로그에 있다 | Linux 컨테이너, Node 22.23.5 |
| 터미널 그림 `node scripts/test.js render` | 264/265 통과, todo 1 (77b0fe5, 2026-12-20) | Linux 컨테이너 |
| E2E `node scripts/test.js e2e` | 375/375 (77b0fe5, 2026-12-20) | Linux 컨테이너, Chromium |
| [CI](../.github/workflows/ci.yml) | 0.5.3 가지(PR #22)의 출시 커밋 26f2dd8에서 여섯 잡이 첫 시도에 통과했다([50563009372](https://github.com/d-j-lee/centaur-tower/actions/runs/50563009372)). D11의 고침과 두 확인의 고침이 Windows에서 돈 첫 실행이다. 그 위의 고침 커밋들의 실행은 PR #22에 있다. 그 앞의 실행과 실패는 [CI가 잡은 결함](#ci가-잡은-결함)과 [0.5.3 속도](#053-속도)에, 0.5.2 가지의 실행은 [0.5.2 게이트](#052-게이트)에, 0.5.1의 병합 커밋의 실행은 [0.5.1 다듬기](#051-다듬기)에, 0.5.0 가지의 실행과 실패는 [0.5.0의 파도](#050의-파도)에, 0.4.0까지의 실행은 [CI](#ci)에 있다 | GitHub Actions |
| 감사 재현 스크립트 54개 | FIXED 49 · PARTIAL 5. PARTIAL은 [앞과 같은 다섯](#partial로-남은-것)이다 (806c443의 트리, 0.4.0, 2026-12-07). 0.5.0의 코드로는 다시 돌리지 않았다 | Linux 컨테이너, Node 22.23.5 |
| 같은 54개, 감사한 커밋에서 | OPEN 54 (0851be3, 2026-12-02) | 같은 컨테이너 |
| dj-assets의 계약 검사 `tools/tower_check.py` | 28개 모두 맞음: dj-assets 54168b8(v0.7.1)의 도구를 b1ae4d1의 트리에 대고 돌렸다(2026-12-14). dj의 PR #13은 437dc12에 대고 같은 28개를 적었다([X · Z](#x--z-dj-assets-v071)) | Linux 컨테이너, Python 3.13 |
| 실제 Claude Code CLI (`claude -p`) | `test/measure/live-claude.mjs`의 열세 단계 모두 통과, 판정 못 함 0, 스크립트 오류 0, 훅 오류 0. 2.1.337, `claude -p` 스무 번과 보좌 실행 한 번 (d9b76fe, 2026-12-05 14:19–14:24 UTC). 그 앞의 실행은 [실측 시나리오](#실측-시나리오)에 있다. 0.5.0의 단계(멈춤, 답하기, 깨우기와 `--manual`)는 아직 아무도 돌리지 않았다 | Linux 클라우드 컨테이너, Node 26.14.0 |
| ZIP으로 받아 띄우기 | 두 곳 모두 `git archive --format=zip`(GitHub가 Download ZIP을 짓는 것과 같은 명령이고, `.gitattributes`가 줄 끝을 LF로 둔다)으로 만든 ZIP을 풀어 npm 설치와 git 없이 돌렸다. **Linux**: 7.5 MB 묶음을 풀어(16 MB) 빈 HOME·CENTAUR_HOME·CLAUDE_CONFIG_DIR에서 `node bin/centaur.js --help` 종료 0, `doctor` 종료 0(Node는 ok, Claude Code 데이터와 Hooks는 warn: 세션도 플러그인도 아직 없다), `demo --port 7393`은 `GET /`에 200을 답했고 SIGTERM 뒤 0으로 끝나며 데모의 임시 디렉터리를 남기지 않았다 (b1ae4d1, 2026-12-14). **Windows**: CI의 `install` 잡이 ZIP을 `Expand-Archive`로 한 겹 더 깊이, 이름에 한글과 빈칸이 든 프로필(`Users\홍 길동`) 아래에 풀고 README의 시작하기를 걸었다. Windows PowerShell 5.1에서 그 폴더 안에서와 경로로 친 `--help`, `GET /`에 200을 답한 데모, `doctor`, `doctor --integrations`의 Windows Terminal 색 구성 줄, Claude Code가 상태 줄을 돌리는 꼴대로 Git Bash · Windows PowerShell 5.1 · PowerShell 7에서 돌린 상태 줄, Restricted 정책 아래의 `npm i -g .`(`centaur`는 거절되고 `centaur.cmd`는 된다), `centaur.cmd statusline --setup`, `npm rm -g`, 한 화면을 찍는 `watch` · `cockpit`이 모두 통과했다 (500fd22, [49353371945](https://github.com/d-j-lee/centaur-tower/actions/runs/49353371945), 2026-12-14). 사람의 PC에서 돌린 것은 아니다. GitHub에서 실제로 받은 ZIP, 탐색기의 압축 풀기, 회사 PC의 그룹 정책, Claude Code가 실제로 그리는 상태 줄, 데모를 Ctrl-C로 끄는 길(잡은 프로세스를 바로 끝낸다)은 재지 않았다 | Linux 컨테이너, Node 22.23.5. windows-latest 러너, Node 22 |

표의 수는 그 커밋에서 그 명령을 돌린 출력이다.

Linux에서 root로 돌면 단위 테스트 하나를 건너뛴다: 읽기 전용 상태 디렉터리를 거절하는지 보는 `test/unit/r3-srv.test.js`의 S5다. `127.0.0.2`에서 들을 수 없는 기계에서는 그 주소에 띄운 관제탑을 훅이 찾는지 보는 테스트도 건너뛴다. Windows 러너는 단위 테스트 3,184개 가운데 18개를 건너뛴다(26f2dd8의 CI [50563009372](https://github.com/d-j-lee/centaur-tower/actions/runs/50563009372)의 로그, Node 22와 26 모두). 그 종류는 POSIX 권한(상태 파일, 정책 파일의 권한 바꾸기), FIFO와 Unix 소켓, POSIX 신호(SIGHUP, 뜨는 중인 데모에 온 신호, Ctrl+C, 기다리는 깨우기 대기자에 온 신호), python3·bash·`/bin/sh`가 있어야 도는 것, 읽기 전용 상태 디렉터리, 읽을 수 없는 서브에이전트 트랜스크립트, 1,024자를 넘는 경로, `aux.c`·`con.h` 같은 이름이다. 심볼릭 링크를 만들 수 없는 Windows에서는 링크를 쓰는 테스트도 건너뛴다. E2E는 Windows에서 관제 터미널의 실제 pty 테스트 둘(python3의 pty가 있는 Linux에서만 돈다)과, 관제탑을 SIGSTOP으로 멈춰 페이지가 "응답 없음"이라 하는지 보는 테스트 하나(POSIX의 신호)를 건너뛴다. `test/unit/desk-items.test.js`에는 관제탑에 경로 레지스트리가 없으면 건너뛰는 테스트가 둘 있는데, bdc869b의 CI 네 `check` 잡과 이 컨테이너에서 건너뛰지 않고 통과했다.

## 검증의 층

| 층 | 돌리는 법 | 증명하는 것 | 증명하지 못하는 것 |
|---|---|---|---|
| 정합성 검사와 단위 테스트 | `npm run check`. 코드와 매니페스트와 문서가 서로 어긋나지 않는지 본 뒤 단위 테스트(`node:test`)를 돌린다. 테스트가 하나도 돌지 않으면 실패다. 무엇을 보는지는 [ARCHITECTURE의 자기 관찰](ARCHITECTURE.md#자기-관찰-p9)에 있다 | 코어 로직(상태 추론, 증거, 게이트, 명령 해석, 마스킹, 정제된 터미널이 고르는 소식, 작업, 한눈), 저장소, 서버 API와 보안 헤더, 훅 런타임, 번들러, 스냅샷, 터미널로 가는 글. 명령 해석기·게이트·마스킹·한 줄 요약·편집기가 입력 길이에 선형인지(D21). 레코드는 `src/demo/fabricate.js`가 만든 가짜 설정 트리와, 실측한 형태를 옮긴 `test/unit/measured.test.js`에서 온다 | 가짜 트리가 실제 포맷과 다른 곳. 문서 검사는 링크가 닿는 파일과 제목이 있는지만 보고, 문장이 코드와 맞는지는 보지 않는다 |
| 터미널 그림 | `node scripts/test.js render`(`npm ci` 뒤). `watch`와 관제 터미널이 쓰는 바이트를 xterm.js headless에 VS Code의 폭 규칙(Unicode 11)과 Windows Terminal의 폭 규칙(문자 묶음)으로 다시 써서 읽는다(D47) | 잃은 줄과 남은 찌꺼기 줄이 없는지, 바닥 줄과 커서의 자리, 어느 줄도 폭을 넘지 않는지. 창 크기를 바꾼 뒤의 화면 | 실제 콘솔(ConPTY, conhost, Windows Terminal, VS Code의 터미널). 헤드리스 모델은 근사다. 실제 콘솔의 답은 사람이 돌리는 `test/measure/windows-kit.mjs`로 받는데, 아직 아무도 돌리지 않았다 |
| 브라우저 | `npm run e2e`. 실제 관제탑 프로세스와 헤드리스 Chromium(Playwright). 관제 터미널은 Linux에서 python3의 pty로 띄운다 | 화면이 실제로 그려지고, 승인·지시·확인 표시가 데스크까지 닿고, 파일 변화가 새로고침 없이 반영된다. 키보드와 포커스, 좁은 창, 관제탑이 멈추거나 다시 시작할 때의 페이지, 명령이 실행되는 순서대로 그려지는지. 스냅샷이 `file://`에서 네트워크 없이 열린다. 토큰이 상태 디렉터리에 쓰이지 않는다 | Firefox와 Safari. 실제 Claude Code 세션(세션은 만들어 넣은 것이다). 사람이 화면을 이해하는지 |
| 실측 | `node test/measure/live-claude.mjs --yes`. 사람이 돌린다(D60). 체크아웃에서 관제탑을 띄우고 실제 `claude -p … --plugin-dir <체크아웃>`을 돌린다. 사람의 몫은 관제탑 API로 하고 브라우저 페이지는 띄우지 않는다. 무리는 지시·게이트·보좌·멈춤(`control`)·답하기(`answer`)·깨우기(`wake`)다. 기본 계획 밖에 Claude Code가 훅 처리기의 `if`와 결정 없는 `PreToolUse`의 `additionalContext`를 어떻게 다루는지 재는 탐침(`--only if`)이 있다. `--yes` 없이도 도는 무료 단계는 `claude --version`(깨우기 단계의 판 문턱)과 `claude plugin validate <체크아웃>`(그 Claude Code가 플러그인의 매니페스트를 받는지)뿐이다. `-p`로 볼 수 없는 것(터미널의 대화상자, Esc, 딥 링크, 질문·계획 도구, 쉬는 대화형 세션)은 `--manual`이 사람에게 명령과 프롬프트를 주고 본 것을 묻는다 | 훅이 실제 CLI에서 발화하고, 지시가 세션에 닿고, 게이트가 실제 호출을 막거나 넘기고, 관제탑이 그 세션의 상태를 관측으로 읽는다. 모델이 지시대로 했는지는 판정과 따로 적는다 | 돌린 판 밖의 Claude Code, Linux 밖의 OS, 실제 페이지와 실제 세션의 조합. 스크립트가 돌지 않는 행이 하나다. 0.5.0의 단계와 `--manual`, `--only if`는 아직 아무도 돌리지 않았다([실측 시나리오](#실측-시나리오)) |
| 속도 측정 | `node test/measure/perf-kit.mjs`. 사람이 제 PC에서 돌린다(D110). 세션 없이 node의 시작, 마켓플레이스의 모든 플러그인이 등록한 command 훅 하나하나, 상태 줄(그대로, 그리고 Claude Code가 띄우는 꼴대로)을 관제탑 없이와 임시 관제탑에 대고 잰다. `--tree`는 풀어 둔 옛 판과 견주고, `--parse-debug`는 Claude Code의 디버그 로그에서 훅마다의 시간을 읽고, `--sample`은 프로세스의 CPU · 메모리를 표본으로 뜬다. 찍는 덩어리에는 경로와 사용자 이름이 없다 | 그 PC에서 훅 한 번과 상태 줄 한 번이 걸리는 시간, 실제 세션에서 Claude Code가 잰 훅마다의 시간과 그 가운데 Centaur의 몫 | 사람이 느끼는 느림 전부(터미널, Claude Code 자신, 다른 프로세스). 사람의 PC에서는 아직 돌리지 않았다. 작성자가 측정 컨테이너에서 끝에서 끝까지 돌려 봤고, 단위 테스트가 짧게 한 번 돌린다 |
| 독립 검증 | [아래](#독립-검증) | 작성자가 보지 못한 결함. 회귀와 원래 있던 결함의 구분, 새 테스트가 수정 없이 실패하는지 | 찾지 못한 결함이 없다는 것 |
| 말뭉치 비교와 도구 대조 | 변경 전후의 커밋에서 테스트의 문자열 리터럴이나 실제 트랜스크립트의 명령을 Bash와 PowerShell로 읽어 게이트 판정과 명령 해석을 비교한다. 같은 줄을 실제 셸과 도구로 돌려 해석과 맞춘다(판은 아래) | 게이트가 묻던 줄이 지나가게 되지 않았는지, 증거가 검증됨 쪽으로 움직인 줄마다 이유가 있는지, 해석이 그 판의 도구와 맞는지 | 말뭉치에 없는 꼴, 설치되지 않은 도구, 다른 판 |
| 감사 재현 스크립트 | `node test/audit/run.mjs` ([감사](#감사)) | 감사가 찾은 54건이 넘긴 체크아웃에서 그 입력과 가까운 변형으로 어떻게 판정되는지 | 감사가 보지 않은 곳. npm 스크립트와 CI는 이 스크립트를 돌리지 않는다([SEEDS](SEEDS.md) S15) |
| CI | [`.github/workflows/ci.yml`](../.github/workflows/ci.yml). `main`으로의 push와 풀 리퀘스트마다 여섯 잡을 windows-latest에서 돌린다: `check`와 `render`를 Node 22·26에서, `e2e`를 Node 26에서, README의 시작하기를 걷는 `install`을 Node 22에서([D59](DECISIONS.md), [D101](DECISIONS.md#d101-ci는-windows-러너에서만-돈다)). 6768815의 실행([49297069871](https://github.com/d-j-lee/centaur-tower/actions/runs/49297069871))까지는 ubuntu-latest에서도 같은 잡을 돌렸다. 단계는 bash로 돈다(Windows에서는 Git Bash). Windows E2E의 앞뒤에는 동적 포트와 예약 범위, 넌페이지드 풀, E2E 동안의 소켓 표를 재는 pwsh 단계가 있고, 실패해도 잡을 멈추지 않는다([흔들린 테스트](#흔들린-테스트)). 잡마다(`check` 45, `render` 15, `e2e` 30, `install` 30분), 보고가 싣는 로그를 쓰는 단계마다(정적 검사 5, 단위 테스트 12, 먼 시간대 20, 그림 10, E2E 20분, `install`의 걷는 단계 여덟은 3·2·3·2·3·3·5·2분) 시간 한도가 있다. `check` 잡은 단위 테스트를 먼 시간대 둘(Pacific/Auckland, Etc/GMT+12)에서 한 번 더 돌려 따로 로그(`ci-unit-tz.log`)에 남긴다. 러너의 시간대를 `Set-TimeZone`으로 바꾸고 Node가 읽는 오프셋을 확인한 뒤 돈다(까닭은 D101). 실패하면 풀 리퀘스트에 보고를 단다(D22) | 정합성 검사·단위 테스트·그림은 Windows 러너와 Node 22·26 두 줄에서, E2E는 Windows 러너에서 통과한다 | 실제 Windows 데스크톱과 Claude Code, 사용자의 셸이 PowerShell인 환경, macOS와 Linux(행렬에 없다. Linux는 측정 컨테이너에서만), 영어 문구(`CENTAUR_LANG=en`)로 도는 잡, 감사 스크립트 |
| 연결 실험 | [`.github/workflows/win-probe.yml`](../.github/workflows/win-probe.yml). `lab/win-probe` 가지로 push하면 돈다. 풀 리퀘스트에서는 돌지 않는다. windows-latest에서 루프백 연결을 `SO_RANDOMIZE_PORT`를 건 쪽과 걸지 않은 쪽으로 나눠 하고, 실패를 Winsock 오류별로 세어 미리 정한 규칙으로 판정한다(`scripts/sockets.js probe`) | 그 러너에서 그 옵션이 연결 실패를 내는지 | Chromium의 연결 방식 그대로인지(비동기 연결, 루프백의 빠른 실패), 사용자의 Windows 데스크톱 |

해석을 실제 도구와 맞춘 판은 다음과 같다. 대조는 측정 컨테이너에서 했다. tmux는 2026-12-03(95fb55b), 나머지는 2026-12-02다.

| 도구 | 판 | 맞춘 것 |
|---|---|---|
| bash, dash | 5.2.21, 0.5.12 | `trap` 처리기와 줄의 종료 상태, 함수를 정의하는 꼴(`f(){`, 다음 줄의 본문, 본문 뒤의 낱말), `case x in (x)`, `coproc`, `bash -` |
| GNU coreutils `env`, `rm` | 9.4 | `env -S`가 낱말을 쪼개는 법, `-C`를 여럿 준 `env`, `rm --r`·`--recu` |
| sudo | 1.9.15p5 | 명령 없는 `-s`·`-i`·`--login`이 표준 입력을 스크립트로 돌리는 것, `-i`가 대상 사용자의 홈에서 도는 것. `-D`는 측정 컨테이너의 sudoers가 거절해 재지 못했다 |
| git | 2.43 | 긴 옵션의 접두어(`branch --d --forc`, `reset --h`, `push --m`) |
| psql | 16 | 임시 서버에 대고: `WHERE` 없는 `DELETE`, 옵션에 붙여 쓴 SQL, 파이프와 프로세스 대체로 가는 SQL |
| GNU make | 4.3 | `-t`·`-n`·`-q`와 `+` 레시피 줄, `$(MAKE)`, 긴 옵션의 접두어, `MAKEFLAGS`가 놓인 자리와 순서 |
| Gradle | 8.14.3 | `-m`·`-v`·`--status`, `-x`의 이름·경로·약어, `check -x test`, 프로젝트 경로, `clean*`, `testClasses` |
| Maven | 3.9.11 | `-v`·`-version`·`-help`와 글자 묶음 |
| go | 1.24.7 | `test -c`, `-n`, `-list` |
| pytest | 9.1.1 | 목록이나 설정만 내는 옵션, `env -C`로 옮긴 실행 |
| golangci-lint | 2.5.0 | `fmt --diff`·`-d`(파일을 고치지 않고 1로 끝난다), `fmt --diff=false`(고친다), `run --issues-exit-code=0` |
| ruff | 0.16.9 | `check --exit-zero` |
| vim(ex, view, rvim, vi), nano | 9.1, 7.2 | 스크립트로 준 편집이 파일을 고치는 것 |
| npm | 10.9.9 | `version <버전> --dry-run`도 `package.json`을 쓰는 것 |
| tmux | 3.4 | 개인 소켓에 대고: `\;`와 `if`, `run -C`, `pipe-pane`, `$'…'`이 든 `run`·`new`·`if`·`source-file`. `detach-client -E`는 붙은 클라이언트가 있어야 해서 재지 못하고 매뉴얼을 따랐다 |

PowerShell, cmd.exe, podman, kubectl, wsl, mysql·mariadb, sqlite3, clickhouse-client, sqlcmd, duckdb, rsync, ed, sponge, emacs, nvim, dotnet, swift, bazel, zsh, mksh, fish는 측정 컨테이너에 없었고(2026-12-04에도 pwsh, cmd.exe, zsh, fish, mksh, sqlite3, mysql, podman, kubectl은 없다), docker는 데몬이 없었다. 이것들에 대한 해석은 문서와 문법을 따른 것이고 돌려 보지 않았다.

말뭉치 비교는 1차에 두 번, 2차에 한 번 했다. 2차의 것은 95fb55b가 적는다: 측정 컨테이너의 트랜스크립트에 있는 Bash·PowerShell 명령 9,988개에서 게이트 판정이 바뀐 것은 없었다.

## 확인하지 못한 것

돌리지 않은 것은 통과한 것이 아니다.

### 플랫폼

- **macOS.** 아무것도 돌리지 않았다. CI 행렬에도 없다. `watch`의 읽는 범위(D69)가 대소문자를 가리지 않는 파일 시스템과 심볼릭 링크로 들어간 폴더에서 Claude Code가 지은 프로젝트 이름과 맞는지, Claude Code의 링크 처리기를 macOS에서 찾는 길(D89)은 보지 않았다.
- **WSL.** 아무것도 돌리지 않았다. WSL에서 Windows Terminal을 쓸 때 `doctor --integrations`가 dj의 색 구성 확인을 Windows 쪽에 넘기는 판단은 주입한 환경으로만 시험했다.
- **실제 Windows 데스크톱.** 실제 데스크톱은 첫 파일럿 PC 한 대에서 본 것이 전부다([Windows 데스크톱 파일럿](#windows-데스크톱-파일럿)): 정합성 검사와 단위 테스트, 마켓플레이스 설치, 훅 한 번의 시간, `claude -p`. 그 밖에 Windows에서 돈 것은 CI 러너의 정합성 검사·단위 테스트·그림·E2E(그 단계는 Git Bash로 돈다. 건너뛰는 것은 [마지막 결과](#마지막-결과))와, README의 시작하기를 Windows PowerShell 5.1·PowerShell 7·Git Bash로 걷는 `install` 잡(같은 표의 ZIP 행)이다. 대화형 Claude Code 세션과의 연동, Claude Code가 PowerShell을 셸로 쓰는 세션, 감사 스크립트, 실측 스크립트는 Windows에서 돌리지 않았다. 재지 않은 것은 이렇다.
  - 감사와 측정 도구: 감사의 Windows 영역은 Linux에서 Windows의 조건을 흉내 냈다. Windows에서 사람이 돌릴 측정 도구 둘(터미널 화면을 재는 `test/measure/windows-kit.mjs`, 훅 · 상태 줄 · 프로세스를 재는 `test/measure/perf-kit.mjs`)과 실제로 연결한 네트워크 드라이브는 그 몫으로 남았다. `perf-kit.mjs`는 단위 테스트가 짧게 한 번 돌려, 준 폴더에 아무것도 남기지 않는지 본다. 그 PowerShell 5.1 표본기(`--sample`)와 Git Bash · PowerShell로 띄우는 상태 줄의 시간은 Windows 데스크톱에서 돌린 적이 없다.
  - 속도: 0.5.3이 줄인 훅 프로세스 수 · 상태 줄 · 관제탑의 메모리는 측정 컨테이너(Linux)에서만 쟀다([이 판을 믿어도 되나](#이-판을-믿어도-되나)의 수). 재지 않은 것은 셋이다: 사람의 PC에서 세션 없이 잰 비용, Claude Code가 실제 세션에서 잰 훅의 시간, 관제탑과 훅 프로세스의 CPU · 메모리. Windows에서 빨라졌다는 말은 프로세스 수와 Linux의 시간에서 미룬 것이다. 확인하는 법: 그 PC에서 `node test/measure/perf-kit.mjs`를 돌리고, 실제 세션이 남긴 Claude Code의 디버그 로그를 `--parse-debug`로 읽어, 찍힌 덩어리를 이슈의 "Windows 보고" 양식으로 올린다(길은 [GUIDE의 느릴 때 재 보기](GUIDE.md#느릴-때-재-보기)). 출시 뒤에 한다.
  - 프로세스: `stopTree`의 `taskkill.exe /T /F`는 CI 러너의 테스트로만 돌았다. 보좌 실행의 Windows 길(cmd.exe를 거치는 `claude.cmd`)은 돌리지 않았다(GROUND-TRUTH §6). 실측 스크립트도 같은 길로 `claude`를 띄우고, Linux에서만 돌았다. 깨우기의 대기자는 Windows에서 CI 러너의 단위 테스트로만 프로세스로 돌았다(진짜 관제탑에 대고 걸고, 깨울 때 종료 2로 끝나는 것까지). Windows 데스크톱에서 Claude Code의 `asyncRewake` 아래 돈 적은 없고, Ctrl+Break 신호(SIGBREAK)와 부모가 사라졌을 때의 확인(`kill(ppid, 0)`)을 Windows에서 따로 시험한 것은 없다(신호 시험은 Windows에서 건너뛴다). 0.5.3의 대기자가 깨우기가 꺼져 있으면 무거운 모듈을 불러오지 않고 끝나는 것(D104)과 백그라운드로 돌리는 시작 · 끝 훅(D103)도 Windows의 Claude Code 아래에서 돈 적이 없다.
  - 상태 줄과 터미널: 상태 줄 `--then`의 셸 고르기(Git Bash나 PowerShell)는 주입한 환경과 파일 검사로만 시험했다. Windows Terminal에서 띄운 VS Code의 터미널에 `TERM_PROGRAM=vscode`와 물려받은 `WT_SESSION`이 함께 있는지, Windows의 플러그인 캐시 배치는 파일럿 PC에서 봤고([GROUND-TRUTH §1](GROUND-TRUTH.md#1-온디스크-레이아웃)), `\`로 적힌 상태 줄 경로는 재지 않았다. Windows Terminal이 dj의 색 구성(`Fragments\dj-assets`)을 읽고 상태 줄의 한 줄 얼굴을 한 칸씩 그리는지(D99)도 보지 않았다.
  - 브라우저와 딥 링크: 데스크톱의 Chrome이 관제탑 페이지를 열 때 CI 러너처럼 파일 하나를 `ERR_NO_BUFFER_SPACE`로 받지 못하는 일이 있는지(D71, 씨앗 S28), Windows Chrome의 알림이 세션의 얼굴을 아이콘으로 그리는지(D96)는 재지 않았다. 관제 터미널이 딥 링크를 여는 `rundll32 url.dll,FileProtocolHandler`와 그것을 System32에서 찾는 것은 단위 테스트로만, Claude Code의 링크 처리기가 등록됐는지 읽는 `reg.exe`는 가짜 실행으로만 시험했다. 딥 링크의 길이 상한은 Chromium 소스에서 읽은 Windows의 한도에서 정한 것이고, Edge·Chrome·Firefox와 rundll32로 재지 않았다(D89).
  - 확인하는 법(Windows 데스크톱에서, `claude`도 npm 설치도 없이): ① Windows Terminal과 VS Code의 터미널에서 한 번씩 받은 폴더의 `node test/measure/windows-kit.mjs`를 돌려, 찍힌 JSON을 이슈의 "Windows 보고" 양식으로 올린다. ② 같은 두 터미널에서 `echo $env:TERM_PROGRAM $env:WT_SESSION`을 치고, `~\.claude\plugins\cache`(`CLAUDE_CONFIG_DIR`가 있으면 그 아래) 아래의 판 폴더를 본다. ③ 개발자 도구의 콘솔을 연 채 관제탑 페이지를 여러 번 새로 고쳐 `ERR_NO_BUFFER_SPACE`를 찾는다.
- **PowerShell 자체.** PowerShell은 CI의 Windows 러너에서 소켓 표를 재는 단계, 먼 시간대 단계의 `Set-TimeZone`, 연결 실험([흔들린 테스트](#흔들린-테스트)), 그리고 `install` 잡(Windows PowerShell 5.1과 pwsh 7에서 도움말, 점검, 상태 줄, 실행 정책 아래의 `npm i -g`)으로만 돌았다. 게이트와 증거가 PowerShell 명령을 읽는 법(스크립트 블록, `filter`, `$env:`, 문자열의 이스케이프, 블록 주석, `${…}`, `--%`, 스위치의 값, 빈칸, 히어스트링, Legacy로 짓는 명령줄)은 Linux용 pwsh 7.4.6의 파서(`Parser::ParseInput`)와 `Trace-Command`에 대어 확인했고, Windows PowerShell 5.1이나 Windows용 빌드로는 확인하지 않았다. cmd 줄을 읽는 법(`^`, `"`만인 따옴표, `/c`가 따옴표 둘을 남기는 때, `if`·`for`·`call`·`start`와 그 스위치·제목, `/`에서 끝나는 내장 명령의 이름, `.`·`\`·`:`·`+`·`[`·`]`에서도 끝나는 내장 삭제 명령의 이름, 이름을 끝내는 `,`·`;`·`=`, cmd의 스위치)도 cmd.exe로 돌려 보지 않았고(cmd /?와 Microsoft Learn, `start`의 스위치는 ReactOS의 start.c), PowerShell이 띄운 배치 파일(`az.cmd` 같은 것)의 명령줄을 cmd가 다시 읽는 것도 Windows에서 재지 않았다(about_Preference_Variables와 Azure CLI 문서를 따랐다). cmd가 띄운 MSYS 프로그램이 따옴표 밖의 중괄호를 펼치고 `'`를 따옴표로 읽는 것도 Git Bash로 재지 않았다(Cygwin 런타임의 규칙을 따랐다). 그 밖에 재개 줄도 문법 규칙으로만 판정했다(windows-7, product-9). 파일 cmdlet의 매개변수 묶기(이름, 별칭, 접두어, 위치)는 문서에 적힌 위치를 따랐다.
- **설치되지 않은 도구.** [검증의 층](#검증의-층)의 도구 표 아래에 적은 도구들에 대한 해석은 문서를 따른다. DB 클라이언트는 psql 16 하나만 돌렸다. tmux의 `detach-client -E`와 tmux 안에서 띄운 관제 터미널 전체는 돌리지 않았다.
- **Firefox와 Safari.** E2E와 감사 스크립트는 Chromium만 띄운다. 2차의 페이지는 Linux의 Chromium에서, 픽셀 비 1로만 돌았다. 편집 패널이 줄 끝 공백 구분자를 그리는 `⍽`(U+237D)와, 줄 안에서 보이는 줄표로 읽는 U+1680이 Windows·macOS의 고정폭 글꼴에서 어떻게 그려지는지 모른다. 글리프가 없는 글꼴에서 U+1680이 빈칸으로 그려지면, 공백을 그것으로 바꾼 줄에는 보이지 않는 문자만 다르다는 말이 붙지 않는다. 명령 표시의 `<bdo>`와 문단을 끝내는 문자가 다른 엔진에서 어떻게 그려지는지 모른다. 랙의 지금 줄과 나이는 `display: contents`인 `.strip-main` 안의 flex 줄(`.strip-nowline`)이고, 스트립 그리드의 자손(자식이 아니다)인 그 줄이 지금 줄의 칸을 `grid-area`로 받는다(D79). 그 자리를 다른 엔진에서 보지 않았다. 세션 얼굴(D95)의 원판은 스트립 안의 절대 위치에 확대한 그림을 잘라 넣은 것이고, 그 자리와 자름도 다른 엔진에서 보지 않았다. 등록되지 않은 `claude-cli://` 링크를 누르면 그 브라우저가 탭을 그리로 옮기는지도 보지 않았다. 화면 읽기 프로그램도 돌리지 않았다. 세션 얼굴이 `aria-hidden`과 `alt=""`라 화면 읽기 프로그램이 건너뛰는지도 보지 않았다.
- **첫 화면의 글꼴과 머리.** 영어의 짧은 덱 목록(`layout.test.js`)은 Linux의 Chromium에서 두 대체 글꼴(Liberation Sans, DejaVu Sans)로만 확인했다. Windows의 Malgun Gothic이나 macOS의 글꼴에서 덱 2의 여유(약 24 px)가 남는지 모른다. 경계 덱(1920의 덱 3과 5)은 a1b833b의 CI에서 두 러너 모두 짧았고, 실행마다 E2E 로그의 진단 줄(`1920×1080 33333333: …`)이 그 수를 남긴다. macOS의 글꼴로는 모른다. 덱 머리의 아이콘과 셸 메뉴도 Windows와 macOS에서 눈으로 보지 않았다. Windows CI의 E2E가 같은 단언(아이콘의 크기, 단추가 제목과 겹치지 않음, 단추와 가장 좁은 메뉴가 칸에 들 때는 한 줄, 1024에서 메뉴가 6em까지 줄어 듦, 셸을 가르는 부분이 보임)을 돈다. fc24460 뒤에 러너의 글꼴로 1024px 영어의 단추가 두 줄인지 한 줄인지는 그 테스트가 줄 수를 남기지 않아 모른다.
- **랙의 폭과 Windows 배율.** 랙의 측정([랙의 폭](#랙의-폭-d79))은 Linux의 headless Chromium에서 그 글꼴(B612와 시스템 한글 글꼴)로, 픽셀 비 1의 창 너비로만 했다. Windows의 125%·150% 배율은 그 CSS 폭(1536, 1280)의 창으로 흉내 냈고, 실제 픽셀 비 1.25·1.5와 Windows의 글꼴에서 이름이 두 줄 안에 드는지는 재지 않았다. 스크롤바는 Chromium이 그리게 해서(`--hide-scrollbars`를 뺌) 쟀고 e2e도 그렇게 잰다. Windows의 스크롤바 폭이 다르면 랙 안쪽 폭도 다르다. 레일을 붙인 덱은 1395–1414px에서 15px보다 넓은 스크롤바면 760px보다 좁다(1415 · 1440px에서 20px의 여유를 e2e가 잰다). 세션 얼굴의 원판(28px)과 그 확대 그림도 실제 Windows의 배율(125 · 150%)과 고해상도 화면, Windows의 글꼴, 실제 고대비 테마에서 보지 않았다. 얼굴과 승인 띠의 북극성 수는 Linux Chromium에서 글꼴 여덟 가지로 쟀고, Windows CI의 E2E가 실행마다 그 수를 찍는다([세션 얼굴의 원판](#세션-얼굴의-원판-d95)).
- **인쇄용 따옴표가 든 경로.** `--setup`이 Windows의 조각에서 그런 경로를 거절하는 것은 PowerShell의 따옴표 규칙을 읽은 판단이고, 실제 PowerShell에 그 조각을 넣어 보지 않았다.
- **한글 입력기.** 자모에 Shift가 붙는 경우와 `ㅓ`·`ㅏ`를 `j`·`k`로 받는 것은 합성한 키 이벤트로만 시험했다. 실제 Windows와 macOS의 한글 입력기가 내는 이벤트는 보지 못했다.
- **전경 검사의 다른 길.** `/proc`가 없을 때(macOS) 쓰는 `ps -o pgid=,tpgid=`는 돌리지 않았고, Windows에서는 늘 읽는다는 것도 확인하지 않았다.
- **파일 시스템과 네임스페이스.** 시각이 거친 파일 시스템(ext3, HFS+, FAT, NFS)과 macOS에서 `ino`·`ctimeNs`가 뜻하는 것, Windows에서 `ctimeNs`가 뜻하는 것, ReFS(Windows의 Dev Drive)는 확인하지 못했다. 결정 일지가 관제탑 밖의 바뀜을 가리는 데 쓰는 ctime도 Windows(Node가 내는 것은 NTFS의 ChangeTime이고, 그 파일에 쓸 수 있는 프로세스가 되돌릴 수 있다)와 ctime이 바뀜을 따르지 않는 FAT·exFAT에서 재지 않았다. 도는 동안의 견줌은 ctime이 다르면 더 깊이 볼 뿐이어서 믿을 수 없는 ctime이 헛경보를 내지 않지만, 꺼진 동안 적어 둔 모습과의 견줌과 옮긴 파일을 검사하며 읽는 동안에는 시각만 바뀌어도 바깥 바뀜이다([ARCHITECTURE의 결정 일지](ARCHITECTURE.md#결정-일지), [오토파일럿](#오토파일럿)). 이어 읽기가 바뀐 파일을 가려내는 것(장치와 파일 ID)은 Linux ext4와 Windows 러너에서 봤다. ext4에서는 옆으로 치우고 새로 쓴 파일이 새 inode를 받았고, 지우고 바로 새로 쓴 파일은 같은 inode를 받았다(cd4fbad 앞의 탐침, 보고). Windows 러너에서는 치운 파일과 새 파일을 하나로 본 일이 있다([CI가 잡은 결함](#ci가-잡은-결함)의 큰 파일 ID). NTFS에서 지우고 바로 새로 쓴 파일이 같은 ID를 받는지는 보지 않았다. 보좌 잠금의 pid 네임스페이스 규칙은 Linux의 `unshare`로만 확인했고 네트워크 파일 시스템 위의 상태 디렉터리는 보지 않았다. 한눈을 읽을 때의 pid 확인에는 네임스페이스 가드가 없고, 네임스페이스를 넘는 읽기는 추론으로만 다뤘다.

### 실제 Claude Code

- **0.5.0의 개입.** 멈춤, 관제탑에서 답하기, 쉬는 세션 깨우기, 딥 링크는 실제 Claude Code에서 한 번도 돌지 않았다. 확인은 단위 테스트, 가짜와 진짜 관제탑, 만든 트랜스크립트, Chromium E2E까지다. 실측 스크립트에 그 단계가 있고([실측 시나리오](#실측-시나리오)의 0.5.0 단계) 결과는 사람이 돌린 뒤 이 문서와 GROUND-TRUTH에 들어간다(D60). 재지 않은 것은 이렇다.
  - 매니페스트: 앵커를 단 `PreToolUse` 매처가 Monitor 명령에도 걸리는지, Agent와 Workflow 호출의 실제 입력(Workflow의 `tool_input` 모양), `PermissionRequest`의 600초 시간 한도, `Interrupt` 훅과 그 이벤트가 든 매니페스트를 2.1.335 전의 Claude Code가 어떻게 받는지, `Notification`의 새 유형(`elicitation_*`, `quota_auto_resume_*`). doctor가 레지스트리와 트랜스크립트의 판으로 내는 Claude Code 줄(`Interrupt`와 깨우기의 판 문턱)은 만든 레지스트리와 트랜스크립트로만 시험했다.
  - 멈춤: `{continue:false}` 뒤에 `Stop` 훅이 도는지와 레지스트리가 idle로 바뀌는 것과의 차례, 프롬프트 레코드나 레지스트리의 busy가 `UserPromptSubmit` 훅보다 먼저인지, 그 뒤 트랜스크립트의 꼬리에 무엇이 남는지, Esc에서 레지스트리를 다시 쓰는지, `Interrupt` 보고와 Esc 레코드의 시각, 레지스트리의 cwd가 Bash의 `cd`를 따라가는지와 그 뒤 프로젝트 설정을 어느 폴더에서 읽는지, 멈춤 확인이 훅에 더하는 지연. 유예가 두 차례를 모두 덮는 것은 단위 테스트로만 봤다. 라이브 레지스트리가 없으면 효과가 있었던 멈춤도 보통 확인 못 함으로 끝난다([ARCHITECTURE의 멈춤](ARCHITECTURE.md#멈춤)).
  - 사용 한도와 자동 이어 감: `quota_auto_resume_*` 알림, 이어 가기를 기다리는 동안과 그 10분 유예. 만든 레지스트리와 트랜스크립트로만 시험했다. 세션의 사용자 설정을 그 세션의 `CLAUDE_CONFIG_DIR`에서 읽는다는 것은 문서 등급이다(GROUND-TRUTH).
  - 답하기: `PermissionRequest`가 터미널의 대화상자를 막는지 함께 뜨는지(권한 확인 카드는 그것을 말하지 않는다), `PreToolUse` 길로 계획을 승인한 뒤의 권한 모드, `-p`가 질문·계획 도구를 내주는지, 자동·`dontAsk`·`bypassPermissions` 모드에서의 동작. 카드에 오르는 지우기 판정은 문서의 중요 경로 목록을 읽은 것이고 Claude Code 자신의 인식기와 견주지 않았다([답하기의 한계](#답하기)).
  - 깨우기: `asyncRewake`가 대기자의 종료 2로 쉬는 세션을 깨우는지, stderr의 글이 무엇이 되고 깨운 글이 트랜스크립트의 어느 레코드로 남는지(normalize는 그럴 법한 모양을 모두 깨운 글로 읽는다, 등급 추론, GROUND-TRUTH §2), 깨운 턴에서 `UserPromptSubmit`이 돌고 그 프롬프트에 깨운 글이 있는지(데스크가 깨운 턴의 증거로 치는 것이다), `Stop` 훅이 그 턴의 마지막 답 레코드보다 먼저 뜨는지(`WAKE_SETTLE_MS`의 근거), 대기자의 부모가 Claude Code 프로세스인지, `Stop`과 대기자가 같은 마지막 메시지로 같은 끝 열쇠를 짓는지(C17), 43,500초 시간 한도를 받는지, 연달아 깨움이 Claude Code의 연속 상한에 세어지는지, 4,000자 글이 잘리는지, 시간이 다 된 대기자가 터미널에 줄을 남기는지, `/clear` 뒤의 옛 대기자. 받아들인 못 깨우는 경우가 얼마나 잦은지([ARCHITECTURE의 깨우기](ARCHITECTURE.md#깨우기))도 그 실측이 정한다.
  - 딥 링크: 실제 `claude-cli://` 열기와 Claude Code의 처리기, 관제탑이 거절하는 기본 무시 글자를 처리기도 거절하는지, `/resume <id>`가 채운 칸에서 명령으로 도는지.
- **2차 코드의 실측이 닿지 않은 곳.** 실측 시나리오 표에서 백그라운드 작업의 알림이 연 턴은 스크립트가 돌지 않아, 2.1.337의 하네스 실행 한 번에서만 봤다([실측 시나리오](#실측-시나리오)). 보좌 실행 안에서 사용자 수준의 훅이 쓰는 곳과 그 정리는 Centaur가 사용자 수준에 설치돼 있지 않아 보지 못했고, 가짜 `claude`로만 확인했다. 보좌 실행의 비용과 시간은 하네스 한 번과 스크립트 여섯 번에서 쟀고, 실행이 남기는 것(실행 디렉터리·pid 파일·잠금, 새 트랜스크립트)은 하네스의 한 번에서만 봤다. 부모 Claude Code 세션의 환경 변수가 보좌 실행을 부모에 묶는지, 조직이 관리하는 MCP 설정에서 어떻게 되는지, 2.1.259보다 오래된 CLI와 보좌 세션 자신의 레지스트리 항목이 함대에 보이는지는 확인하지 않았다.
- **옛 훅과 새 관제탑이 섞인 배포.** `gate.approveGrants`의 두 값은 2.1.337에서 쟀다([실측 시나리오](#실측-시나리오)). 옛 훅과 새 훅이 섞인 실제 배포는 돌리지 않았다(D52의 `grants`, D61의 판을 알리지 않는 훅. 뒤의 것은 단위 테스트가 판 헤더 없는 요청으로 흉내 냈고, L1의 검증자가 옛 `hook.js`를 새 관제탑에 대어 봤다). 잘림 표시를 싣지 않는 옛 관제탑에 붙은 새 관제 터미널도 돌리지 않았다.
- **상태 줄과 `StopFailure`, 탭의 진행 표시.** 실제 Claude Code와 Windows Terminal에서 보지 못했다(대화형 실행 세 번이 호출까지 가지 못했다). 상태 줄이 어시스턴트 메시지 뒤에만 돈다는 것은 문서에 기댄 추론이다(GROUND-TRUTH §5). 살아 있는 세션의 실제 `used_percentage`와 함대가 클 때 한눈을 다시 짓는 CPU는 재지 않았다.
- **0.5.3의 훅 자리.** 통과하는 `PreToolUse`가 결정 없이 낸 `additionalContext`가 모델에 닿는지(0.5.3의 턴 도중 지시가 가는 길), 답할 것이 없는 `SessionStart`·`SessionEnd`를 백그라운드로 돌려도 Claude Code가 문서대로 다루는지와 `clear`·`fork`의 `SessionStart`가 새 세션 id로 오는지, `PreCompact`의 stdout이 압축 요약의 지시가 되는지, 북극성과 함께 내는 `systemMessage`가 대화형 터미널에 보이는지, 상태 줄의 `refreshInterval`이 훅이 턴을 잡고 있는 동안에도 도는지는 돌려 보지 않았다. 모두 문서 등급이다([GROUND-TRUTH의 아직 재지 않은 것](GROUND-TRUTH.md#아직-재지-않은-것)). 멈춤이 걸린 뒤 매처에 맞는 호출을 담은 모델 메시지마다 `PreToolUse`가 실제로 도는지도 재지 않았다. 멈춤이 닿지 않았다는 경보가 그 메시지를 센다(`src/core/hookpoints.js`). 통과하는 `PreToolUse`에 실어 넘긴 지시를 대기로 되돌리는 규칙이 기대는 둘도 재지 않았다: 그 첨부가 턴이 끝난 뒤 10초 안에 쓰이는지, 지시를 실은 호출이 아직 도는 동안 주 세션의 `Stop`이나 `Interrupt`가 오는 일이 있는지(한 세션 id를 두 프로세스가 쓸 때)다([ARCHITECTURE의 지시](ARCHITECTURE.md#지시) 7).
- **PreToolUse의 `if`.** Claude Code가 훅 처리기의 `if`를 Bash 명령에 어떻게 적용하는지 돌려 보지 않았다: 같은 처리기를 언제 하나로 합치는지(`if` 앞인지 뒤인지), 나누지 못한 명령에 처리기를 몇 개 띄우는지, 다르게 쓴 이름과 감싼 모양을 놓치는지. 문서가 말하는 것은 [GROUND-TRUTH §3](GROUND-TRUTH.md#문서-돌려-보지-못함)에 있고, 0.5.3은 그래서 `if`로 거르지 않는다(D103). 그것과 결정 없는 `additionalContext`를 재는 것이 실측 스크립트의 `--only if`인데, 아직 아무도 돌리지 않았다.
- **관제 터미널의 지시 전달.** E2E는 통과하는 `PreToolUse` 뒤에 Claude Code가 쓸 것으로 보는 트랜스크립트 레코드(`hookEvent: "PreToolUse"`인 `hook_additional_context`. 실측한 `PostToolBatch`의 모양에서 미룬 것)를 테스트가 직접 쓴다. 실제 전달은 보지 못했다.
- **실측 시나리오는 2.1.333·2.1.334·2.1.337에서만 돌렸다.** 다른 판에서 무엇을 쟀는지는 GROUND-TRUTH의 행마다 붙은 판을 본다.
- **`--max-budget-usd`가 견주는 값.** `--resume`한 실행에서 그 한도를 세션 누계와 견주는지, 실행 하나가 한도를 넘어 쓸 수 있는지는 재지 않았다. 실측 스크립트가 내는 지출 상한은 한도가 실행마다 지켜진다고 보고 셈한 것이다(D60).
- **실측 스크립트의 입출력.** 판정과 계획에 더해, 멈춤·답하기·깨우기 무리의 걸음과 `--manual`의 깨우기 걸음은 `claude`를 띄우지 않는 도구와 가짜 관제탑으로 끝에서 끝까지 단위 테스트가 돈다(승인 요청을 기다려 결정하는 고리와 `--manual`의 Ctrl+C 처리기도). 자동 테스트가 없는 것은 실행 한도와 `-p` 실행을 Ctrl+C로 끄는 길이다. 그 둘은 확인 검증자가 가짜 `claude`로 손으로 돌린 것이 전부다. M 갈래의 검증자는 `--manual`의 사람 걸음 가운데 `m-wake-restart`와 `m-wake-idle` 밖의 것을 바뀐 줄만 읽었다. `wake-ppid`는 `claude`가 exec하지 않는 감싸개 스크립트인 설치에서 거짓 실패를 낼 수 있다(거짓 통과는 아니다).
- **실측 중의 실제 페이지.** 실측은 훅의 발화와 전달, 도구 결과, 관제탑 API가 낸 세션 상태를 봤다. 실제 브라우저 페이지와 실제 Claude Code 세션을 함께 돌린 실행은 없다.
- **마켓플레이스 갱신과 팀 배포.** `claude plugin marketplace add`와 `claude plugin install centaur@centaur-tower`로 사용자 범위에 설치하는 길은 첫 파일럿 PC에서 돌렸다(2.1.347, [Windows 데스크톱 파일럿](#windows-데스크톱-파일럿)). 판을 고정한 원천(`#v0.5.3`), GitHub Enterprise의 git URL, 저장소의 `.claude/settings.json`(`extraKnownMarketplaces`, `enabledPlugins`)으로 팀에 퍼뜨리는 길, 자동 갱신과 `claude plugin update`, 열린 세션의 `/reload-plugins`는 돌리지 않았다. README와 [GUIDE](GUIDE.md#플러그인-세션에-개입하려면)의 그 안내는 Claude Code의 문서를 따른 것이다. `claude plugin validate`는 2.1.332·2.1.334에서 그때의 매니페스트로, 2.1.347에서 0.5.1의 매니페스트로 통과했다([GROUND-TRUTH §3](GROUND-TRUTH.md#3-훅)). 파일럿 밖의 실측은 모두 `--plugin-dir`로 했다.
- **A1의 길.** 실제 Claude Code가 북극성 주입문(0.5.3부터는 관제탑에 고정한 목표를 사실로 적은 한 문장, D105)을 받아 어떻게 하는지, 모듈을 불러오지 못한 훅이 표준 입력을 읽지 않고 끝날 때 Claude Code가 어떻게 받는지, 실측 스크립트가 실행마다 찍는 관제탑의 읽기(`towerReading`, 단위 테스트만 거쳤다)와 그것으로 `-p` 세션이 실제로 쉬는 중 · -p 실행 끝남으로 읽히는지는 돌려 보지 않았다. 훅 한 번의 시간은 측정 컨테이너와 첫 파일럿 PC([훅 한 번](#훅-한-번)의 Windows 표)에서 쟀다. 0.5.3의 훅은 트랜스크립트를 읽지 않으므로, [A1](#a1)이 잰 북극성 차례의 트랜스크립트 읽기는 지금의 훅에 없다.
- **서브에이전트의 사용 한도 멈춤.** 서브에이전트가 사용 한도로 멈출 때 Claude Code가 부모의 `Agent` 결과에 무엇을 쓰는지 재지 않았고, 그래서 그것은 어느 화면에도 나오지 않는다.
- **클라우드 세션의 플러그인.** claude.ai 계정에 이 플러그인을 더해 클라우드 세션에서 스킬과 훅이 도는지 돌려 보지 않았다. 스킬에 이르는 길은 문서 등급이고, 훅이 도는지는 문서도 말하지 않는다([GROUND-TRUTH](GROUND-TRUTH.md#클라우드-세션의-플러그인)).
- **스킬의 `${CLAUDE_PLUGIN_ROOT}`.** 스킬 본문에서 그것이 플러그인의 디렉터리로 바뀌는 것은 문서 등급이다(GROUND-TRUTH §3의 플러그인 갱신).
- **MCP 도구로 연 PR과 `gh pr merge --auto`.** MCP 도구의 실제 호출과 그 뒤의 `pr-link`, 이미 병합할 수 있는 PR에 `--auto`를 주면 바로 병합하는지는 재지 않았다(gh 세션이 없었다).
- **대화형 전용 훅 경로.** `Notification`과 대화형에서의 `ask` 프롬프트는 문서 등급이다. `PermissionRequest`는 `claude -p`에서 발화하는 것만 쟀다(GROUND-TRUTH §3). 답하기의 대화형 경로(질문·계획 도구와 권한 대화상자 곁의 카드, 터미널로 돌려보내기), 대화형 세션의 멈춤과 Esc, 쉬는 대화형 세션의 깨우기는 `--manual` 단계로만 있고 돌리지 않았다.
- **압축과 재시작의 다른 길.** `-p`의 `/compact`에서 훅이 발화하는 순서는 2.1.334에서 쟀다(GROUND-TRUTH §3). 자동 압축의 `PreCompact`, `SessionStart`의 `clear`·`fork`는 돌리지 않았다.
- **PowerShell 도구와 MCP 도구의 `PreToolUse`.** 실제 호출로 재지 못했다(GROUND-TRUTH §3).
- **레지스트리의 `waiting` 상태**와 그때의 `waitingFor`. `busy`와 `idle`만 봤다(GROUND-TRUTH §1).
- **턴 도중에 사람이 입력한 메시지의 레코드.** 추론 등급이다(GROUND-TRUTH §2).
- **2단계 서브에이전트.** 아래 단계의 트랜스크립트가 어디에 어떻게 놓이는지 재지 못했다(S17). 감사 core-9가 흉내 낸 배치(아래 단계 서브에이전트만 기록을 쓴다)에서는 그 세션이 140초 뒤 응답 없음으로 나를 기다림에 올랐다. 판정하지 않은 결과다.
- **오류로 끝난 턴의 실제 기록.** 오류로 끝난 턴(`turn_failed`)의 카드와 주의 신호가 같은 마지막 글에서 온다는 것은 코드를 읽어서만 안다. 실제 트랜스크립트로는 보지 않았다.
- **서브에이전트가 자기 검사 뒤에 한 변경.** 인덱스를 거치는 단위 테스트로만 확인했고 실제 서브에이전트 트랜스크립트로는 돌리지 않았다(D29).
- **보는 사람이 없을 때의 `"pass"`와 권한 모드.** 보는 사람이 없을 때의 게이트는 `"ask"`만 실측했다([실측 시나리오](#실측-시나리오)의 "게이트: 보는 사람 없음"). `"pass"`에서 Claude Code의 권한 규칙이 그 명령을 묻는지 돌리는지, 권한 모드(`bypassPermissions`, `dontAsk`, 자동, `acceptEdits`, `plan`)마다 게이트의 `ask`와 `deny`가 어떻게 되는지, 설치한 mod가 게이트가 막은 호출을 승인하는지는 재지 않았다(GROUND-TRUTH §3의 문서 줄). 알림을 켠 가려진 탭을 보는 사람으로 치는 것(`gate.waitForNotified`, D90)은 Chromium E2E가 가려짐과 `Notification`을 흉내 내어 봤고, 실제로 가려진 탭에서는 돌리지 않았다.
- **칸과 계정.** 칸의 실행이 그 칸의 설정 폴더에 저장된 로그인으로 과금되는지, 관제탑의 환경에 API 키가 있어도 허용 목록 환경이 그 폴더의 로그인을 쓰는지, 두 설정 폴더에서 `claude auth status --json`이 이메일이나 조직을 주는지는 재지 않았다(문서는 그 JSON에 `configDirectory`·`authMethod`·`loginExpiresAt`만 적는다, [GROUND-TRUTH §8](GROUND-TRUTH.md#8-인증)). 실측 스크립트에 그 단계가 아직 없다. 0.6.0의 칸은 경로로만 가르고 계정을 확인하지 않으며, 칸의 환경으로 `claude`를 띄우는 실행도 없다(`src/core/pilot/env.js`는 계약뿐이다). GUIDE는 재기 전에는 `pilot.enabled`를 켜라고 권하지 않는다(D115).
- **결정 지점의 수.** 소유자의 한 주에서 결정 지점이 종류별로 몇 번 나는지는 재지 않았다. 0.6.0은 정책을 켠 동안 칸마다 `points.json`에 센다([ARCHITECTURE의 결정 지점과 셈](ARCHITECTURE.md#결정-지점과-셈)). 문턱(`SIGNAL_CODES`, `SIGNAL_LEVEL`, `BACK_MINUTES`)과 `turn_back`·`blocked`의 가름은 처음 정한 값이다. 결정 지점과 뼈대는 만든 세션의 행과 가짜 인덱스로만 시험했고, 실제 Claude Code 세션의 함대에서 돌려 보지 않았다.

### 터미널

- **실제 터미널.** `watch`와 관제 터미널을 Windows Terminal, conhost, ConPTY, VS Code의 터미널, macOS의 터미널에서 돌리지 않았다. 그림 테스트는 xterm.js 헤드리스 모델이다. VS Code가 Ctrl+S를 관제 터미널에 넘기는지는 시도하지 않았다. 동아시아 모호 폭 글자(●, ◆ 같은 것)를 두 칸으로 그리는 터미널은 시험하지 않았다(D30). 관제 터미널이 읽는 중 행을 지우는 CR과 `ESC[2K`가 Windows 콘솔에서 남김없이 지우는지, 깨운 종류의 기호(✓ ◎ ↻ ⚙ ✉ ◷ ⟲, 관제탑이 깨운 턴의 ⇢)가 Windows 콘솔의 글꼴에서 한 칸으로 그려지는지, 상태 줄의 둘째 줄이 실제 Claude Code에서(150칸 이상도) 어떻게 그려지는지는 보지 않았다. 입력이 tmux나 ssh를 거쳐 나뉘어 오는 타이밍은 합성한 입력 조각으로만 봤다.
- **오래 따라가기와 규모.** 실제 Claude Code 세션 옆에서 몇 분을 넘겨 따라간 실행은 없다. 세션이 많은 함대에서 `watch --all`의 CPU와 메모리는 재지 않았다.
- **관제 터미널의 다시 연결.** 닿지 않던 관제탑이 다시 답하는 경우는 관제 터미널이 아니라 포트 수준에서 TCP 중계로만 시험했다.

### 규모와 기록

- **규모.** 세션 600개, 트랜스크립트 합계 209 MB까지 1차 코드로 쟀다. 3차 A2에서는 101 MB 트랜스크립트 하나(서브에이전트 339개)의 틱, 상세, 명령 탭, 흐름 탭의 CPU를 쟀다([A2](#a2)). 물결 B에서는 그 사본(서브에이전트 디렉터리 없이)으로 페이지가 쪽과 바뀐 줄로 읽을 때를 쟀다([B](#b)). 수천 개 세션, 여러 긴 세션이 한꺼번에 자라는 관제탑, 그보다 큰 트랜스크립트는 재지 않았다.
- **0.5.3의 메모리와 틱.** 색인하는 프로세스의 메모리, 뜨거운 틱의 파일 호출, 함대 줄의 배치 비용은 갈래의 작성자가 측정 컨테이너에서 만든 기록으로 쟀다. 실제 기록으로 잰 것은 설계 단계의 원형이 이 컨테이너의 1.82 GB 사본(워크플로가 많은 세션 하나 포함)에서 잰 것뿐이고, 구현한 커밋에서 다시 재지 않았다. 관제탑의 얼굴 캐시는 만든 행 1,200 · 2,500개의 한눈 재생성으로만 쟀다. Windows(NTFS, Defender)에서는 어느 것도 재지 않았다. 함대 줄의 바뀜은 단위 테스트, `npm run render`, 콕핏 e2e로 봤다.
- **큰 함대에서 지시를 되돌리는 때.** 통과하는 `PreToolUse`에 실어 넘긴 지시는 턴이 끝났다는 말 뒤 10초 안에 인덱스가 표식을 읽지 못하면 대기로 돌아간다(ARCHITECTURE의 지시 7). 함대가 커서 한 번의 훑기가 10초를 넘을 때 표식을 읽기 전에 되돌리는지는 재지 않았다. 관제탑의 틱은 훑기가 도는 동안에도 쓸기를 한다.
- **실제 기록으로 한 마스킹.** 가린 내보내기의 측정과 비교는 모두 만든 함대로 했다. 실제 트랜스크립트에서 덜 가리거나 더 가리는 비율은 재지 않았다.
- **다른 기계에서 연 관제탑.** `--host`와 `--allow-host`, `https://<Host>` 출처를 받는 것은 같은 기계에서 Host·Origin 헤더를 흉내 낸 요청(단위 테스트와 product-11)으로만 봤다. 실제 원격 브라우저와 터널은 쓰지 않았다. 요청 본문이 한도의 8배를 넘으면 답하고 연결을 끊는 길([ARCHITECTURE의 보안 절](ARCHITECTURE.md#보안))도 루프백이 아닌 네트워크에서는 보지 않았다.
- **물결 B의 페이지 측정.** [B](#b)의 페이지 수치는 페이지가 읽는 쪽을 바꾼 26ab98b와 8e2a632 앞의 3177e23에서 잰 것이다. 물결 C가 명령 탭의 첫 줄과 가벼운 상세를 다시 쟀고([C](#c)), 그 밖의 행(`?after`, 상주 메모리)은 다시 재지 않았다.

### 검증과 CI

- **독립 검증의 빈 곳.** W2의 넷째 수정 바퀴와 통합 전 리드의 수정을 다룬 실행은 verifier.md를 쓰지 않았고, 통합 검증 뒤의 수정 바퀴는 자체 지시로 반박을 돌렸다. W2 뒤 재검증의 마지막 낮음 묶음(dc3d89e부터 f62f747까지)에는 따로 띄운 검증자가 없었다. 그 재검증의 수정 가운데 첫 바퀴 셋째 묶음(481bf57까지)의 다섯째 항목과 둘째 바퀴의 문서 항목에는 그것을 지키는 테스트가 없다. 어느 검증자의 범위에도 들지 않은 커밋은 [독립 검증](#독립-검증)의 표에 있다. 물결 E의 통합 검증은 물결 B 하네스 수정 갈래가 바꾼 제품 코드, 1507d62가 고친 문서(D71, S28, 흔들린 테스트의 행), 2aa042b가 고친 README의 샘플 문장을 읽지 않았다.
- **흔들린 테스트의 원인.** H2와 U1이 Windows에서 실패한 원인과, 관제 터미널의 꺼진 관제탑 테스트가 Windows에서 멈춘 원인, 0c03cd0의 Windows E2E에서 멈춤 확인이 저절로 닫힌 뒤 단추가 돌아오지 않은 원인은 확인하지 못했다([흔들린 테스트](#흔들린-테스트)). Windows E2E의 `ERR_NO_BUFFER_SPACE`가 Chromium의 `TcpPortRandomizationWin` 때문인지도 확인하지 못했다. 연결 실험은 그 옵션이 실패를 내는 것을 보였지만, 비율이 E2E의 3분의 1쯤이고 조건이 다르다([흔들린 테스트](#흔들린-테스트)).
- **단계 한도에 닿은 실행의 보고.** 단계 한도에 닿아 실패한 단계 뒤에 보고가 달리는지는 CI에서 보지 못했다. 본 것은 잡 한도에 닿아 취소되고 보고가 돌지 않은 경우다. Windows 러너에서 단계가 취소될 때의 규칙도 관찰하지 않았다.
- **정합성 하네스가 맞추지 않는 곳.** `watch`의 다음 보기는 돌리지 않는다(관제 터미널의 것만 돌리고, 둘은 같은 `src/cli/lines.js`로 그린다). 페이지의 깨운 말과 사실은 한국어 페이지에서만 맞춘다. 접힌 줄 안의 턴은 열어 보지 않는다. 페이지 접힌 줄의 종류별 말(`flow.kind.*`)은 하네스 밖이고 `test/unit/flow.test.js`가 본다. 쓰이지 않는 내보내기를 잡는 상시 검사는 없다(D48의 보충).
- **관제탑을 멈출 때의 경쟁.** `killAll`과 `server.close` 사이의 경쟁은 확인하지 않았다.
- **assist E2E가 넘기는 끊김.** `assist.test.js`가 넘기는 `/api/stream`의 끊김 코드(`ERR_INCOMPLETE_CHUNKED_ENCODING`, `ERR_EMPTY_RESPONSE`, `ERR_FAILED`)는 Linux에서 본 것이다. Windows가 끊긴 스트림을 다른 코드(`ERR_CONNECTION_RESET` 같은 것)로 알리면 그 시험들은 Windows에서 실패한다. a1b833b와 4dc4978의 Windows E2E에서는 통과했다.
- **증가율 가드와 출시 도구의 Windows.** `growth()`의 두 번째 보기가 CI 러너에서 흔들림을 줄이는지, 훅 닫힘 스크립트가 Windows의 연결(junction)과 경로에서 같은 판정을 내는지는 이 컨테이너에서만 봤다.
- **Linux의 CI.** CI는 Windows 러너에서만 돈다(D101). POSIX에서만 도는 단위 테스트(Windows 러너가 건너뛰는 18개)와 Linux의 그림 · E2E는 누가 Linux에서 돌릴 때만 돈다. 커밋 전의 `npm run check`는 CLAUDE.md의 약속일 뿐 무엇도 강제하지 않아서, Windows나 웹 편집기에서 만든 커밋과 다른 사람의 풀 리퀘스트는 Linux를 거치지 않는다. 시간대를 바꾸는 먼 시간대 실행은 bd4aa62의 CI([49302614746](https://github.com/d-j-lee/centaur-tower/actions/runs/49302614746))에서 처음 돌았다: `check` 잡 둘 모두 두 시간대에서 단위 테스트 2,922개 가운데 2,904 통과, 18 건너뜀, 실패 0.
- **감사 스크립트의 자동 실행.** npm 스크립트나 CI가 돌리지 않는다(S15). 고친 결함이 되살아나는지는 단위·E2E 테스트가 지키는 입력까지만 자동으로 확인된다.
- **사람이 이 화면으로 실제로 더 잘 관제하는지.** 사용 평가는 하지 않았다. 설계 근거는 [CHARTER](CHARTER.md)에 있다.
- **2차 최종 검증이 그리지 않은 화면.** 2차의 최종 검증은 실제 TTY와 브라우저로 그린 화면을 덮지 않았다. 그 검증의 CSS 발견은 코드만 읽은 것이다.
- **한 판의 Node.** 0.5.0의 검사는 측정 컨테이너에서 Node 22.23.5로만 돌렸다(그 컨테이너에는 Node 26.14.0도 있다). Node 26에서만 다른 결과는 CI가 처음 본다. 깊은 입력의 거절 이유가 Node 22와 26에서 갈린 것이 그 예다(b403192, [W3](#w3-관제탑에서-답하기)).
- **0.5.0의 시험이 가르지 못하는 곳.** 턴 안의 결정 줄에 `headless`를 넘기는 자리(흐름 탭이 그 줄에 넘기는 값)는 헤드리스 턴을 그리는 E2E가 없어 덮이지 않는다. 그 줄의 헤드리스 말은 `flow-page.test.js`의 표가 본다. 덱이 조합기에 넘기는 `health.answer`와 `main.js`의 `answerPolicyIs`는 같은 렌더의 같은 건강을 읽어서, 어느 한쪽을 지워도 화면이 같다. 둘을 가르는 시험이 없다.

## 알려진 한계

감사에서 PARTIAL로 남은 것은 [감사](#partial로-남은-것)에 있다. 아래는 그 밖에 알면서 받아들인 한계다. 감사 스크립트가 셈에 넣지 않은 변형이나 판정하지 않은 경우로 찍는 결과 가운데 틀린 쪽의 것은 여기나 [확인하지 못한 것](#확인하지-못한-것)에 모두 있다. ARCHITECTURE가 동작으로 이미 적은 한계는 여기서 되풀이하지 않고 그 절을 가리킨다. "확인" 칸의 뜻은 이렇다.

- **실행**: 그 함수(`gateCheck`, `analyzeCommand`, `evidenceFor`, `redact`)를 직접 불러 보거나 `centaur doctor`를 돌려 본 것. 게이트·증거·마스킹 표는 73e31bc에서 확인했다(2026-12-02). 2026-12-04에 001d837에서 그 표의 예 가운데 게이트 43줄, 증거 29줄, 마스킹 11줄을 다시 불러 표와 같게 읽는 것을 봤다. 2026-12-05에 d2940f0에서 같은 줄을 다시 불러 001d837의 출력과 바이트까지 같은 것을 봤다. 그 사이 `gate.js`, `shell.js`, `redact.js`는 바뀌지 않았고, `evidence.js`는 상태를 정하는 규칙을 그대로 함수(`decides`, `latestRuns`, `standingPasses`)로 옮기고 게이지가 기대는 실행의 이름(`restsOn`, `unclearRun`)을 더했다. 다시 부른 줄은 `evidenceFor`를 부르지 않으므로 이 부분은 diff를 읽어 따라간 것이다(코드).
- **도구**: 그 도구 자체를 돌려 잰 것. 판은 [검증의 층](#검증의-층)의 도구 표에 있다.
- **감사 <id>**: 그 스크립트의 판정 줄. 커밋은 [발견과 판정](#발견과-판정)의 표에 있다.
- **코드**: 코드를 읽어 확인한 것.
- **CI**: 그 CI 실행의 로그.
- **테스트(todo)**: 한계를 todo로 적어 둔 테스트. 고쳐지면 그 테스트가 알린다.
- **보고**: 그 변경의 작성자나 독립 검증이 보고했고 다시 돌리지 않은 것. 화면 표의 1차 행은 c2f1499까지의 수정을 넘겨받은 독립 검증의 것이다(2026-12-02). 2차 행은 그 패키지 커밋의 메시지나 재검증의 기록이다.

### 게이트

규칙과 읽는 법은 [ARCHITECTURE의 게이트 절](ARCHITECTURE.md#게이트)에 있다. 게이트는 알려진 위험한 표기의 목록이고 샌드박스가 아니다(D15). 아래 표의 예는 모두 묻지 않고 지나간다. 에이전트가 터미널에 키를 넣는 명령(D42) 가운데 게이트가 읽지 못하는 꼴은 ARCHITECTURE의 게이트 절과 D42의 대가에 있다.

| 놓치는 것 | 예 | 확인 |
|---|---|---|
| 읽는 겹의 한도. 실어 보내는 명령이 넷 이상이거나 괄호·그룹이 16겹을 넘으면 그 안을 읽지 않는다 | `ssh a ssh b ssh c ssh d git push --force origin main`, 괄호 17겹 안의 `git push --force origin main`. 세 겹과 16겹은 묻는다 | 실행 |
| 스크립트를 읽지 않는 셸 | `fish -c 'git push --force origin main'`, `mksh -c …`, `yash -c …` | 실행 |
| 다른 명령을 거쳐 셸이나 클라이언트로 가는 글, 파이프라인 가운데의 셸 | `echo 'rm -rf /home' \| cat \| bash`, `echo "DROP TABLE users" \| tee log \| psql`, `cat <<'EOF' \| bash \| tee log` 본문의 `git push --force`. PowerShell의 `$s \| bash`, `Get-Content x.sh \| bash` | 실행 |
| `find -exec`로 띄운 셸 | `find . -name '*.tmp' -exec sh -c 'rm -rf "$1"' _ {} \;`. `-exec rm -rf {} \;`는 묻는다 | 감사 gate-hooks-2, 실행 |
| 실행할 때에야 정해지는 명령과 다른 언어 안의 일(D15) | `X=git; $X push --force origin main`, `env $(cat .env) rm -rf src`, `{rm,-rf} /x`, `python -c 'import shutil; shutil.rmtree("src")'` | 실행 |
| PowerShell의 식으로 지은 인자 | `git push ('-f')`, `git push '-f'.ToString()`(7.4.6의 파서: 괄호 식과 멤버 호출이고 값은 `-f`다), `Remove-Item -Path:"src".Trim()-Recurse`(멤버 호출 뒤의 `-Recurse`는 따로 된 매개변수인데 한 낱말로 읽는다) | 실행 |
| PowerShell이 멤버·인덱스 식이나 `-Name:` 뒤의 스크립트 블록·해시테이블에서 끝내는 토큰 | `git push "a"[0]-f`, `git push (1).x-f`, `git push -o:{a}-f`, `Remove-Item -Path:@{a=1}-Recurse`. 7.4.6의 파서는 식이나 값 뒤의 `-f`·`-Recurse`를 따로 된 매개변수로 읽는데, 앞 낱말에 붙여 한 낱말로 읽는다 | 실행 |
| 파일 이름만 준 `git checkout`, 브랜치를 덮어쓰는 `-C`·`-B` | `git checkout src/app.js`는 그 파일의 커밋하지 않은 변경을 버린다. `git switch -C main origin/main`, `git checkout -B main origin/main`. `git checkout -- src/app.js`와 `git checkout .`는 묻는다 | 감사 gate-hooks-4, 실행 |
| 줄에 글로 적히지 않은 SQL, `FROM` 없는 `DELETE` | `psql -f drop_all.sql`, `cat q.sql \| psql`, `Q="DELETE FROM users"; psql -c "$Q"`, `psql -c "$(cat q.sql)"`. `sqlcmd -Q "DELETE users"`, `DELETE t1 FROM t1 JOIN t2 …`, `DELETE TOP (10) FROM users` | 감사 gate-hooks-8, 실행 |
| 규칙이 없는 명령 | `dropdb prod`, `docker volume rm data`, `gh secret delete TOKEN`, `git push --prune origin` | 실행 |
| 세션의 작업 디렉터리를 모른다(S11) | `cd ../other && rm -rf build`, `cd /srv/prod/data && rm -rf out`, `cd ~ && rm -rf build`. 세션 트리를 절대 경로로 가리킨 `rm -rf /work/app/build`는 묻는다 | 감사 gate-hooks-9·10, 실행 |
| 훅이 돌지 않는 도구에 건 사용자 규칙 | `"tool": "Write\|Edit"`인 규칙은 걸리지 않는데, `centaur doctor`는 `ok … 10 built-in rule(s), 1 of your own`이라고만 한다 | 감사 gate-hooks-6, 실행 |
| UTF-16 빅엔디언으로 저장한 `config.json` | 사용자 규칙이 꺼진다. `centaur doctor`는 그 파일을 FAIL로 알린다 | 감사 gate-hooks-6, 실행 |
| 함수 본문 뒤의 낱말 가운데 bash와 dash가 문법 오류로 거절하는 줄 | `echo "$(f(){ ls; } case $1 in (a) ls;; (b) rm -rf /home/u;; esac)"`. bash 5.2.21과 dash는 아무것도 돌리지 않는다. zsh는 재지 않았다 | 보고(독립 검증) |
| `.`으로 시작하는 성분의 glob. dash와 MSYS 런타임은 `.?`·`.*`를 `..`에 맞추는데, 게이트는 첫 성분만 보고 무해한 대상으로 읽는다 | `rm -rf node_modules/.?/src`, `find node_modules/.* -delete`, 이스케이프하거나 따옴표로 싼 점(`find node_modules/\.* -delete`, `rm -rf node_modules/"."?/src`) | 실행 |
| cmd 안의 cmd. 안쪽 cmd가 받는 줄의 따옴표 구조를 바깥 읽기가 잃는다 | PowerShell의 `cmd /c 'cmd /c ""C:\Program Files\Git\cmd\git.exe" push --force"'` | 실행 |
| cmd가 실어 낸 `echo`를 바깥 호스트가 셸로 파이프하는 것 | `cmd //c "echo rm -rf ~ x" \| sh` | 실행 |
| `${…}`로 시작한 PowerShell 낱말에 붙은 글. 배치 파일 심의 cmd 줄에 넣지 않는다 | `az ${x}'&rd' /s /q C:\work`(7.4.6의 파서는 낱말 하나로 읽고 Legacy는 `a&rd`를 따옴표 없이 넘긴다). `az $x'&rd' /s /q C:\work`는 묻는다. 0.5.0도 묻지 않았다 | 보고(독립 검증), 실행 |
| 멈춤 표시가 둘 이상인 줄에서 읽기가 앞의 것을 잘못 멈추고 뒤의 것이 진짜일 때. 게이트의 다른 읽기도 모든 `--%`를 같은 쪽으로만 읽는다 | `git -a:<#c#> --% x ; cmd /c --% rd /s /q C:\work`(앞의 `--%`는 `-a:`의 값이다). 0.5.0도 묻지 않았다 | 보고(독립 검증), 실행 |
| 멈춤 표시 뒤의 글을 받는 셸·PowerShell·`iex`·운반 명령. 읽기는 `--%` 낱말을 실어 보낼 줄로 친다 | `bash -c --% "rm -rf /work"`, `pwsh -c --% Remove-Item -Recurse -Force C:\work`, `docker exec c --% rm -rf /work`. 0.5.0도 묻지 않았다 | 보고(독립 검증), 실행 |
| PowerShell에 글을 넘기는 다른 길. 읽기는 `-Command`와 그 앞부분(`-c`, `-com` 같은 것)만 PowerShell 글로 읽는다 | `pwsh --command '…'`, `pwsh /c '…'`, `pwsh -cwa '…'`, Bash에서 줄표를 바꾼 `pwsh –c '…'`, 표준 입력으로 넘긴 `echo 'git push --force origin main' \| pwsh -c -`, `'git push --force origin main' \| iex`, `Start-Process pwsh -ArgumentList '-c', 'Remove-Item -Recurse -Force C:\w'`, base64로 인코딩한 `pwsh -e …`·`-EncodedCommand …`(읽기는 base64를 풀지 않는다). pwsh 7.4.6은 이 철자들을 모두 돌린다(검증자가 무해한 명령으로 확인). 0.5.0도 묻지 않았다 | 보고(독립 검증), 실행 |
| PowerShell의 점 소싱과 겹친 대입 | `. Remove-Item -Recurse -Force C:\work`, `$a = $b = Remove-Item -Recurse -Force C:\work`. 0.5.0도 묻지 않았다 | 보고(독립 검증), 실행 |
| PowerShell 7의 `` `u{…} `` 이스케이프로 적은 낱말. 읽기는 그것을 풀지 않는다(5.1에는 그 이스케이프가 없다) | `` git push `u{2d}f origin main ``, `` git push "`u{2d}`u{2d}force" origin main ``, 멈춤 표시 `` cmd /c `u{2d}-% rd /s /q C:\work ``. 0.5.0도 묻지 않았다 | 보고(독립 검증), 실행 |
| 낱말 가운데의 cmd 스위치. ReactOS의 cmd.c는 줄 어디서든 `/`를 찾는데, 읽기는 낱말 앞이나 그 앞의 구분자 `,`·`;`·`=` 뒤에서만 찾는다(cmd.exe로 재지 않았다) | `cmd x/c rd /s /q C:\work`. 0.5.0도 묻지 않았다 | 보고(독립 검증), 실행 |
| Git Bash에서 띄운 배치 파일 심. 심의 줄을 cmd로 읽는 것은 PowerShell에서만이다 | Bash 도구의 `az group list '&' az group delete -n x --yes`, `mvn test '&' git push --force origin main`. MSYS는 빈칸이나 `"`가 든 낱말만 싸므로 `&`가 cmd에 그대로 간다고 본다(Git Bash로 재지 않았다). 0.5.0도 묻지 않았고, PowerShell에서는 묻는다 | 보고(독립 검증), 실행 |

잘못 묻는 쪽도 있다. 묻는 값은 싸지만 사람의 주의를 쓴다. 임시 디렉터리 변수를 거친 삭제는 어떻게 적었든 묻는다(`rm -rf "${TMPDIR:-/tmp}/x"`, PowerShell의 `$env:TEMP\x`, D25). 파이프라인 첫 명령의 히어독은 셸에 닿지 않아도 스크립트로 읽어 `cat > /tmp/notes.md <<'EOF' | sh` 본문의 `git push --force`에 묻는다. 정리용 관용구 `tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT`, `--staged`의 접두어인 `git restore --st`, bash보다 넓게 읽는 중괄호(`rm -rf {..}`)도 묻는다. cmd가 받는 줄을 POSIX 셸로도 읽으므로(D102) 그 읽기가 `\`를 이스케이프로 읽는 Windows 경로에 0.5.0처럼 묻는다: `cmd /c "npx rimraf node_modules\.cache"`, `cmd /c "rm -rf node_modules\.cache"`, `cmd //c "rd /s /q node_modules\\.cache"`. 그 읽기는 cmd의 `rd`·`del`도 0.5.0처럼 읽어 DEL의 속성 스위치를 대상으로 보므로 `cmd /c "del /s /a:h node_modules"`에도 묻는다. 배치 파일 심일 수 있는 프로그램에 PowerShell이 `--%`로 넘긴 글이 든 cmd의 줄도 그 읽기로 읽으므로 `npm --% run build & rd /s /q node_modules\.cache`에도 묻는다(0.5.0은 묻지 않았다). 그 Legacy 줄의 읽기는 거기서 찾은 리다이렉션을 프로젝트의 변경으로 세므로(증거로는 세지 않는 읽기여도 변경은 센다) PowerShell의 `node -e 'console.log(1>0)'`, `cargo test -- --exact 'a>b'`, `awk '{print "err" > "/dev/stderr"}' f`는 바꾸는 명령이 되어, 통과한 검사 뒤에 오면 수정 후 미검증이다. 0.5.1이 더한 robocopy 규칙(0.5.0에는 없었다)도 그 읽기에서 같은 까닭으로 `cmd /c "robocopy empty node_modules\.cache /MIR"`에 묻는다. 값이 `--%`인 낱말이 있는 줄은 그것이 멈추지 않은 읽기로도 읽으므로, PowerShell 7이 글로 넘겨 돌지 않는 명령에도 묻는다(`git --% log; Remove-Item -Recurse src`). 모두 실행으로 확인했다. tmux 설정 파일을 읽는 판정도 틀릴 때는 묻는 쪽으로 틀린다(보고, W1 통합 검증).

게이트 밖의 한계도 둘 있다. `--%` 글의 갈리는 구간에서 열려 뒤의 줄에서 닫히는 `<#`와 `@{`는 아직 증거로 센다: PowerShell 7에서만 도는 `git --% log && <#`의 다음 줄 `#> git push -f origin main`은 푸시로 센다(게이트는 묻는다). 그 줄의 푸시를 세는 것은 0.5.1부터다(0.5.0은 세지도 묻지도 않았다). cmd의 겹마다 그 줄을 여러 가지로 읽으므로, cmd 셋을 겹친 20만 글자의 줄(`cmd //c 'cmd /c cmd /c "e f" … & rm -rf src'`)은 검사 한 번에 3초쯤 걸린다. 길이에 비례해 는다(실행). `docker run --entrypoint` 뒤에 모르는 실행 옵션이 많은 줄은 이미지 자리의 후보마다 긴 마지막 낱말을 함께 넘겨, 길이의 1.5제곱쯤으로 는다(0.5.0부터). 5만 글자에 0.5.0은 3초쯤, 0.5.2는 5초쯤이고, 그 뒤의 글에 `--%`가 있으면 세 읽기가 곱해져 15~18초쯤이다(실행). 그 꼴이 70만 글자쯤이면 PreToolUse 훅의 시간 한도(600초)에 닿는다(0.5.0은 200만 글자쯤, 외삽). 시간을 넘긴 훅은 호출을 막지 못하고 호출은 평소 권한 흐름으로 간다([GROUND-TRUTH](GROUND-TRUTH.md)).

### 증거

증거 상태와 무엇이 검사이고 변경인지는 [ARCHITECTURE의 증거 절](ARCHITECTURE.md#증거)에 있다. 아래는 검증됨이 남거나 생기는 쪽, 곧 위험한 쪽으로 틀리는 것이다.

| 놓치는 것 | 예 | 확인 |
|---|---|---|
| 파일을 쓰는 스크립트나 프로그램의 실행은 변경이 아니다. 명령줄만으로는 무엇을 쓰는지 알 수 없다 | 통과한 테스트 뒤의 `python scripts/codemod.py src/`에도 검증됨이 남는다 | 감사 core-5, gate-hooks-11, 실행 |
| 맨 셸에 직접 준 히어스트링은 변경이 아니다. 히어독은 무엇을 담든 변경이다 | `bash <<< 'sed -i s/a/b/ src/x.js'` 뒤에도 검증됨이 남는다 | 실행 |
| 컨테이너 안에서 돈 검사는 검사가 아니다 | `docker compose run app npm test`가 실패해도 앞의 검증됨이 남는다 | 감사 gate-hooks-11, 실행 |
| 검사로 읽지만 아무것도 확인하지 않을 수 있는 실행 | `docker build -t shop-api .`, `npm run build:docs`(빌드). 환경 변수로 준 옵션(`PYTEST_ADDOPTS=--collect-only pytest`, `MAVEN_ARGS`, `GOFLAGS`). 종료 코드를 0으로 고정한 린트(`ruff check --exit-zero`, `golangci-lint run --issues-exit-code=0`). `go test -run=^$`, `go test -exec=/bin/true`. `sudo -l npm test`. `\|\|` 뒤라 돌지 않은 검사(`true \|\| npm test`) | 감사 core-5, 실행, 도구 |
| 파일을 고치는데 린트로 읽는 실행 | `golangci-lint fmt --diff=false` | 실행, 도구 |
| 검사 뒤의 변경으로 놓이지 않는 쓰기(D29) | 백그라운드로 보낸 쓰기(`prettier --write . & npm test`), 줄이 끝날 때 도는 `trap` 처리기의 쓰기 | 실행 |
| 결과가 가려졌는데 모르는 것 | 첫 검사 뒤에 건 `trap`(`npm test && trap "exit 0" EXIT && npm test`), PowerShell의 `trap { }`. PowerShell에서 배치 파일 심의 cmd가 다른 명령으로 끝내는 검사: `mvn`이 `mvn.cmd`일 때의 `mvn test '&' echo done`과 `mvn --% test & echo done`(0.5.0은 `&`를 PowerShell의 연산자로 읽어 가렸다), 이름으로 배치 파일임이 분명한 `./gradlew.bat test '&' echo done`. 그 읽기로 가리면 `dotnet test --filter "A\|B"` 같은 평범한 실행까지 가려진다 | 실행 |
| PowerShell이 멈추지 않는데 읽기가 멈춘 것으로 보는 `--%`. 읽기는 뒤의 명령을 글로 친다(게이트는 멈추지 않은 읽기로도 읽는다) | 배열의 원소 뒤(`npm test a, --% ; exit 0`), 콜론을 이스케이프한 매개변수 뒤(`` npm test -a`: --% ; exit 0 ``), 이름에 `.`이 든 `-a.b: -a: --%`, 주석이 낀 `-a:<#c#> --%`. 가려짐도, 그 뒤의 푸시도 놓친다. 0.5.0은 그런 줄 다수에서 가려짐과 푸시를 셌다(`&`·`;` 뒤를 PowerShell로 읽었다) | 보고(독립 검증), 실행 |
| 함수 호출의 구석. 본문의 `cd`가 실제로는 돌지 않는데 적용해, 뒤의 쓰기를 스크래치로 읽는다 | `f() { return; cd /tmp; }; f; rm -rf build`, 같은 함수를 `command f`, `builtin f`, `unset -f f; f`로 부른 뒤의 쓰기 | 실행 |
| `env -C`를 여럿 준 줄. GNU env는 마지막 `-C`를 시작 디렉터리에 대고 쓰는데, 해석기는 이어 붙인다 | `env -C ../other -C . npm test`는 여기서 도는데 다른 곳의 검사로 읽혀 그 실패가 빠진다 | 실행, 도구 |

Gradle은 8.14.3으로 쟀다.

| 줄 | 읽기 | 실제 |
|---|---|---|
| `gradle check -x test` | 린트 | `check`에 `test` 말고 검증 작업이 없는 빌드(java 플러그인만)에서는 아무것도 돌지 않고 0으로 끝나, 린트 통과로 읽힌다 |
| `gradle test -x :test` | 검사 아님 | 뿌리에도 테스트가 있는 다중 프로젝트에서는 하위 프로젝트의 테스트가 돈다. 그 실패가 빠진다 |
| `gradle testDebugUnitTest -x=:test` | 검사 아님 | `testDebugUnitTest`가 돈다. `test`로 시작하는 작업도 뺀 것으로 읽는다 |
| `gradle test -x :app:test -x :lib:test`(프로젝트마다 하나씩 다 뺀 것), `gradle :my-lib:test -x :mL:test`(하이픈 이름의 약어), `gradle -p app test -x :app:test`(하위 프로젝트에서 돈 것), `gradle testClasses` | 테스트 | 테스트가 돌지 않고 0으로 끝난다 |

make는 GNU make 4.3으로 쟀다.

| 줄 | 읽기 | 실제 |
|---|---|---|
| 확장으로 쓴 `MAKEFLAGS`(D28): `X=t; MAKEFLAGS=$X make test`, `MAKEFLAGS="$(echo -t)" make test`. 실행할 때 만드는 정의: `source <(echo export MAKEFLAGS=n); make test`, `export $(echo MAKEFLAGS=n)`, `eval`. 빈칸을 넣어 make에 넘긴 정의: `make test 'MAKEFLAGS = t'` | 테스트 | 레시피가 돌지 않거나 대상을 건드리기만 한다 |
| 내보내지 않은 `MAKEFLAGS=t; make test`(`printf -v`, `declare -n`, `local`도) | 검사 아님, 변경 | make는 그 값을 보지 않고 레시피를 돌린다. 그 실패가 빠진다 |
| `&&` 뒤·분기·반복 안의 정의: `export MAKEFLAGS=t; true && export MAKEFLAGS=-k; make test` | 검사 아님 | 레시피가 돌았다 |
| `export MAKEFLAGS=t; sudo make test` | 검사 아님 | sudo의 env_reset이 그 정의를 지운다(문서) |
| `make -n fmt`, `make -q fmt`, `--dry`, `--just` | 변경 아님 | `+`가 붙은 레시피 줄은 그래도 돈다 |
| 줄 밖의 정의(물려받은 환경, `.bashrc`, Makefile의 `MAKEFLAGS +=`) | 보이지 않는다 | — |

모두 실행으로 읽기를 확인했고, 도구가 실제로 한 일은 그 도구로 쟀다(sudo의 env_reset만 문서).

잘못 낡음이나 잘못 실패로 가는 쪽도 있다. 검사 뒤의 변경은 줄마다, 종류마다 본다. 그래서 `npm test && sed -i … && npm run lint`도 수정 후 미검증이고, `npm test && echo x > .done`처럼 프로젝트의 어떤 파일을 써도 그렇다. `echo x > ${TMPDIR:?}/x`는 변경으로 센다(`${TMPDIR:-/tmp}`, `$TMPDIR`, `/tmp`는 스크래치). make 4.4에만 있는 옵션을 make 4.3에서 쓴 줄(`make --shuffle test`, make가 옵션을 거절하고 2로 끝난다)과 실행기 뒤의 대입(`timeout 60 MAKEFLAGS=-j8 make test`, `timeout`이 그 대입을 명령 이름으로 실행하려다 127로 끝난다)은 검사로 읽혀 실패 중이 된다. 모두 실행과 도구로 확인했다. 작은따옴표로 싼 인자가 경로보다 앞에 오는 단순 명령(`Set-Content -Value 'hi' -Path $env:TEMP\x.txt`, `printf 'hi' > $TMPDIR/x.txt`)은 그 명령의 확장을 하나도 읽지 않아, 스크래치에 쓴 것도 변경으로 센다. 작은따옴표 안의 `$`를 찾는 규칙이 닫는 따옴표에서부터 맞기 때문이다(A1 전부터, 문서 검증자의 탐침). 돌기 전에 거부된, 파일을 바꾸는 셸 명령도 변경으로 센다: 통과한 테스트 뒤에 거부된 `sed -i`가 있으면 수정 후 미검증(편집 1)이다(실행, 2026-12-07).

### 마스킹

마스킹은 `redact.js`가 아는 형태만 가린다(D20). 어떻게 가리는지는 [ARCHITECTURE의 마스킹 절](ARCHITECTURE.md#마스킹)에 있다. 가린 스냅샷도 밖에 내놓기 전에 사람이 읽어야 한다. 아래 표의 확인은 모두 실행이다.

| 남는 것 | 예 |
|---|---|
| 한 레코드의 글 블록은 줄바꿈으로 이어 한 글로 가린다. 줄을 잇는 `\`가 다음 줄의 머리를 값으로 가져간다 | `aws configure set aws_secret_access_key \` 다음 줄에 `aws configure set aws_secret_access_key X`가 오면 `X`가 보인다. `vault login \` 다음 줄의 `vault login <토큰>`은 토큰이 통째로 보인다 |
| 다음 줄에 놓인 플래그 값 | `mysql --password` 다음 줄의 값 |
| 모르는 자격 증명 플래그 | `--secret-key <값>` |
| 따옴표 안의 여섯 글자 미만 값 | `password = "ab12c"` |
| 리다이렉션에 바로 붙은 AWS 키 id | `AKIA…2>&1` |
| curl과 httpie의 몇 꼴 | `curl -U <사용자>:<비밀번호>`(프록시), 콜론 뒤를 따옴표로 감싼 `curl -u deploy:"…"`와 `http -a deploy:"…"` |
| 기본값 문법의 값 | `${NAME+값}`의 값. `${NAME:-값}`은 이름이 자격 증명을 뜻할 때(`password=${DB_PASSWORD:-값}`)만 가리고, `password=${PW:-값}`과 `api_key: "${KEY:-값}"`의 값은 남는다 |
| 모르는 형식(D20) | `AccountKey=…`, `Cookie: session=…`, `SG.…`, 코드 뒤의 리터럴(`apiKey: process.env.KEY \|\| "…"`) |
| 긴 쪽 규칙이 적힌 글에서도 맞지 않는 바깥 자격 증명(D27) | 안쪽 토큰만 가려지고 머리와 꼬리가 남는다: `AIzaJWVZYVVQ_‹redacted›_JQVJ`. `Bearer_…`도 같다 |
| 비밀 안에서만 다른 두 값은 가린 스냅샷에서 하나다(D23) | `keys/AKIAIOSFODNN7EXAMPLE.json`과 `keys/AKIAIOSFODNN7EXAMPLF.json`은 둘 다 `keys/‹redacted›.json`이 되어, 두 파일을 쓴 턴은 가리지 않으면 파일 2개, 가린 스토리에서는 1개다 |
| 메일 주소의 몇 꼴(메일 가림을 켠 곳: `--redact-emails`, 보좌 세션, 일지의 글) | `(at)`로 풀어 쓴 주소, 점이 없는 호스트(`alice@corp`, `root@localhost`), 마지막 이름에 글자가 없는 것(`lodash@4.17.21`, 괄호 없는 IP의 `root@10.0.0.1`), 이름 가운데 든 SHY(U+00AD)나 폭 없는 문자 앞의 부분(`k`, SHY, `im@corp.com`으로 쓰면 `k`가 남는다), 도메인 안의 폭 없는 문자(주소로 읽히지 않아 통째로 남는다), 따옴표 사이가 64자를 넘는 이름, 글자·숫자·`\` 바로 뒤에서 여는 따옴표 이름(JSON 글에서 `\n` 바로 뒤에 쓴 `\"kim lee\"@corp.example`, 그리고 `x"kim lee"@corp.example`는 통째로 남는다), 글자나 숫자가 없는 따옴표 이름(`"_"@corp.example`의 도메인), `．` · `。` · `｡` 뒤의 마지막 이름이 라틴 글자가 아닌 주소(`홍길동＠회사。한국`은 남는다. `.`로 쓴 `홍길동＠회사.한국`은 가린다) |

더 가리는 쪽도 있다. 산문의 낱말이 가려지고(`the docker login -p flag is insecure`의 `flag`), `Authorization: Bearer <JWT>`는 `Authorization: ‹redacted›`가 되며, `--redact-emails`에서는 URL 비밀번호 뒤의 호스트까지 가려진다(D27). 메일 가림은 메일 주소가 아닌 user@host 꼴(`git@github.com:org/repo`, `deploy@prod.example.com`), 주소 앞에 띄어 쓰지 않고 붙인 낱말(`山田さんのアドレスはyamada@corp.co.jpです`는 `‹email›です`, `연락처kim@corp.com`은 `‹email›`), 따옴표 글 뒤에 붙은 `@host.tld`(`echo "$USER"@example.com`), `%40`으로 쓴 같은 꼴(`a%40b.json`)도 가리고, 붙여 쓴 두 주소(`kim@corp.com이랑lee@corp.com`)는 가린 수 하나로 센다(D114). 이름이 RFC 5322가 허락하는 글자를 모두 품으므로 `key=kim@corp.com`은 키까지 `‹email›`이 되고, URL의 질의에 인코딩하지 않은 `@`가 있으면 호스트와 경로까지 함께 가려지며(`https://app.example/invite?email=kim@corp.example&x=1`은 `https://‹email›&x=1`), 주소 바로 뒤의 `。`에 라틴 글자의 낱말이 이어지면 그 낱말도 가려진다(`kim@corp.com。Thanks`는 `‹email›`. 다른 문자의 낱말은 남아 `メールは kim@corp.com。よろしく`는 `メールは ‹email›。よろしく`). 중국어 · 일본어 글의 `＠`나 `@` 뒤에 `。`와 라틴 글자 두 자 이상이 오면 주소가 없어도 가려진다(`田中＠営業部。OKです`는 `‹email›です`). 주소가 든 글을 메일까지 가리는 데는 0.5.3의 ASCII 규칙보다 몇 배 오래 걸린다. 13702b9(0.5.3)과 142b4de에서 주소가 든 1 · 2 · 4 · 8 MB(UTF-8)의 글을 크기마다 다섯 번 재어 그 중앙값을 견주기를, 두 판을 번갈아 다섯 차례 했다(측정 컨테이너, 4코어, Node 22.23.5, 2026-12-22): 한국어 · 영어가 섞인 글은 5.3–9.1배, 한국어만 쓴 글은 6.9–11배였고, 가장 큰 8 MB에서는 6.1–6.5배와 7.2–8.1배였다(0.5.3 쪽이 14–409 ms). 크기가 두 배면 시간도 두 배쯤이라 길이에 선형이다. `@`의 어느 꼴도 없는 글은 규칙을 읽지 않아 0.5.3과 같다(`redact.js`의 `mayHoldMail`).

### 문과 훅

행위자와 경로, 티켓은 [ARCHITECTURE의 보안 절](ARCHITECTURE.md#보안)에 있다. 그 절은 같은 사용자의 프로세스를 범위 밖에 둔다. 아래는 그 안에서 확인한 구석이다.

| 한계 | 확인 |
|---|---|
| `POST /api/policy/ack`는 사람 행위자 누구나 부른다(경로 `policy.ack`, 행위자 `page`·`console`·`terminal`, `src/server/routes/presence.js`). 터미널의 자격으로도 정책 변경 경보를 지울 수 있다 | 코드 |
| 조종사(`pilot`) 행위자는 종류만 있고 자격을 내는 길이 없다. 경로 표 전체와 예전 처리기의 403은 시험이 문을 감싸 지은 행위자로만 확인했다(`test/unit/pilot-door.test.js`) | 코드 |
| `Stop`에서 질문이나 끝을 모르는 쉼(`question`·`unknown_end`)으로 붙잡힌 조종사 지금 항목은 사람의 다음 프롬프트까지 붙잡혀 있지 않다. 사람이 치지 않아도 다른 무엇이 연 턴의 통과하는 도구 호출(턴 도중의 가드만 지나면)이나 질문으로 끝나지 않은 다음 `Stop`에서 간다. 같은 자리의 사람의 턴 끝 지시는 `held`로 남아 사람을 기다린다. 0.6.0에서는 데스크의 저널을 손으로 고치지 않는 한 닿지 않는다: 사람의 경로가 출처 `pilot`을 거절하고 조종사의 경로가 없어 그런 항목이 생기지 않는다(D111). 다시 띄운 관제탑은 저널에 적힌 출처 `pilot`을 그대로 읽는다 | 코드(`src/store/desk.js`의 `directiveFrom`) |
| 사람이 연 턴에서 조종사 항목이 비켜서지 않는다. `UserPromptSubmit`에서는 내주지 않지만, 기다리던 조종사 지금 항목이 그 턴의 첫 통과하는 도구 호출에서 갈 수 있다. 0.6.0에서는 위와 같은 까닭으로 닿지 않는다 | 코드 |
| 결정되지 않은 승인 요청은 턴 도중의 조종사 가드(`pilotRelease`)를 붙잡지 않는다. 이 세션에 결정을 기다리는 요청이 있어도 도구 호출에서 조종사 지금 항목이 간다. 메인 세션의 게이트 요청은 그 호출을 막고 기다리므로, 둘이 겹치는 것은 백그라운드 서브에이전트의 요청이 기다리는 동안 메인 턴이 돌 때다(추론). 0.6.0에서는 위와 같은 까닭으로 닿지 않는다 | 코드 |
| 티켓은 무작위 24바이트의 base64url 32자라서 64개에 하나꼴로 `-`로 끝난다. 링크 끝의 `-`를 떼어 여는 터미널에서는 그 링크가 401 `ticket_unknown`을 받는다 | 보고 |
| 다른 사이트가 쓰레기 `#ticket=`을 실은 링크로 페이지를 열게 하면 관제탑은 429와 경보를 낸다 | 보고 |
| `/hook/context`는 토큰 없이 답하므로 같은 사용자의 프로세스가 지시를 받아 볼 수 있고, 관제탑이 이 기계에서만 닿을 때 판 헤더를 붙이면 세션의 첫 요청도 받는다(D61) | 보고 |
| `Stop` 훅의 `stop_hook_active` 판단은 `tower.json`을 믿는다. 그 파일을 바꿔 중계를 세운 프로세스는 세션을 계속 이어 가게 할 수 있다(20번 중 20번 재현) | 보고 |
| denied·withdrawn 집계는 관제탑을 거친 승인만 본다 | 보고 |

### 화면

헤드리스 Chromium에서만 돌렸다. 1차 행 가운데 "보고(1차)"인 것은 W2가 바꾼 배치(22d4c2e)에서 다시 보지 않았다.

| 한계 | 확인 |
|---|---|
| "확인함으로 표시"를 누르고 답이 오기 전에 `j`·`k`로 다른 세션으로 옮기면, 그 요청이 실패해도 오류가 어디에도 보이지 않는다. 덱이 세션마다 새로 만들어지기 때문이다 | 코드 |
| 스크롤 키를 덱으로 보낸 뒤의 Tab은 덱의 맨 위에서 시작하고 페이지가 그리로 뛴다 | 보고(1차) |
| 980px 이하에서도 랙을 클릭한 뒤의 스크롤 키는 포커스를 덱 영역으로 옮긴다 | 보고(1차) |
| 키보드로만 랙에 둔 포커스는 스크롤 키를 랙에 둔다. 마우스로 랙을 클릭한 뒤 키보드로 랙 안에서 옮긴 포커스는 그 클릭으로 쳐서 스크롤 키가 덱으로 간다 | 코드 |
| 첫 스트립과 마지막 스트립에서 `j`·`k`는 움직이지 않는다. 열린 세션의 스트립이 보이지 않으면 `j`·`k`는 보이는 첫 스트립으로 간다 | 코드 |
| 긴 랙의 끝 근처에서 `j`·`k`로 옮기면 페이지 전체가 함께 스크롤되어 맨 위의 머리글이 화면 밖으로 밀려날 수 있다 | 보고(1차) |
| 실시간 갱신은 소식 뒤 250 ms를 기다려 한 번 읽는데, 그 대기는 소식이 올 때마다 다시 시작한다. 소식이 끊이지 않으면 읽기가 그만큼 늦는다 | 코드 |
| 페이지는 60초마다 보드를 통째로 읽고, 그 사이에는 소식이 이름을 댄 세션의 행만 읽는다. 그 사이에 합쳐진 행은 페이지의 순서를 지키고, 어느 소식도 이름을 대지 않은 세션은 다음 전체 읽기까지 기다린다 | 보고 |
| 갱신 한 번이 옮기는 양은 목표(전체 읽기의 20%)를 다 맞추지 못한다([규모와 시간](#규모와-시간)) | 보고 |
| 1024×768에서 아래 끝을 보는 검사는 작성란이 저절로 열린 덱을 건너뛴다. 그 크기의 여백은 약 30 px이다 | 보고 |
| 명령의 풀이(`title`)에는 `⟨U+XXXX⟩` 표시만 들어가고 왼쪽→오른쪽 재정의는 들어가지 못한다. 그 안의 오른쪽→왼쪽 글자는 브라우저가 순서를 바꿀 수 있다. 표시하지 않는 문자와 말 속의 명령은 D26의 대가에 있다 | 코드 |
| 끝난 작업과 하는 중인 작업의 제목에 든 숨은 문자 표시는 작업 목록의 `span` 규칙(`web/styles.css`)을 받아 경고색 대신 연필색이 되고, 끝난 작업에서는 줄이 그어진다. 코드를 읽어 찾았고 브라우저로 그려 보지 않았다 | 보고 |
| 레일이 덱 옆에 붙어 있으면 모든 데모 덱의 칩이 두 줄인 너비가 있다: 잰 너비 가운데 한국어는 1600·1700px, 영어는 1600px부터 1850px까지다. 영어는 1899px에서도 10개 가운데 6개가 두 줄이다. 1600–1700px의 덱은 804–882 px로 1366px의 덱보다 좁고, 영어의 칩 말은 더 길다. 랙이나 레일의 너비는 정하지 않았다(D70). 수는 [B에서 잰 것](#b)에 있다 | 보고(e41a023의 페이지 쪽 수정자, 물결 B 문서의 검증자) |
| 영어 1920×1080의 덱 3과 5는 글꼴에 따라 첫 화면이 짧을 수 있다. 측정 컨테이너의 글꼴로는 머리의 단추가 약 5.6 px 차이로 머리 첫 줄에 들어 짧지 않지만, 단추가 1.7% 넓으면 둘째 줄로 가 흐름이 예산 454 px보다 낮게(461 px) 시작한다. CI 러너의 글꼴로는 짧다(a1b833b: ubuntu 461 px, windows 463 px). `layout.test.js`의 영어 첫 화면 테스트는 이 둘을 짧든 아니든 받되 머리 단추 한 줄(37 px)보다 더 짧으면 실패하고, 어느 쪽이었는지를 진단 줄로 남긴다. 다른 덱은 짧지 않아야 한다. 1024×768의 덱 5는 물결 C에서 목록을 벗어났다. 목록은 Linux의 두 대체 글꼴로만 확인했다 | 테스트 |
| 거절된 앞 쪽(명령 탭의 "이전 명령 더 보기")의 알림은, 그사이 밀린 변화를 묻는 뒤 쪽이 곧바로 와서 약 20 ms 뒤에 지워진다. 목록 자체는 맞다 | 보고(셋째 바퀴의 확인 검증자) |
| 1024×768에서 승인 요청 띠가 펼쳐져 있으면(1200px보다 좁은 창은 띠를 펼친다, D19) 끝난 세션의 보고가 730 px에서 시작해 첫 화면에 보고의 말이 없다. 상태 줄의 "보고 턴 n"이 보고가 있다고만 말한다. 띠를 접으면 518 px에서 시작해 온전히 보인다(D72) | 측정([C](#c)) |
| 마크다운으로 그리는 보고에서 홀로 선 CR은 줄 끝으로 읽혀, 덱에는 그 표시가 없다. 랙의 스트립은 표시한다(`r10-ui` B2) | 테스트 |
| 1024px 영어의 덱 3과 5에서 덱 머리의 셸 메뉴는 측정 컨테이너의 글꼴로 104.7 px까지 줄어, 항목의 짧은 이름 가운데 `PS 7`, `PS 5.1`, `cmd.exe`는 다 보이고 `bash · zsh · Git Bash`는 앞부분만 보인다. 온전한 이름은 메뉴와 항목의 title에 있다. `layout.test.js`가 1024의 모든 데모 덱에서 네 셸을 골라 보고, 셸을 가르는 부분(bash, 7, 5.1, cmd)까지가 메뉴에 드는지 견준다. 고치기 전에는 "Windows PowerShell 5.1"이 185 px라 상한 180 px의 메뉴에서 어느 폭에서도 5.1이 잘렸다. 머리의 단추는 제목을 덮지 않는다: 메뉴가 먼저 6em까지 줄고, 단추와 가장 좁은 메뉴가 칸에 들지 않을 때만 두 줄이 된다. 글꼴이 더 넓은 기계에서는 두 줄일 수 있다(CI 러너의 글꼴로는 영어 단추가 두 줄이 됐다고 fc24460에 적혀 있다, [CI가 잡은 결함](#ci가-잡은-결함)). 펼친 목록에서 항목의 title이 툴팁으로 보이는지는 확인하지 않았다 | 테스트(`layout.test.js`가 줄 수 대신 그 규칙을 반올림 없이 보고, 1024에서 메뉴가 6em까지 줄어 드는지 못 박는다), 스크린샷 |
| 경보의 글자(빨간 표식, 빨간 지금 줄의 꼬리표, 폼의 오류, 거부 단추)는 `--alarm-ink`이고 깃발의 테두리만 `--alarm`이다(D98, `css-vars` 단위 테스트가 지킨다). 그 글자가 종이 · 보드 · 안쪽 · 경보 바탕 위에서 4.5:1, 테두리가 종이 위에서 3:1을 넘는지는 관제탑의 원래 팔레트와 dj 테마의 밝음 · 어둠마다 토큰으로 계산한다. dj 테마의 강조색이 상태 신호 넷(`--hold` · `--air` · `--land` · `--alarm`)과 CIE76 ΔE(D65) 10 이상 떨어지는지도 두 모드에서 토큰으로 계산한다(가장 가까운 쌍은 어둠의 강조 `#5db3a0`와 `--land` `#45be9b`, 13.1). ΔE는 보통의 색각에서의 거리다. 어둠의 강조는 `--land` · `--air`와 휘도비 1.08로 밝기가 거의 같다. Machado(2009)의 심한 색각 이상 모의(선형 RGB, [0,1]로 자름)로 다시 재면 어둠의 강조와 `--land`는 제1색각 8.1, 제2색각 5.8, 제3색각 7.3, `--air`와는 제3색각 9.5로 10 아래다(밝음에서 가장 가까운 쌍은 제2색각의 `--land`, 14.87. 2026-12-14에 토큰으로 한 번 계산했고 저장소의 시험이 아니다). 그런 눈에 강조를 상태와 가르는 것은 색이 아니라 그리는 자리다([D98](DECISIONS.md#d98-강조색은-초점-링링크-밑줄고른-것의-외곽선에만-쓰고-경보의-글자는---alarm-ink로-칠한다)의 자리). 고른 흐름 행의 왼쪽 가장자리는 읽지 않은 행의 오른쪽 가장자리(`--land`)와 굵기가 같아, 둘은 자리와 고른 행의 바탕으로 갈린다. 실제 화면의 색으로는 재지 않았다. E2E `view`는 페이지의 강조색이 테마가 정한 값인지만 본다 | 계산(`l7-contrast`의 토큰, D98. 색각 모의는 토큰으로 한 번 한 계산), 테스트(`view` e2e) |
| 어두운 판에서 경보 표시(`--alarm` `#ee6a58`)와 기다림 표시(`--hold` `#f2b233`)의 밝기 대비는 1.64:1이다. 관제탑의 원래 팔레트와 dj 모시(v0.7.1)가 같은 값이다. 스트립과 머리에서는 글리프와 자리도 가르지만, 연료 막대의 경고·위험 채움과 대기열의 띠는 빛깔과 이 대비로만 갈린다. `l7-contrast`가 dj 테마의 두 모드에서 1.5:1 이상을 지킨다(밝은 모시는 2.08:1) | 계산(`l7-contrast`의 토큰) |
| 강제 색은 Chromium의 `forcedColors: 'active'` 흉내로만 봤다(`forced-colors` e2e, 밝음·어둠). 실제 Windows 고대비 테마와 타임라인 화면의 강제 색은 보지 않았다. 강제 색에서 레인 막대는 상태 색을 잃고, 연료 막대의 80%와 92%는 같은 강조색이다 | 테스트(흉내) |
| 981–1199px의 스트립은 두 줄이라 53–54px이다. 이름이 두 줄인 스트립은 한 줄만큼 더 높다(`m` 73–74px, `l` 92–93px). 데모의 이름은 모든 폭에서 한 줄이다. 981–1599px의 컨텍스트 막대는 스트립 아래 가장자리의 눈금 없는 선이다. 981px부터 지금 줄은 같은 줄 끝의 나이와 그 앞 8px만큼 짧아, 데모의 보드와 덱에서 지금 줄이 말줄임표로 끝나는 스트립이 981–1199px에서 84개 가운데 72개, 1200–1599px에서 48개다. 나이 꼬리표의 폭이 바뀌면 그 말줄임 자리가 움직인다 | 측정([랙의 폭](#랙의-폭-d79)), 테스트(`layout.test.js`) |
| 40자 이름은 981–1199px에서 잰 다섯 나이(4분, 25분, 3시간, 10시간, 2일. 영어도) 모두에서 두 줄 뒤에 잘린다(40자 가운데 37자가 보인다). 1200–1920px에서는 다섯 나이 모두에서 온전하다(1200 · 1366 · 1599px에서는 레일을 붙여도). 끝 글자만 다른 두 이름(`feat/refund-api-a`·`-b`)은 잰 모든 폭과 나이에서 온전하다. 981–1199px에서는 표식을 단 `-a`가 두 줄이다 | 측정([랙의 폭](#랙의-폭-d79)), 테스트(`layout.test.js`, 1366 × ko/en × 다섯 나이) |
| 나이의 꼬리표는 스트립의 높이와 이름의 자리를 바꾸지 않는다: 모든 스트립의 꼬리표를 "방금"부터 "30일"까지("now"부터 "30d"까지) 바꿔도 그대로이고, 지금 줄의 줄은 이름 · 제목 · 표식 · 연료 선과 겹치지 않는다(지금 줄이 빈 일하는 세션과 덱을 연 보드에서도). 981px부터 꼬리표의 폭이 바뀌면 지금 줄이 말줄임표로 끝나는 자리만 움직인다. 세 자리 날짜("100일", "100d")는 재지 않았다 | 테스트(`layout.test.js`, 1920 · 1366 · 1024 · 720 · 390 × ko/en, 981px부터는 덱을 연 채로도) |
| 981–1599px에서 머리의 구역별 수는 기호와 수만 보인다. 구역의 이름은 그 수의 `title`과 화면 낭독기에 있다. 980px 이하의 머리에는 구역별 수가 없다 | 테스트(`layout.test.js`), 측정([랙의 폭](#랙의-폭-d79), 390 · 720px) |
| 머리의 계정 띠는 자리가 모자라면 뒤의 묶음부터 통째로 덜어 내고, 첫 묶음도 들지 않으면 그리지 않는다. 데모의 띠(묶음 하나)는 1024 · 1200px 영어(띠의 자리 43 · 118px)와 981px 한국어에서 보이지 않는다. 한도가 알려진 두 묶음의 띠(5시간, 7일)는 1280 · 1366px 영어와 1200 · 1280px 한국어에서 첫 묶음만 보이고, 1024 · 1200px 영어와 1024px 한국어에서는 보이지 않는다. 전부는 띠의 title에 있다 | 측정([랙의 폭](#랙의-폭-d79)), 테스트(`l7-page.test.js`, 1024 · 1200 · 1280 · 1366 × ko/en) |
| 지시 칸의 사슬 말(`chainNote`)은 항목의 `claimedAt`(관제탑의 시계)을 트랜스크립트의 `lastPromptTs`와 견준다. 데스크는 마지막 프롬프트를 처음 본 때부터 센다(`turnFacts`). 사람의 프롬프트 바로 앞뒤에 나간 턴 끝 항목 하나를 두 곳이 다르게 셀 수 있다 | 코드 |
| 브리핑의 "알림이 꺼져 있습니다"는 이 브라우저의 설정과 권한을 브리핑을 그릴 때 읽는다. 연결 창에서 알림을 켜면 그 줄은 다음 그리기(15초 박자나 새 소식)에 사라진다. 브리핑의 단추로 켜서 브라우저가 허용하거나 막으면, 또는 그 줄을 닫으면 곧바로 사라진다. 브라우저의 권한 창을 답 없이 닫으면 권한이 `default`로 남아 그 줄도 남는다(코드로 읽음). 실제 브라우저의 권한 흐름(권한 창, 창을 닫았을 때 `default`로 남는지)은 대역(`Notification`을 바꿔 넣은 것)으로만 봤다 | 코드, e2e(대역) |
| 브리핑의 since 줄이 묶음을 덜어 내는 것은 CSS(넘친 묶음이 보이지 않는 둘째 줄로 간다)이고 Chromium에서만 봤다. 데모 같은 함대(묶음 여섯)에서 한국어는 640–1920px에서 여섯을 다 보이고, 영어는 981px에서 다섯, 640px에서 넷을 보인다(오른쪽 묶음부터 빠진다) | 측정([사람의 순간](#사람의-순간-d80), 640–980px은 확인 검토가 86c96d5에서 같은 스크립트로) |
| 클라우드 세션의 지시 칸 문구("이 세션을 연 Claude 앱에서")는 픽스처의 `entrypoint: remote`로만 봤다. 실제 클라우드 세션이 나를 기다릴 때 그렇게 보이는지는 재지 않았다 | 테스트(픽스처) |
| 승인 카드의 북극성은 남은 자리만 쓰므로 좁으면 글이 먼저 잘린다. 한 줄 승인 행은 1280px부터다(1200–1279px에서는 카드라서 북극성 37자가 온전하다). 그 문턱을 고르려고 데모의 요청(37자 북극성)으로 잰 한 줄 행의 글자는 영어 0 · 1 · 5 · 8 · 12 · 13 · 15 · 21 · 29자, 한국어 2 · 6 · 8 · 12 · 14 · 15 · 18 · 23 · 32자다(1200 · 1220 · 1240 · 1260 · 1280 · 1300 · 1320 · 1360 · 1440px). 높이 800px에서 카드 띠는 264px, 한 줄 행은 60px이다. 어느 폭에서나 북극성 줄 어디에 마우스를 올려도 title(표지, 온전한 출처, 머리)이 보인다. 북극성은 띠와 카드에 높이를 더하지 않는다. 명령을 이름하는 말이 줄 끝에 닿는 좁은 폭(470–520px, 20줄 명령)에서 북극성의 자리가 16px보다 좁으면 아무것도 보이지 않는다 | 측정(K12, 측정 컨테이너의 Linux Chromium) · 테스트(`band.test.js`가 실행마다 그 수를 진단 줄로 찍는다) |
| 탭 아이콘의 배지는 `link[rel="icon"]`의 href로만 확인했다(`tab` e2e). 실제 브라우저의 탭 줄, 고정한 탭과 16px에서 그려진 모습은 헤드리스 Chromium이 16·32·64px로 그린 그림으로만 봤다. 16px에서 깃발은 몇 픽셀이라 원판이 먼저 보인다 | 테스트 · 그림 |
| 세션 얼굴(D95)은 1200px부터 스트립의 탭 칸(26px, 당긴 것 32px) 왼쪽 아래에 28px 원판으로 서고, 이름 · 프로젝트 · 지금 줄 · 의도는 얼굴이 없을 때와 같은 32px에서 시작한다. 그래서 얼굴이 자르는 이름이 없다: 1280×601 · 1366×633 · 1536×737 × ko · en에서 데모 일곱 스트립에 이름 열 개씩, 70쌍 가운데 얼굴이 없을 때와 있을 때 같은 2쌍이 잘리고, 420쌍 가운데 얼굴 없이 온전한 408쌍 가운데 얼굴이 자르는 것은 0이다. 대가는 기다림 신호인 탭의 색 면적이다: 데모의 보드에서 얼굴이 없을 때의 81%(9,472 대 11,703 px²), 덱을 연 보드에서 68%(5,862 대 8,632 px²). 981–1199px의 스트립에는 얼굴이 없다. 덱 머리에서는 981px부터 사실 줄의 이름 앞에 서고, 그 줄은 끝에서 물러나며 머리의 높이는 같다. 조건과 앞선 자리의 수는 [세션 얼굴의 원판](#세션-얼굴의-원판-d95) | 측정 · 테스트(`faces.test.js`가 실행마다 그 수를 찍고 같은 쌍인지 본다) |
| 게이트의 기다림이 끝나 닫힌 채 남는 카드는 페이지의 기억에만 있어, 다시 연 페이지에는 없다. 관제 터미널과 `watch`의 승인 창은 그 요청을 닫힌 카드로 남기지 않고 그냥 내린다. 닫힌 카드가 10분 뒤에 빠지는 것은 단위 테스트(`waitedStays`)로만 봤다. 훅이 관제탑을 건너뛰는 동안의 배너는 e2e(`gate-wait.test.js`)가 페이지의 건강 응답을 고쳐 넣어 보고, 관제탑이 그 필드를 내는 것은 단위 테스트(`tower-unanswered.test.js`)가 따로 본다. 둘이 함께 돈 적은 없다 | 테스트, 보고 |
| 세션 얼굴이 알아보기를 빠르게 하는지, 키트의 갈래가 실제 세션의 제목과 브랜치에서 얼마나 맞는지는 재지 않았다. 데모 함대 열 세션 가운데 쉬는 중이 아닌 일곱은 갈래 넷(대규모 개발 3, 환경개선 2, 비서 · 마무리 1, 기타 1)이라 같은 얼굴이 겹친다. 쉬는 중 셋을 열면 대규모 개발 · 기타가 하나씩, 가벼운 시도가 하나 더해진다 | 측정 안 함 |

### 정제된 터미널

| 한계 | 확인 |
|---|---|
| 새로 시작한 세션은 디렉터리 전체를 읽는 열 번째 회차에, 그러니까 10초쯤 안에 붙는다 | 보고(1차 문서 검토) |
| `--once` 없이 `watch \| head`처럼 읽는 쪽이 먼저 끝나면, 다음에 쓸 것이 생길 때에야 끝난다 | 보고(1차 문서 검토) |
| 처음 볼 때 말하기 시작하는 그 턴 안에서 서브에이전트가 한 변경은 증거의 변화로 보이지 않는다 | 보고 |
| 압축 전 토큰 수는 로캘을 주지 않은 `toLocaleString()`으로 찍어(`src/cli/lines.js`), 숫자의 꼴이 실행 환경의 로캘을 따른다. `centaur brief`와 관제 터미널의 승인 창(`src/cli/tty/approve.js`)은 `en-US`를 준다 | 코드 |
| 터미널의 굵게(주의 1단계, 꼬리표의 하나)는 기본 글자색이다. Windows Terminal이 굵게를 굵은 글꼴이 아니라 밝은 색으로만 그리는 설정이면 보통 글자와 같아 보일 수 있다. 상태 색의 대비(D78의 Campbell 값)는 기억한 팔레트 값으로 계산했고 이 환경의 파일로 확인하지 않았다 | 재지 못함 |

관제탑 메모리에만 있는 기다리는 승인 요청을 `watch`가 어디까지 보이는지는 ARCHITECTURE의 정제된 터미널 절에 있다(D44).

### 관제 터미널

| 한계 | 확인 |
|---|---|
| 흐름 줄의 `cells()`는 VS Code의 Unicode 11 표보다 새로운 결합 문자(U+0897–089F 등)와 홀로 선 U+302A–302D·U+3099–309A를 한 터미널이 그리는 것보다 좁게 센다. 그런 글자가 행 끝에 오면 흐름 줄이 한 행 접힐 수 있다. 꼬리말과 편집기의 행은 고른 글자로 그려 해당하지 않는다 | 보고 |
| 창을 아주 작게 줄여 다시 접힌 꼬리말이 창보다 높아지면, 그 윗부분은 터미널의 기록으로 넘어가 어느 프로그램도 지우지 못한다. 120×30에서 25×8로 줄이면 119칸 행 셋이 8행 창에서 15행이 된다 | 테스트(todo) |
| tty가 없는 프로세스가 다른 길로 관제 터미널의 pty에 쓴 것은 다시 그리기가 막지 못한다 | 보고 |
| `gate.approveGrants`가 바뀔 때 이미 보내던 결정은 다시 지은 승인 창으로 넘어가지 않는다 | 보고 |
| 같은 pid와 포트로 다시 뜬 관제탑은 401을 받을 때까지 닿지 않음으로, 그 뒤 취소됨으로 읽힌다 | 보고 |
| 알림 줄은 맞추지 않고 자른다. 좁은 창(한국어 약 53칸, 영어 약 65칸 아래)에서는 `y l`의 "더 긴 마지막 보고의 앞부분"처럼 뒤에 오는 낱말이 잘려, 무엇을 복사했는지 다 말하지 못한다. 다른 긴 알림도 같다 | 보고 |
| 이야기가 응답을 4,000자로 자를 때 서로게이트 쌍의 가운데를 자르면(`text.js`의 `clip()`), 끝의 `…` 앞에 짝 없는 반쪽이 남는다. `y l`이 그 글을 복사하면 그 자리는 U+FFFD가 된다 | 보고 |
| 같은 자르기가 CRLF의 CR과 LF 사이에 떨어지면 남은 글이 홀로 선 CR로 끝나, `y l`이 붙여 넣으면 제어 문자가 키로 읽힌다며 그 보고를 복사하지 않는다. 보고가 CRLF 줄 끝을 쓰고 4,000자를 넘을 때만이고, 복사하지 않는 쪽으로 틀린다. 턴 도중에 적힌 보고는 93441b8에서 그 CR까지 그대로 복사됐다 | 보고 |
| 턴을 닫는 메시지에 글 블록이 둘 이상이면 이야기는 마지막 블록만 그 턴의 보고로 지니고 앞 블록은 어디에도 싣지 않는다(`src/core/story.js`에서 같은 메시지의 다음 블록이 앞 블록을 덮는다). 그래서 `y l`도 마지막 블록만 복사한다. 실제 Claude Code가 그런 메시지를 쓰는지는 재지 않았다 | 코드(c887cee) |
| 줄 B의 세션 이름이 워크트리를 말하면(`⑂ledger`), 같은 화면의 사실 줄과 함께 워크트리를 두 번 말한다 | 보고(정합성 하네스의 수정, c3784cb) |
| 줄 B의 함대 배치(`web/js/words.js`의 `fleetPlan`)는 활동 중인 세션 수의 제곱에 가깝게 는다: 시도마다 활동 중인 배지의 폭을 모두 더한다. 기억이 답하지 않는 한 번에, 모두 활동 중인 세션 2,000개가 약 650 ms(500개 58 ms, 1,000개 173 ms, 4,000개 약 2.4초), 활동 중인 것이 20개인 1,000개가 약 13–21 ms, 30개인 3,000개가 약 38–43 ms였다. 상태 줄의 함대는 한눈 파일이 싣는 세션 200개(`MAX_SESSIONS`)로 묶인다. 0.5.2(f1a330a)는 1,000개에 약 15.8초였다. 이 수는 위의 함대가 아니라 다른 검증자의 증가율 스크립트의 함대, 여섯 개에 하나가 쉬고 이름이 더 긴(`service-<n>-api-gateway-레거시`) 1,000개의 것이고, 같은 함대에서 이 판은 약 101 ms였다 | 보고(D11 검증자와 그 반박 검증자, ea810e6, 측정 컨테이너) |

링 버퍼에서 다시 그릴 때 그 전부터 창에 보이던 셸 출력이 지워지는 것, Node 22.17 이전(libuv RAW)의 Windows 콘솔에서 Shift+F1·F2가 F11·F12로 읽히는 것, 창 크기가 바뀐 직후에 끝내면 꼬리말 몇 행이 기록에 남는 것은 [ARCHITECTURE의 정제된 터미널 절](ARCHITECTURE.md#정제된-터미널)(화면과 키)에 있다.

### 한눈과 상태 줄

| 한계 | 확인 |
|---|---|
| 상태 줄 한 번의 시작은 느린 기계에서 100 ms를 넘을 수 있다([규모와 시간](#규모와-시간)) | 보고 |
| Windows Terminal 탭의 진행 표시는 권한 프롬프트에 답한 뒤에도, `PreToolUse` 매처에 맞는 다음 호출이 통과하거나 턴이 끝날 때까지 노란색이다. 그 사이의 `Read`·`Edit` 같은 호출로는 바뀌지 않는다. Esc로 끊은 턴은 `Stop`이 없어 약 60초 뒤 `idle_prompt`까지 작업 중으로 돈다. 턴 도중에 세션이 끝나면 `SessionEnd`의 지우기가 쓰이지 않아 탭이 계속 돌 수 있다(이것은 재지 못했다). `/clear`와 `/resume`으로 끝나는 `SessionEnd`는 백그라운드에서 돌아 지우기를 쓰지 못한다 | 코드(`src/hooks/signals.js`), 보고 |
| 상태 줄이 30초 넘게 조용하면 관제탑은 트랜스크립트의 추정으로 돌아가, 상태 줄이 다시 돌 때까지 거짓 `context_high`를 보일 수 있다 | 보고 |
| 페이지의 컨텍스트 막대(`web/js/rack.js`)는 `contextLevel`과 따로 자기 80%·92% 문턱을 쓴다 | 보고 |
| 문에서 결정한 뒤 한눈은 최대 `GLANCE_REMAKE_MS`만큼 늦게 바뀐다 | 보고 |
| 사용 한도 멈춤이 있으면 상태 줄 둘째 줄에서 계정 띠의 첫 묶음 뒤 묶음이 남아 일하는 세션의 이름을 줄이는 경우가 있다. 첫 묶음만 남는 자리에서 함대 자신의 규칙이 일하는 세션을 "외 n"으로 빼면 묶음을 남기기 때문이다(D64의 보충). 셋째 바퀴 확인 검증자의 격자에서 센 수는 [B에서 잰 것](#b)에 있다 | 보고(셋째 바퀴의 확인 검증자) |
| `refreshInterval` 10이 쉬는 세션과 훅이 턴을 잡고 있는 세션에서도 관제탑의 승인을 10초 안에 상태 줄에 보인다는 것은 Claude Code의 문서로만 안다(GROUND-TRUTH §5). 살아 있는 CLI에서 재지 않았다 | 문서 |
| doctor의 Status line version 점검은 명령에 `centaur.js`의 경로를 적은 항목만 본다. PATH의 `centaur`(npm의 링크, Windows의 `centaur.cmd`)는 따라가지 않는다 | 코드(`src/cli/doctor.js`의 `statusLineVersion`) |
| 같은 밀리초에 쓰인 두 상태 줄 보고 가운데 어느 것을 읽는지는 정하지 않았다. 82db4f6에서 그 고르기가 바뀌었다(무작위 함대 600개 가운데 42개, 모두 그 경우). 드문 경우라고 보았고 얼마나 드문지는 재지 않았다 | 보고(A2 리드 수정의 검증자) |

어느 관리 설정 파일이 이기는지는 가정이고, 서버가 관리하는 설정·MDM·`--settings`는 `centaur doctor`가 보지 못한다(GROUND-TRUTH §5).

### 작업과 작업 공간

| 한계 | 확인 |
|---|---|
| 데모는 중단된 실행이 닫히는 것을 보여 주지 못한다. 데모의 열 번째 세션은 쉬는 세션이고 그 실행은 TaskStop으로도 닫힌다. 실행 기록 하나가 세션을 "작업 중 · 백그라운드"에서 빼는 것은 `test/unit/jobs.test.js`의 픽스처와 이 저장소 세션의 사본으로만 확인했다 | 보고 |
| 작업 공간 파일 하나를 읽는 동안 관제탑의 이벤트 루프가 막힌다([규모와 시간](#규모와-시간)) | 보고 |
| 편집 패널은 형식 문자(Cf)를 모두 보이지 않는 것으로 읽는다. U+0600–0605나 U+06DD처럼 글리프로 그려지는 형식 문자만 넣은 줄에도 보이지 않는 문자만 다르다는 말이 붙는다 | 보고 |
| 빈칸으로 그려지지만 공백 구분자도 형식 문자도 아닌 글자(U+3164 한글 채움 문자, U+115F, U+1160, U+FFA0, U+2800)만 바뀐 줄은 표시도 말도 없이 똑같아 보이는 두 줄로 나온다 | 보고 |
| 모름으로 끝을 말한 실행을 뒤에 온 재시작 알림이 이름 지으면 잃음으로 끝을 한 번 더 말한다 | 통합 검증자의 피드 탐침(cdcd322) |
| 잃은 백그라운드 명령과 모니터는 돌아왔을 때의 수(`runsEnded.lost`)에 들지 않는다. 그 수는 워크플로 실행만 센다 | 문서 검증자의 탐침(7195c75) |
| 파일 ID가 0이거나 모든 비트가 1인 파일에서는 작업 공간 보기의 "확인한 그것인지"가 아무것도 가리지 않고([ARCHITECTURE의 경로를 받는 법](ARCHITECTURE.md#경로를-받는-법)), Windows에는 `/proc`도 없어 그때 남는 확인은 실제 경로뿐이다 | 사양(MS-FSCC 2.1.9, MS-FSA 각주 49)과 코드를 읽어서. ReFS에서는 돌리지 않았다 |

이어 띄운 실행, 256개를 넘는 모니터 글, `(task <id>)`를 말하지 않는 재시작, 목록에 상한이 없는 것은 [ARCHITECTURE의 작업 절](ARCHITECTURE.md#작업)에 있다.

### 밖으로 나간 것

본 푸시이지 모든 푸시가 아닌 것(별칭, 스크립트 파일, `ssh`·`docker` 너머)과 장부가 `--auto`를 가르지 않는 것은 [ARCHITECTURE](ARCHITECTURE.md#밖으로-나간-것)와 D67의 대가에 있다.

| 한계 | 확인 |
|---|---|
| 따옴표 없는 히어독을 파이프로 셸에 넘긴 줄에서 본문의 `$(git push …)`는 두 번 센다. 확장할 때 한 번, 셸의 스크립트로 한 번 읽기 때문이다 | 보고 |
| git이 거절하는 꼴(값 없는 `-o`, 둘 이상에 맞는 긴 옵션 접두어 `--forc`)도 푸시로 읽는다. 그 명령은 실패하므로 장부와 수에는 들지 않는다 | 보고 |
| 마지막으로 본 뒤의 수는 기록을 거꾸로 읽다 기준 이전의 시각을 만나면 멈춘다. 시각이 뒤로 간 레코드가 있으면 덜 센다. 실제 트랜스크립트에서 그런 경우를 찾아보지 않았다 | 코드 |
| 분석 한도(`ANALYZE_MAX`)를 넘거나 읽다 오류가 난 명령은 아무것도 보내지 않은 것으로 싣는다. 그 앞부분의 푸시도 장부와 수에 들지 않는다 | 통합 검증자의 탐침(c83e6b8 대 cdcd322). 기준은 잘린 앞 600자를 다시 읽어 앞부분의 푸시만 우연히 잡았다 |
| 파이프가 실패를 가린 푸시(`git push … \| tail`)는 보낸 것으로 센다. 명령의 종료 코드가 파이프 끝의 것이기 때문이다 | 추론(문서 검증자) |
| `/autocompact`가 인자를 읽지 못했다고 답해도 그 시각이 압축 거리의 기준(`autocompactAt`)을 옮긴다. 로컬 명령의 출력은 싣지 않으므로 성공을 가르지 못한다 | 문서 검증자가 이 세션의 레코드로 확인했다고 적었다 |

### 보좌 세션

| 한계 | 확인 |
|---|---|
| pty를 여는 같은 사용자의 프로세스는 `centaur brief`의 터미널 검사를 통과하고 세 자리 확인 숫자를 칠 수 있다. 확인 숫자는 그런 프로세스를 막지 못한다 | 보고 |
| 관제탑의 보좌 경로는 2,000자(`ASK_MAX`)를 넘는 질문을 400 `too_long`으로 거절하지만, `centaur brief --ask`는 그런 질문을 말없이 2,000자로 잘라 보낸다(가린 뒤에 자른다) | 코드(`src/server/routes/assist.js`, `src/core/digest.js`의 `digestOf`) |
| 관제탑이 SIGKILL로 끝나면 돌던 보좌 실행은 `--max-budget-usd`와 `--max-turns 1` 안에서만 끝난다. 그 실행 디렉터리는 다음 실행이 지운다 | 보고 |
| Centaur 자신의 것을 포함해 사용자 수준의 훅과 플러그인이 보좌 실행 안에서도 돌아 다이제스트를 본다 | 보고 |
| 미리보기가 낡았는지 보는 `configStamp`는 권한만 바뀐 것도 바뀐 것으로 본다. 시각이 거친 파일 시스템에서는 한 눈금 안의 두 쓰기를 놓칠 수 있다 | 보고 |

잠금과 pid 네임스페이스, 경로 위의 실제 디렉터리를 바꿨다 되돌린 경우는 [ARCHITECTURE의 보좌 세션 절](ARCHITECTURE.md#보좌-세션)에 있다.


### 멈춤과 관측

멈춤의 결과를 어떻게 판정하는지와 그 동작으로 받아들인 한계는 [ARCHITECTURE의 멈춤](ARCHITECTURE.md#멈춤)에 있다. 아래는 그 밖에 확인하며 받아들인 것이다.

| 한계 | 확인 |
|---|---|
| 멈춤이 걸려 있거나 기다리는 동안 인덱스는 스캔마다 그 세션의 서브에이전트 행과 상태를 다시 읽는다. 서브에이전트 400개에서 스캔 한 번에 약 2.4 ms다. 고치지 않았다 | 보고(W2 통합 검증자의 측정) |
| 인덱스 스캔의 비용은 시험이 시간으로 재지 않고 stat 수로 센다: 식은 세션 n개를 한 번 다 읽을 때 트랜스크립트마다 하나, `hook-errors.log` 하나, 훅 보고가 바꿀 수 있는 세션마다 사건 파일 하나(n = 40, 160). 시간은 확인 검증자가 fc9ca5f에서 쟀다: 식은 세션 400개에 약 2.3 ms, 1,600개에 약 11.5 ms로 선형이었다(Linux tmpfs). 증가율(`growth`)로는 재지 않는다: 그 크기에서는 잡음 바닥 아래라 제곱의 변이도 통과한다 | 테스트(`index-fresh.test.js`), 보고 |
| `watch`가 관제탑의 한눈(`glance.json`)을 거쳐 멈춤을 말하는 것은 한 테스트 프로세스 안에서만 봤다(한눈 파일을 짓는 함수, 멈춤을 쓰는 데모 관제탑, 그 파일을 읽는 `watch`). OS 프로세스 둘로, 실제 Claude Code와 함께 돌린 적은 없다 | 테스트 |
| 보고(`Interrupt`)만 말하는 끊김의 세션을 열면 본 표시는 끊김의 시각까지를 적는다. 끊김과 마지막 기록 사이에 나중에 쓰인 기록도 본 것으로 센다. 실제로는 끊길 때 쓰이는 기록뿐이라 받아들였다 | 보고(리드 고침의 확인 검증) |

### 답하기

관제탑이 답 요청을 받고 훅이 답의 모양을 짓는 동작은 [ARCHITECTURE의 답하기](ARCHITECTURE.md#답하기)에 있다.

| 한계 | 확인 |
|---|---|
| 권한 확인 카드에 오르는 지우기 판정(D91)은 문서의 중요 경로 목록(permission-modes.md)을 읽은 것이고 증명이 아니다. 평범한 꼴의 지우기만 카드에 오르고 나머지 지우기는 모두 터미널에 남는다. 이 읽기가 보지 못하는 것: 이 읽기가 열지 않는 프로그램이 돌리는 지우개(`ssh`, `su -c`, `chroot`, `wsl`, `toybox`, `Start-Process`, `[scriptblock]::Create` 같은 .NET 호출, fish, 인터프리터), 환경이 이름 대는 시작 파일(`BASH_ENV`, `ENV`)이나 사용자의 것(`-i`의 `~/.bashrc`), `-x`의 `PS4`, `enable -f`, 심볼릭 링크인 대상, 지우개나 무해한 명령의 이름을 가진 사용자의 별칭과 함수, Claude Code 자신의 "Dangerous rm operation not ruled out" 파싱(다시 만들 수 없다) | 실행(bash 5.2.21), 추론(PowerShell과 cmd는 측정 컨테이너에 없다) |
| 두 바퀴의 확인 검증이 숨은 지우기의 새 갈래를 더 냈다: 표준 입력을 읽는 히어독 스크립트, PowerShell의 `@"…$( )…"@`와 해시테이블 값, `& (gcm ri)`, cmd 문법, 산술 평가, 이름 바꿔치기. 쫓기를 멈췄다. 판정은 Claude Code가 사람에게 남기는 위험 경로 지우기를 카드에 올리지 않으려는 조심스러운 예측이지 샌드박스가 아니고, 숨긴 지우기는 Claude Code의 인식기도 정적으로는 못 본다. 카드는 명령 전체를 보이므로 카드에서 승인하는 것은 터미널에서 승인하는 것과 같다. cmd의 스크립트는 읽지 않고 늘 터미널에 둔다(1a0aa60). 판정 몇 개를 되돌려도 시험이 통과한다는 것을 확인 검증이 보였다 | 보고(확인 검증), D91 |
| 보내는 중에 카드가 빠지면(POST가 나가 있는 동안) 그 카드는 제자리에 남지만 띠 머리의 수에는 들지 않는다 | 보고(리드 고침의 확인 검증) |
| 포커스가 읽기 상자나 띠의 단추에 있으면 `j`·`t` 같은 페이지의 한 글자 키가 그대로 듣는다(`main.js`의 `keysAreTaken`은 글 칸만 막는다). 0.4.0과 같다 | 코드 |
| 409 `expired`를 받은 관제 터미널은 여전히 "이미 다른 곳에서 정해짐 · 정해짐"이라고 한다 | 보고 |
| doctor의 `Answers` 점검은 최근 텔레메트리 파일 20개의 마지막 1 MiB를 읽고 승인 저널과 견준다. 저널은 4 MB를 넘으면 새 절반만 남기므로, 저널이 아직 가진 가장 오래된 결정보다 오래된 `Answered` 줄은 위조라 하지 않고 확인할 수 없는 것으로 센다 | 코드 |
| 하트비트의 `tower_file` 경보는 문의 `raise()`를 대신하는 단위 테스트로만 봤다. 실제 가짜 관제탑에 대어 보는 실측 단계(`answer-forged`)는 돌리지 않았다 | 테스트 |

### 깨우기와 터미널 열기

대기자, 깨운 턴의 확인, 받아들인 못 깨우는 경우는 [ARCHITECTURE의 깨우기](ARCHITECTURE.md#깨우기)에, 링크가 서는 조건은 [ARCHITECTURE의 터미널 열기](ARCHITECTURE.md#터미널-열기)에 있다.

| 한계 | 확인 |
|---|---|
| 관제탑이 뜬 뒤 인덱스의 첫 틱(1초 안) 전에 바뀐 깨우기 정책은 행의 변화로 알리지 않는다. 그 뒤의 변화는 다음 틱에 알린다 | 보고(W4 A의 확인 검증) |
| `watch`와 관제 터미널의 깨움 줄이 찍는 시각은 깨운 때(`claimedAt`)이고, 깨움이 확인되거나 확인되지 않은 것으로 바뀐 때가 아니다. 데스크가 그 시각을 적지 않는다. 자리 비움 요약은 관제 터미널이 받은 때로 세므로 빠지지 않는다 | 보고(W4 A의 확인 검증) |
| 사람이 바로 그 열린 항목의 깨운 글을 프롬프트로 붙여 넣으면 그 항목은 깨운 턴이 연 것으로 읽힌다. 그 글은 어차피 모델 앞에 놓이고, 다시 보낸 항목은 새 `claimedAt`을 받는다 | 보고(ad5d764의 검증), 코드(`src/store/desk.js`의 `confirmWake`: 프롬프트는 제 깨운 글이 이름 댄 항목에만 깨운 턴의 증거다) |
| 데모의 깨운 턴은 normalize가 읽는 모양(깨운 글을 그 턴의 첫 일반 레코드로)으로 지어 쓴다. Claude Code가 실제로 그 모양으로 쓰는지는 모른다(위의 [실제 Claude Code](#실제-claude-code)) | 코드 |
| 딥 링크는 E2E에서 속성(주소와 표시 조건)으로만 봤고 연 적이 없다. 폰 폭에서 재개 상자 안의 링크 줄이 어떻게 접히는지는 보지 않았다 | 테스트 |

### 오토파일럿

칸, 칸 데스크, 결정 일지, 그 경로와 페이지가 어떻게 동작하는지는 [ARCHITECTURE의 오토파일럿](ARCHITECTURE.md#오토파일럿)에 있다. 아래는 그 동작으로 받아들인 한계와 확인의 범위다.

| 한계 | 확인 |
|---|---|
| 사슬과 바깥 바뀜의 견줌이 드러내지 못하는 것이 있다([ARCHITECTURE의 결정 일지](ARCHITECTURE.md#결정-일지)): 관제탑이 꺼진 동안 끝의 줄을 몇 개든 지운 것, 꺼진 동안 파일을 통째로 다시 쓰고 사슬을 새로 셈한 것. 도는 동안 바깥에서 사슬을 바르게 이어 덧붙인 줄은 그 실행에서만 끊김이 된다: 관제탑이 그 뒤에 줄을 쓰지 않아 다음 시작은 성한 줄로 읽고, 견줌이 닿기 전에 관제탑이 꺼지면 어디서도 드러나지 않는다. Windows에서는 파일에 쓸 수 있는 프로세스가 ctime(NTFS의 ChangeTime)을 되돌릴 수 있어, 크기와 inode를 그대로 두고 두 시각을 되돌린 바뀜은 도는 동안 보지 못한다. 이것은 Windows에서 재지 않았다. 사슬에 열쇠가 없어, 꺼진 동안 앞 줄을 바르게 잇게 끼워 넣은 줄은 보증되고 그 줄에 밀려난 정직한 줄부터 표시된다. 끝에 바르게 이어 덧붙인 줄도 보증된다. 줄의 행위자도 적힌 그대로 읽으므로, 그런 줄이 행위자를 사람으로 적었으면 재시작 배너와 칸 선언 시트는 그 줄을 사람의 기록으로 견준다: 디스크의 방향과 같은 글을 적어 두면 배너가 "마지막 확인 기록과 맞음"이라 말한다. 그래도 그 방향은 사람이 글 전체를 본 확인 없이는 이끌지 않는다. 꺼진 동안 사슬을 다시 셈하지 않고 고치거나 지운 가운데 줄, 그 뒤의 파일이 남아 있는 채 지우거나 바꾼 옮긴 파일은 다음 시작의 검사가 잡는다(끝의 파일까지 함께 지운 것은 끝의 줄을 지운 것과 같다). 줄바꿈 없이 끝나고 읽히지 않는 마지막 줄이 관제탑이 쓰기 시작한 한 줄의 꼴이면 쓰다 멈춘 줄로 보아 다음 시작이 끊김 없이 잘라 낸다: 꺼진 동안 끝에 그 꼴의 조각을 덧붙이거나 마지막 줄을 그 꼴로 자른 것은 끝의 줄을 지운 것처럼 경보가 없고, 관제탑의 터미널 한 줄(파일, 바이트 수, 해시)과 그 실행의 건강에만 남는다(다음 실행의 건강에는 없다). 그 꼴이 아닌 끝(0으로 채운 꼬리, 줄바꿈을 잃고 붙은 줄)은 끊김이다 | 테스트(`pilot-journal.test.js`, `pilot-store.test.js`, `pilot-tower.test.js`), 코드, 보고(오토파일럿 방향의 마지막 재검사가 돌린 탐침: 관제탑이 꺼진 것처럼 사람의 줄로 덧붙인 방향 줄에 배너가 맞음을 말함) |
| 도는 동안의 견줌에는 빈틈이 있다. 지금 파일의 끝 64 KiB 밖에서 크기를 그대로 두고 고친 줄은 손만 댄 것으로 본다(다음 시작의 해시 검사가 잡는다). 그 파일을 관제탑이 그 뒤에 옮기면 옮긴 파일의 모습이 고친 그대로 적혀, 다음 시작까지 그 줄이 표시 없이 보이고 세진다. 옮긴 파일은 읽기 전에만 보므로, 견줌과 읽기 사이에 바뀐 파일은 그 한 번의 읽기에 보이고 다음 읽기가 잡으며, 아무 읽기도 닿지 않은 바뀜은 다음 시작이 찾는다. 처음 볼 때 열리지 않던 옮긴 파일은 그 뒤 크기·inode·시각으로만 견주어, 크기를 그대로 두고 다시 쓴 것을 손댄 것으로 본다. `journal-0.jsonl`이라는 파일을 심으면 일지는 1에서 끊기고, 그 자리가 모든 파일 앞이라 모든 줄이 보증되지 않는다고 표시된다. 옮긴 파일의 이름으로 빈 파일을 심으면, 번호가 가장 크면 다음 시작이 그 파일을 가장 최근에 옮긴 파일로 보아 그 첫 줄에서 끊고(`parse`, 이름의 번호. 관제탑의 줄은 그대로인데 경보가 난다), 그보다 작은 번호면 줄이 없어 아무것도 끊지 않는다(142b4de의 실행, 2026-12-22). 옮긴 파일을 같은 번호의 다른 이름으로 베껴 심으면(`journal-5.jsonl` 곁의 `journal-05.jsonl`) 사슬은 끊김을 알리고 그 자리부터의 줄을 표시하지만, 두 파일의 자리(`5:0`, `5:1`)가 같아 [결정]에 그 줄들이 두 번 나온다. 사슬이 끊긴 뒤 관제탑은 끼워 넣은 줄의 낮춘 seq에서 이어 쓰므로, 그 뒤로 관제탑이 두 번 파일을 옮기면 둘째 옮긴 파일의 이름이 끊긴 파일보다 작은 번호가 되어, 그 파일의 관제탑 줄이 다음 시작까지 보증된 줄로 보인다(위조 줄은 보증되지 않는다. 다음 시작의 검사가 그 줄들을 표시한다. 기본 크기에서 관제탑이 8 MiB를 넘게 더 써야 닿는다) | 보고(결정 일지 고침의 재검토), 코드, 실행(같은 번호로 심은 옮긴 파일, 2b05d08, 2026-12-22) |
| 조이는 쪽의 헛경보가 있다. 정책이 꺼진 동안 손만 댄 일지의 파일은 켠 뒤의 첫 검사에서, `checkMoved`가 읽는 동안 시각만 바뀐 옮긴 파일(`touch`, `chmod`)은 그 자리에서 관제탑 밖의 바뀜이 된다. 그 칸은 그 실행 동안 AP 0이고, 지금 파일이면 쓰기가 멈춘다. 가장 최근에 옮긴 파일의 마지막 줄이 64 KiB보다 길면, 그 파일이 가장 최근인 동안의 시작은 그 끝 64 KiB에서 읽히는 줄을 찾지 못해 그 파일을 끊김(`parse`)으로 본다(그보다 앞의 옮긴 파일은 `checkMoved`가 한 줄 1 MiB까지 끝까지 걸어 그렇지 않다): 관제탑이 쓰는 줄 가운데 그만큼 길 수 있는 것은 세션 맵을 통째로 싣는 게이지 줄이고, 페이지는 그런 맵을 보내지 않으므로 경로를 직접 부를 때만 닿는다(추론) | 보고(결정 일지 고침의 재검토), 코드, 실행(끝줄이 64 KiB를 넘는 옮긴 파일, 2b05d08, 2026-12-22) |
| [결정]의 셈은 요청마다 구간에 닿는 옮긴 파일을 끝까지 읽는다: 메모리는 한 줄씩이지만 시간은 그 파일들의 크기에 비례한다. 옮긴 파일 검사는 네 조각마다 이벤트 루프를 넘기지만, 옮긴 파일까지의 선언 찾기, 옮긴 파일 하나의 해시, 그 가장 낮은 줄 번호 찾기는 파일마다 한 번의 동기 읽기다. 모두 관제탑이 듣기 시작한 뒤의 일이다. 관제탑이 파일을 옮길 때도 그 파일의 해시를 한 번 셈한다. 쪽은 옮긴 파일을 한 번에 하나만 든다(관제탑이 옮긴 파일은 보통 8 MiB, 많아야 9 MiB) | 보고(결정 일지 고침과 그 재검토), 코드 |
| 한 칸에 끊김이 둘이면 건강과 경보가 다른 끊김을 말할 수 있다([ARCHITECTURE의 화면](ARCHITECTURE.md#화면)). 더 앞의 끊김이 서 있는 동안에는 건강과 팝오버가 `outside`를 말하지 않아, 쓰기가 멈춘 까닭은 건강의 `state`만 말한다 | 코드, 테스트(`pilot-tower.test.js`) |
| 배너 · 경보 · 팝오버는 끊긴 곳을 seq(`brokenAt`)로 말하고 [결정]의 표시는 자리를 따르므로 둘이 어긋날 수 있다([ARCHITECTURE의 화면](ARCHITECTURE.md#화면)): 관제탑 밖에서 seq 2의 줄을 덧붙이면 배너는 "2번 줄부터"이고 표시는 그 줄부터라, seq 2를 가진 정직한 줄과 그 뒤의 정직한 줄은 표시되지 않는다. 10줄인 일지에 관제탑이 꺼진 동안 앞 줄을 바르게 잇는 seq 5의 줄을 덧붙이고 다시 띄운 관제탑이 결정 셋을 남기면, 배너는 "11번 줄"이라 하는데 쪽에는 그 번호의 줄이 없고 표시된 줄은 5–8(덧붙인 줄과 관제탑이 그 뒤에 쓴 세 줄)을 가진다. 표시마다 제 까닭(`ap.dec.unvouched.why`)을 달아 거짓 믿음을 만들지는 않지만, 배너와 목록이 다른 이야기를 한다. 자리만 앞으로 옮긴 때는 경보가 없고, 그때부터 페이지가 건강을 다시 읽기까지(네 번째 틱, 약 1분) 보이는 표시가 낡을 수 있다. 여러 끊김의 경보에도 빈틈이 있다: 정책이 꺼진 동안 가장 최근에 옮긴 파일을 지우면 `missing` 경보가 하나 더 나고, 페이지는 칸마다 SSE의 배너를 하나만 두어 끊김이 셋 이상이면 가운데 것을 보이지 않으며, 배너를 닫는 열쇠(칸, 까닭, 줄)가 파일을 빼 같은 줄 · 까닭의 다른 파일 배너까지 닫는다. 지금 파일의 사슬 끊김을 말하는 터미널의 줄은 쓰기가 멈춘 때에도 "뒤의 줄은 적힌 마지막 줄을 잇는다"고 한다(건강의 `state`는 멈춤을 말한다). 사슬이 끊긴 뒤 끼워 넣은 줄을 이으면 관제탑이 정직한 줄과 같은 seq를 다시 쓸 수 있다(표시되고, 쪽에는 한 번씩 나온다). 첫 seq를 낮춰 꾸민 지금 파일을 관제탑이 옮기면 번호가 더 큰 옮긴 파일까지 표시되는 일이 있다. 관제탑을 여는 동안 검사와 그 뒤의 기록 찾기 사이(몇 ms)에 바뀐 일지에서 찾은 끊김은 경보 목록과 건강에는 가지만 관제탑의 터미널에는 남지 않는다: 터미널에 적는 듣개가 그 뒤에 선다(추론) | 보고(결정 일지 고침과 그 재검토), 코드, 실행(10줄 일지에 덧붙인 seq 5의 줄, 2b05d08, 2026-12-22) |
| 페이지의 작은 빈틈: 꺼짐의 거절로 칩·팝오버·시트가 사라지면 키보드 포커스가 문서의 몸으로 떨어지고, 왜 사라졌는지 화면 낭독기에 따로 알리지 않는다. 이름 칸의 센 수는 라이브 영역이 아니다. SSE 경보가 건강에서 지은 배너를 갈음하면 같은 말이 다시 읽힌다. 페이지는 SSE `pilot`마다 건강을 다시 읽고 묶지 않는다. 정책을 다시 켜면 타임라인은 꺼지기 전의 [결정] 보기로 돌아온다. 칸 선언 시트의 저장이 돌아오면 그때 열린 시트에 그 결과를 적용한다: 저장 중에 닫고 곧 다른 칸의 시트를 열면 그 시트가 닫히거나 앞 저장의 거절 말로 다시 채워진다(잃는 것은 없다). [더 보기]가 읽는 사이에 다른 칸을 고르고 그사이 끊긴 자리가 바뀌면 앞 칸의 새 쪽이 읽은 것을 덮어, 새 칸의 [결정]이 머리가 바뀔 때까지 "아직 일지에 남은 결정이 없습니다."라 한다 | 보고(페이지 고침과 관제탑 고침의 재검토), 코드 |
| 칸 id는 해시의 앞 8자(32비트)라 두 폴더의 id가 겹칠 수 있다. 그때 둘 다 칸이 아니고, 정책이 켜져 있으면 관제탑이 두 폴더를 터미널에 적는다. 칸이 될 수 없는 루트도 터미널에만 적힌다. 페이지는 그 칸들이 왜 없는지 말하지 않는다. Windows에서 칸 id를 짓는 대소문자 접기는 JavaScript의 `toLowerCase`라 NTFS의 대소문자 표와 다르게 접히는 비ASCII 글자가 있어, 설정 폴더 경로에 그런 글자가 들면 같은 폴더를 철자만 달리 준 두 루트가 두 칸이 될 수 있다(추론) | 테스트(`pilot-partition.test.js`, `pilot-store.test.js`), 코드(`src/core/partition.js`) |
| 칸의 `state.json`은 모르는 필드를 합쳐 4 KiB까지만 잇고 256 KiB보다 큰 파일은 읽지 않으며, 관제탑도 그보다 큰 파일은 쓰지 않는다([ARCHITECTURE의 단과 데스크](ARCHITECTURE.md#단과-데스크)). 대가로 뒤의 판이 4 KiB 넘게 더한 필드는 이 판이 그 칸을 쓰면 사라지고, 관제탑 밖에서 256 KiB를 넘긴 파일은 그 안의 선언도 방향도 읽지 않아 그 파일이 갈음되며 둘 다 사라진다(사람이 다시 선언하고 다시 쓴다). 파일을 256 KiB보다 1 KiB 앞을 넘고 지금보다 크게 키울 방향 저장은 `state_full`로 거절되고(남긴 자리는 다음 시작이 다시 쓰는 게이지와 사람의 선언의 것이다), 파일을 256 KiB보다 크게 만들 사람의 저장(단, 칸 선언과 그 확인, 방향의 저장과 확인)은 크기가 늘든 말든 `state_full`로 거절된다. 끄기와 관제탑의 낮춤은 거절되지 않고, 그것들과 시작의 쓰기가 256 KiB를 넘기면 메모리에서만 서고 디스크의 파일이 앞의 모습으로 남는다(건강의 `state`가 말한다). 그래서 관제탑 밖에서 256 KiB 가까이 키운 파일에서는, 시작이 쓰는 게이지만으로 넘치는 동안 줄이는 저장이 그 아래로 내릴 때까지 그 칸의 사람의 저장이 모두 거절된다. 방향의 저장이 I/O 실패로 `state.json`에 쓰이지 않은 채 관제탑을 다시 띄우면 같은 판 번호에 다른 글이 설 수 있고, 바뀜 검사는 판 번호만 보므로 다시 띄우기 전의 판을 든 편집기(다른 탭 같은)는 그 글을 보지 않고 그 위에 쓴다(쓰지 못한 저장은 그때 건강의 `state`가 말한다). 한도가 없는 `State#readPilot`은 훅의 닫힘에 들어 그대로 두었고, 칸 데스크는 그것을 부르지 않는다. 단과 선언의 권위는 지켜진다 | 테스트(`pilot-store.test.js`, `pilot-tower.test.js`, `pilot-direction.test.js`), 코드, 보고(state.json 고침의 재검토) |
| 칸 선언은 이번 실행에서만 효력이 있다. 관제탑을 다시 띄우면 디스크의 선언은 사람이 확인할 때까지 보이기만 하고, 그 칸은 회사다 | 테스트(`pilot-store.test.js`, e2e `pilot.test.js`의 디스크 선언 확인) |
| 디스크 선언의 확인에서 기록과 다른 곳을 짚고 "개인"을 0.8초 기다리게 하는 것은 페이지의 시트다. 경로(`POST /api/autopilot/partitions/:pid/confirm`)는 시트가 보였는지 알지 못하고, 이 기계에서 온 요청의 판(`rev`)이 맞으면 확인을 받는다 | 코드 |
| 일지는 정책이 켜진 동안 사람이 한 결정(칸인 폴더의 세션에서 한 것과 칸에 대해 한 것)만 담는다. 칸이 아닌 폴더의 세션, 정책이 꺼진 동안의 결정, `--no-auth`로 띄운 관제탑의 결정, 바깥 바뀜이나 읽지 못함으로 쓰기가 멈춘 일지의 결정, 옮기기가 거절되는 동안 지금 파일을 9 MiB보다 크게 했을 줄의 결정, 줄을 쓰지 못한 결정은 일지에 없으므로 셈은 그만큼 모자란다. 쓰지 못한 줄은 건강의 `state`가 말한다 | 테스트(`pilot-routes.test.js`) |
| 칩, 팝오버, [끄기], 칸 선언 시트, [결정], 방향 카드와 그 뼈대, 재시작 배너, 덱의 상속 줄은 페이지에만 있다. `watch`, 관제 터미널, 상태 줄, `centaur glance`에는 칩도 뼈대도 없고, 관제 터미널은 붙어 있는 동안 온 깨진 일지의 경보만 말한다(붙기 전에 나간 경보는 보이지 않는다). 관제 터미널은 `e`의 Tab으로 방향을 쓰지만 디스크에서 읽은 방향을 확인하지 못한다: 확인 경로를 부르지 않고, 그 방향 위에 새 판을 쓸 수 있을 뿐이다. 그때 그 글은 터미널에 보이지 않는다(편집기는 비어 열리고 B 행은 판과 "보이기만 — 페이지에서 확인"만 말한다). 관제 터미널은 편집기를 그 판에 열었거나(보이기만 하는 판에 비워 연 편집기는 칸 데스크가 받을 때도 그 판이 보이기만 할 때만) B 행이 마지막으로 글 전체를 그린 판 위에만 저장한다([ARCHITECTURE의 쓰기와 행동](ARCHITECTURE.md#쓰기와-행동)): 다른 곳에서 긴 글로 바뀐 판 위에 쓰려면 페이지로 가야 한다. 채워 연 편집기는 한 행에서 옆으로 흐르므로 긴 글은 캐럿을 옮겨야 다 보이고, 관제 터미널은 사람이 그 글을 끝까지 보았는지 재지 않는다 | 코드, 테스트(`cockpit.test.js`) |
| 스냅샷에는 칩도, 일지의 머리도, 결정 일지도, 방향 카드도, 개요의 뼈대도, 행과 세부의 칸 id도, 재시작 배너도, 덱의 상속 줄도 없다. 방향의 글은 가린 꼴로도 싣지 않는다 | 테스트(e2e `pilot.test.js`의 스냅샷 둘, `snapshot.test.js`, `pilot-snapshot.test.js`), 코드 |
| 칩이 단의 이름을 그리는 2240px는 측정 컨테이너에서 번들한 글꼴과 한글을 145%로 키운 글꼴로 잰 문턱이다. 실제 Windows 데스크톱의 글꼴로는 재지 않았다. Windows 러너의 E2E는 1600px와 그 문턱의 양쪽에서 머리의 높이, 대기열의 자리, 계정 띠의 묶음을 본다([0.6.0 칸과 결정 일지](#060-칸과-결정-일지)) | 보고, CI |
| 재시작의 견줌은 관제탑을 열 때 지금 일지 파일만 읽는다. 어느 방향의 마지막 방향 줄이 옮겨 둔 파일에만 있으면, 관제탑이 듣기 시작한 뒤 옮긴 파일의 검사가 끝날 때까지 배너가 그 방향을 "마지막 확인 기록에 없음"이라 말한다. 검사가 끝나면 다시 견주고 SSE `pilot`으로 알려 열린 페이지의 배너가 고쳐진다. 정책이 꺼진 채 띄웠으면 켠 뒤 일지를 처음 검사할 때까지 재시작 사실이 없어 배너가 서지 않는다 | 테스트(`pilot-direction.test.js`의 옮긴 파일과 꺼진 채 연 일지), 코드 |
| `--no-auth`로 띄운 관제탑은 사람의 줄을 쓰지 않는다. 그래서 그 관제탑에서 저장하거나 다시 켠 방향은 다음 시작의 배너가 늘 "마지막 확인 기록에 없음"이라 말하고, 그 말로는 관제탑 밖에서 써 넣은 방향과 가를 수 없다. 그 관제탑에서는 자격이 없는 이 기계의 프로세스도 페이지처럼 디스크의 방향을 다시 켤 수 있고(머리글 없는 `POST /api/autopilot/direction/confirm`에 판과 글의 길이를 실으면 200이다), 일지에는 아무것도 남지 않는다. 방향은 아무것도 넓히지 않아 `--no-auth`에서 거절하지 않는다(D112). `--no-auth`는 포트에 닿는 무엇이든 페이지로 행동하는 선택이다 | 보고(오토파일럿 방향의 독립 검증이 돌린 탐침), 코드 |
| [방향 다시 켜기]와 바뀜 거절 뒤의 [저장]이 글 전체가 화면에 지나갔다고 재는 방법([ARCHITECTURE의 화면](ARCHITECTURE.md#화면))에는 빈틈이 있다. 머문 시간이 아니라 지나간 부분만 센다: 긴 글도 End 키 한 번의 부드러운 스크롤(약 9프레임, 0.15초)로 다 지나간 것이 되어 그 0.8초 뒤 [방향 다시 켜기]가 준비되고, 브라우저의 동작 줄이기를 켜도 같다. 가로로는 글의 폭이 보이는 영역에 드는지만 보고, 둘레의 스크롤 상자가 옆으로 자른 부분은 보지 않는다. 모달이 아닌 팝오버(칩과 보기 메뉴의 것)가 덮은 부분은 센다. 모달 시트 가운데 키 시트와 연결 시트는 e2e가 재고 칸 선언 시트는 코드로만 보며, 세션 정보 · 원본 레코드 서랍 · 서랍으로 연 레일은 덱에만 서서 방향 카드와 함께 서지 않는다. 바뀜 거절로 받은 판의 기다림은 그 페이지가 사는 동안만 남아, 새로 고친 페이지에서 그 판에 연 편집기는 기다리지 않는다. 핀치 확대는 페이지 배율의 에뮬레이션(CDP `Emulation.setPageScaleFactor`)으로만 쟀고, 손가락의 핀치, 확대한 채 시각 뷰포트를 옮기기, 화면 낭독기와 페이지 안 찾기로 읽기는 재지 않았다. 확인의 경로는 이것을 알지 못한다(D112) | 테스트(e2e `pilot.test.js`의 키보드로 긴 글을 건너뛴 Tab, 가려진 페이지, 390 · 768px 창, 핀치 확대, 창 크기를 바꾼 뒤, 바뀜 거절 뒤의 저장, [취소]와 [고치기]로 다시 연 편집기, 키 시트와 연결 시트 뒤에서 굴린 휠, 키 시트 아래 그려진 글, `pilot-page.test.js`의 `spansWith` · `viewOf` · `inView` · `seenWith`), 코드, 보고(페이지 고침, 방향 고침의 재검토가 55c5a53의 1280×800에서 돌린 End 키 탐침) |
| 페이지의 표시(`format.js`의 `HIDDEN`)와 터미널의 `safe()`는 같은 보이지 않는 글자를 표시로 바꾸지 않는다(터미널이 더 바꾸는 것은 C0 · DEL · C1 제어 문자의 나머지뿐이다, [ARCHITECTURE의 보안](ARCHITECTURE.md#보안)): 태그 블록 밖의 변형 선택자(U+FE00–FE0F, U+E0100–E01EF), ZWJ · ZWNJ, U+2061–2064, SHY(U+00AD), CGJ(U+034F), U+3164, U+180E. 변형 선택자에 바이트를 실은 글은 지시를 너비 0으로 숨길 수 있고, 그런 글이 든 디스크의 방향도 글 전체가 화면에 지나간 뒤 [방향 다시 켜기]로 다시 이끈다. 복사로도 간다: 카드의 글을 골라 복사하면 그 글자가 그대로 실려, 확인하지 않은 디스크 방향의 빈 편집기에 붙이고 한 글자라도 고쳐 저장하면 그 데이터가 사람이 친 방향(출처 "직접 씀", 일지의 사람 줄)이 된다. 빈 편집기의 저장은 글이 화면에 지나가기를 기다리지 않고, 칸 데스크는 디스크와 같은 글만 막는다(태그 글자는 복사할 때 표시로 실려 이 길로 가지 않는다). 이 판에서 방향의 글을 읽는 것은 화면뿐이라([GUIDE의 방향 카드](GUIDE.md#방향-카드)), 두 길 모두 조종사가 방향을 읽게 될 때까지 드러나지 않는다([S23](SEEDS.md#s23-보내기-전에-보이지-않는-글자를-알린다)) | 보고(방향 고침의 재검토와 오토파일럿 방향의 마지막 재검사가 돌린 탐침), 테스트(`format.test.js`의 두 표시 집합 견줌), 코드 |
| 확인하지 않은 디스크 방향과 같은 글의 저장은 409 `confirm_first`다. 줄바꿈의 꼴(`\r\n`, 홀로 선 `\r`)과 앞뒤 빈칸만 다른 글도 같은 글로 보므로, 사람이 그 글을 손으로 다시 쳐도 [방향 다시 켜기]로 확인하라는 거절을 받는다 | 테스트(`pilot-store.test.js`, `pilot-routes.test.js`) |
| 디스크에서 읽은 방향의 출처(`source`), 때, 쓴 사람(`by`)은 파일에 적힌 그대로 보이고 확인한 뒤에도 그대로다. 이 판의 경로는 출처 `applied`를 쓰지 않지만, 관제탑이 꺼진 동안 파일에 그렇게 적어 두면 모든 칸이 AP 0인데도 카드가 "AP 제안을 사람이 적용(때)"이라고 말하고, 관제 터미널의 바뀜 알림은 그 `by`를 쓴 이로 말한다. 배너의 견줌은 글만 본다 | 보고(오토파일럿 방향의 독립 검증이 돌린 탐침), 코드 |
| 디스크에서 읽은 프로젝트의 이름은 칸 이름의 규칙(앞뒤 빈칸을 뺀 40자까지, 제어 · 폭 없는 · 방향 제어 문자 없음)을 따를 때만 읽는다. 그보다 긴 폴더 이름으로 저장된 이름도 다시 띄운 뒤에는 버려, 세션이 없는 그 프로젝트와 배너는 폴더 경로로 부른다 | 테스트(`pilot-direction.test.js`), 코드 |
| 감시와 개요의 뼈대는 정책 파일을 stat의 열쇠(inode, 크기, mtime, ctime)가 바뀔 때만 다시 읽는다(`Index#wakePolicy`). 시각이 거친 파일 시스템(6.13 앞의 Linux 커널이 내는 1–4 ms 틱, NTFS의 약 15.6 ms 틱, FAT32 · exFAT)에서 스크립트나 동기화 도구가 한 틱 안에 같은 크기로 정책을 두 번 고쳐 쓰고 관제탑이 그 사이에 stat을 했으면, 정책이 다시 바뀔 때까지 감시와 개요는 낡은 값을 쓴다: 꺼진 정책에서도 세거나(메모리에만 더하고 `points.json`은 쓰지 않지만, 다시 켜서 처음 쓸 때 함께 쓰인다) 켠 정책에서 세지 않는다. 박동 · 건강 · 경로는 정책을 매번 읽어 맞게 말한다. 사람이 편집기에서 손으로 두 번 저장하는 속도로는 일어나지 않고, [끄기]는 정책 파일을 쓰지 않는다 | 추론과 흉내: stat의 시각을 틱으로 내린 흉내에서 4 ms 틱은 200번 가운데 115번, 15.625 ms 틱은 100번 가운데 79번 낡은 값이 1초 뒤에도 남았다. 측정 컨테이너(Linux 6.18, ext4)의 실제 파일로는 2,000번 가운데 0번이다. 보고(정책을 켜지 않는 사람의 독립 검증) |
| 정책을 켜지 않은 사람의 페이지와 스냅샷도 오토파일럿의 화면 코드 · 문구 · CSS(칩과 팝오버, 칸 선언 시트, 타임라인의 [결정], 깨진 일지의 배너, 방향 카드, 재시작 배너, 덱의 상속 줄, 토큰 어림, 글이 화면에 지나갔는지 재는 코드)를 싣는다. 그리지 않을 뿐이다. `web/` 아래 파일은 0.5.3(13702b9)의 2,132,458바이트에서 2b05d08의 2,290,785바이트로 158,327바이트(7.4%) 크고, 같은 10세션 함대의 스냅샷은 1,543,595바이트에서 1,703,154바이트로 159,559바이트(10.3%) 크다. 두 스냅샷의 데이터 줄은 같은 크기(321,403바이트)라, 늘어난 것은 모두 코드다 | git의 파일 크기(`git ls-tree -r -l`로 `web/`의 합), `centaur snapshot`(두 커밋의 `git archive`를 정책 파일이 없는 빈 상태 디렉터리로, 정책을 켜지 않는 사람의 독립 검증이 쓴 10세션 함대에 같은 날 두 번 돌려 두 번 다 같은 값. 측정 컨테이너, 2026-12-22) |
| 칸이 하나도 없으면(id가 겹친 두 폴더만 받았거나, 칸이 될 수 없는 루트만 받았을 때) 방향 카드가 서지 않고 페이지는 왜인지 말하지 않는다(관제탑의 터미널이 말한다). 칸이 아닌 폴더의 세션은 어느 칸의 뼈대에도 프로젝트 목록에도 들지 않는다 | 코드, 테스트(`pilot-routes.test.js`, `pilot-plan.test.js`) |
| 뼈대의 끝남은 증거가 "검증됨"인 것만 본다. 병합된 PR도, 세션이 스스로 끝났다고 한 말도 끝남이 아니다. 검증된 채 오래 쉬는 세션은 쉬는 수에만 든다 | 테스트(`pilot-plan.test.js`) |
| 결정 지점의 셈은 관제탑이 떠 있고 정책이 켜진 동안만 센다. 관제탑을 띄우거나 정책을 켠 뒤의 첫 보기는 세지 않는다. 세션의 지점은 그 세션이 앞 보기에도 있었을 때만 나므로, 언제든 어느 보기에서 처음 보인 세션은 그 보기에서 세지 않고, 그 보기에 이미 걸려 있던 그 세션의 승인 요청과 보류는 끝내 세지 않는다(다음 보기에서는 이미 앞 보기에 있다). 사람이 답하지 않은 권한 확인이나 MCP 입력 창은 열릴 때 `blocked`로, 6시간 뒤 응답 없음이 되면 `turn_back`으로도 센다. `bg_state`는 규칙만 있고 이 판의 보기가 백그라운드 상태를 싣지 않아 늘 0이다. 두 보기 사이(1초)의 방향 저장 여럿은 하나다. 감시는 센 지점의 열쇠를 최근 1,024개만 기억하므로, 그보다 앞에 센 지점이 같은 열쇠로 다시 나면 다시 센다 | 테스트(`pilot-triggers.test.js`, `pilot-loop.test.js`), 코드, 보고(결정 지점의 검토) |
| 덱의 상속 줄이 접힌 동안 북극성 칸의 높이가 그대로인지는 e2e가 390px(한국어 · 영어), 1024px(영어), 1366px에서 잰다. 그보다 좁은 덱에서는 한 줄(18px)이 는다: 360px 한국어 덱에서 이름 줄에 [더 보기]도 선 세션, 그리고 320px 영어 덱에서 잰 세 세션 가운데 둘. 360px 이하에서는 상속 단추가 말줄임표만 보일 수 있고(24px의 누를 자리는 남는다), 말은 단추의 `title`에 있다 | 보고(재시작 배너와 상속 줄 고침의 재검토), 테스트(e2e `pilot.test.js`의 상속 줄) |
| 같은 이름으로 읽힐 두 칸은 설정 폴더 경로의 마지막 마디로 가른다. 그 마디도 같으면 두 칸이 같게 읽힌다 | 코드 |
| `src/core/pilot/env.js`는 부르는 실행이 없다. Windows에서 대소문자만 다른 두 이름이 든 환경을 `spawn`이 어떻게 받는지는 재지 않았다. 부르는 실행이 생기면 그쪽이 폴더를 절대 경로로 풀어 넘겨야 한다: 드라이브 없이 준 Windows의 `CLAUDE_CONFIG_DIR`이나 이름 끝에 빈칸이 있는 폴더는 칸이 되지만 계약은 던진다. netbsd처럼 `PLATFORMS`에 없는 플랫폼에서도 던진다. 만든 세션의 빼기 목록(`subtractEnv`)이 빼는 자격 · 제공자 변수는 `CREDENTIAL_VARS`의 이름뿐이라, 그 밖의 제공자 자격(`AWS_BEARER_TOKEN_BEDROCK`, `GOOGLE_APPLICATION_CREDENTIALS` 같은 것)은 넘긴다 | 코드, 보고(메일 가림·자식 환경 고침의 재검토), 실행(`subtractEnv`, 2b05d08) |

### 플랫폼과 테스트

| 한계 | 확인 |
|---|---|
| `/proc`가 없는 곳(Windows, macOS)에서는 레지스트리의 pid가 그 세션의 것인지 확인하지 못해, 레지스트리가 말하는 상태를 관측이 아니라 추론으로 보인다(S18) | 코드 |
| doctor의 Hook modules가 찾는 플러그인 사본의 자리(`<plugins 뿌리>/cache/centaur-tower/centaur/<판>/`)는 Windows에서 잰 것(2.1.347, [GROUND-TRUTH §1](GROUND-TRUTH.md#1-온디스크-레이아웃))과 문서로 안다. `CLAUDE_CONFIG_DIR`이 정해져 있으면 그 디렉터리의 `plugins`를 뿌리로 보는 것은 설정 루트의 문서에서 미룬 것이고 재지 않았다. 다른 이름의 마켓플레이스로 설치한 사본은 찾지 않고 doctor 자신의 폴더에서 불러 본다. 실제로 설치된 플러그인에 대고 돌린 적이 없고(시험은 이 체크아웃의 `src/`를 복사한 사본을 쓴다), Windows에서 사본의 모듈을 불러오는 시간도 재지 않았다 | 문서, 추론, 테스트 |
| doctor의 Hook version이 훅이 새것일 때 말하는 "받은 폴더가 옛것"은 doctor가 받은 폴더에서 돈다고 보고 하는 말이다. doctor를 플러그인 사본에서 돌리면 그 말은 사본을 가리킨다 | 코드(`src/cli/doctor.js`의 `hookVersionCheck`), 보고 |
| Node 21 이상에서는 OS와 상관없이, 테스트 실행기가 이름에 `[…]`가 든 디렉터리 아래의 테스트 파일(`test/unit/[group]/x.test.js`)을 빠뜨리고도 알리지 않는다. `scripts/test.js`가 넘기는 파일 경로를 그런 Node의 `node --test`가 glob으로 읽기 때문이다 | 감사 windows-10 |
| `test/unit/r9-export.test.js`의 X1은 호스트의 프로세스 표에 기댄다. 만든 레지스트리의 pid는 4101부터이고 내보내기는 그 pid가 살아 있는지를 실제 프로세스 표에서 본다. 호스트의 pid가 그 범위를 지나는 동안 두 내보내기 사이에 살아 있음이 바뀌면 실패한다. 5fde14f에서 그 pid들의 살아 있음을 뒤집어 재현했다 | 코드, 보고 |
| 선형성 가드(D21)는 한도 근처에서 확률적이다. 편집기의 가드는 Node 20의 제곱 비용을 Ubuntu 실행 일곱 번 통과시킨 뒤 여덟째에 잡았다([CI](#ci)). 1차에서 Windows 러너의 가드가 한도 근처에서 흔들린 것은 2차의 실행에서 끝까지 돈 Windows `check` 잡 30개에서 다시 보이지 않았다 | CI |
| 부하에 민감한 테스트가 있다: 한 번만 짓는 미리보기(짓는 데 약 200 ms), 60초 멈춤 가드(`NEVER_MS`), 30초 한도를 실제 시계 약 2초로 도는 한눈 테스트, 시간을 재는 페이지 E2E | 보고 |
| CI에는 `CENTAUR_LANG=en`으로 도는 잡이 없다. 영어 문구의 길은 단위 테스트가 직접 고른 곳까지만 확인된다 | 코드 |
| 테스트의 `fs.rmSync` 85곳 가운데 28곳은 재시도(`maxRetries`)를 주지 않는다. W2 뒤의 재검증이 낸 테스트의 Windows `rmSync` 발견(낮음)은 다루지 않았다 | 코드(c887cee에서 셈), 보고 |
| 실측 스크립트(`test/measure/live-claude.mjs`)의 `gateTrace`는 게이트에 걸린 호출을 시각으로 찾는다: 관제탑이 요청을 받기 전 그 도구의 마지막 `PreToolUse`다. 같은 때 백그라운드 에이전트가 Bash를 부르면 다른 호출의 에이전트 id와 권한 확인을 읽을 수 있다. 호출이 끝난 때와 답은 심은 명령으로 맞춘 그 호출의 결과(`resultOf`, `answerOf`)에서 읽으므로 그 때문에 잘못 통과하지는 않는다 | 코드, 보고(수정 확인 검증) |
| 실측 스크립트의 판정에서 `tried`가 승인과 결정을 읽는 조건을 지운 변이는 테스트를 통과한다. 스크립트가 만드는 관측에서는 `attempted`가 둘을 이미 담아 결과가 같다 | 코드, 보고(01e0ec5에서 변이 47개 가운데 이것만 살아남았다) |
| 실측 스크립트는 서브에이전트의 id를 훅도 관제탑도 보지 못한 승인 요청을 판정 못 함으로 낸다. 부모가 직접 돌렸는지, Claude Code가 id를 보내지 않았는지를 텔레메트리로 가를 수 없다. 게이트의 단계는 호출이 결정 뒤에 끝났는지를 그 호출의 결과 레코드 시각(관제탑의 이야기가 주는 호출의 시각과 결과까지의 `ms`)으로 읽는다. 그 시각이 관제탑의 결정 시각과 같은 시계라는 것은 가정이고, 시각이 없으면 실패다 | 코드 |

## 근거 기록

위의 결과와 한계를 받치는 기록이다. 무엇을 어떤 차례로 확인했고, CI가 무엇을 잡았으며, 어떤 테스트가 흔들렸는지를 커밋과 실행 번호로 적는다. 이 판을 믿을지는 위의 절들로 정하고, 이 아래는 그 근거를 따라갈 때 읽는다.

이 문서에서 1차는 첫 완성을 `main`에 합친 491c1c8(2026-12-02)까지, 2차는 그 뒤 `main`의 9291be4(2026-12-05)까지, 3차는 그 뒤 `main`의 병합 커밋 bb3208e(2026-12-06, 판 0.3.0)까지다. 2차는 세 물결(W1, W2, W3)로 지어 합쳤다. 3차는 물결 A1(네 갈래 L1–L4), A2(갈래 L5), B(함께 쓰는 말 B0, 터미널 갈래 L6, 페이지 갈래 L7), C(쓸기 C1, 밀도 C2), D(문서), E(통합 검증과 출시)의 순서로 지었다. 0.4.0은 그 뒤의 문서와 시험 손질의 묶음(#6–#9)과, dj-assets의 재료를 들인 dj 결 A(#11), B(#12), C(#14), 옆 세션의 발견을 고친 #13이다. 0.5.0은 `main` 930eb15에서 낸 통합 가지 `release/0.5.0`(#17)에서 파도로 지었다: W0 바탕(정책 키, 매니페스트, 판 비교), W1 진실한 말과 dj와 순수 코어, W2 멈춤과 관측, W3 관제탑에서 답하기, W4 깨우기와 터미널 열기, 그 곁의 실측 스크립트 갈래 M, 문서 W5, 그리고 dj-assets를 0.5.0에 맞춘 dj 쪽 PR(X)과 그 판을 들인 재동기화(Z)다.

### 독립 검증

방법은 [agents/verifier.md](../agents/verifier.md)다(D11). 변경을 맥락을 공유하지 않은 검증자에게 결론이 아니라 산출물로 넘기고 기준 커밋을 알려 준다. 검증자는 같은 입력을 기준 커밋에서도 돌려 회귀와 원래 있던 결함을 가르고, 발견마다 심각도와 PROVED/REASONING을 붙인다. 2차의 통합 검증과 재검증에서는 반박자가 높음·중간 발견을 다시 돌려 재현하거나 반박했다.

저장소 안의 기록은 커밋 메시지다: 패키지 커밋의 `Verification:` 줄, 검증자가 실행으로 보인 결함과 그것을 닫은 커밋, 한계로 받아들인 것. 받아들인 것은 [알려진 한계](#알려진-한계)에, 돌려 보지 못한 것은 [확인하지 못한 것](#확인하지-못한-것)에, 검증자와 작성자가 잰 값은 [규모와 시간](#규모와-시간)에 있다. 아래 표의 발견 수와 심각도는 저장소 밖의 워크플로 기록에서 셌다. 검증자가 돌렸다고 적은 테스트와 탐침은 그렇게 적혀 있다는 것까지이고, 이 문서를 쓴 쪽이 다시 돌리지 않았다.

표는 0.4.0까지의 라운드마다 한 줄이다. 범위는 기준 커밋과 넘긴 변경이고, 처리한 곳은 발견을 닫은 커밋과 받아들인 것을 적은 곳이다. 0.5.0의 라운드는 파도마다 [0.5.0의 파도](#050의-파도)에 있다.

| 라운드 | 범위 | 날짜 | 검증자 | 발견 | 처리한 곳 |
|---|---|---|---|---|---|
| 1차 | f406154 뒤의 게이트(D25), 증거, 내보내기(D23), 명령 표시(D26), 정제된 터미널(D30): 666d2c7부터 73e31bc까지. 묶음마다 기준 커밋(666d2c7, 61df9b2, a9925cf 들)을 주었다 | 2026-12-02 | 묶음마다 하나. 몇 번 돌렸는지는 남기지 않았다 | 모두 몇 건인지 남기지 않았다. 마지막 묶음(a9925cf..73e31bc)은 10건이었다(높음 1: 정제된 터미널이 경고를 레코드마다 다시 찍음, 중간 4) | 04225c6, 61df9b2, 3579c58, 0fa7555, 4f9eb83, 73e31bc, d8c4eb5. 병합 앞뒤로 테스트의 문자열 리터럴(9,078개, 9,495개)을 Bash와 PowerShell로 읽어 게이트 판정을 비교했고, 묻던 명령이 지나가게 된 것은 없었다. 받아들인 것은 [게이트](#게이트), [증거](#증거), [마스킹](#마스킹)에 있다. e1cd211(`centaur hook --help`)은 기록이 없고, d8c4eb5와 32fe95e는 검증자의 재현 스크립트를 다시 돌린 것이 전부다 |
| W1 | 기준 491c1c8. 패키지 일곱: 흐름과 문구(e850468), 터미널 입력과 그림 하네스(544e72b), 작업(4ba8d7f), 행위자·경로 표·티켓(3c036e5), 턴 끝 지시·메모·풀(4e7f149), 터미널의 결정 키(b930b1b), 작업 공간(cb55dd9). 합친 뒤 통합 550c158..221836f | 2026-12-03 | 패키지마다 하나, 행위자·지시·키·작업 공간 패키지에는 보안 검토자 하나 더. 통합은 세 관점의 검증자와 반박자 | 패키지 106(높음 10, 중간 31, 낮음 65). 통합 18(높음 1, 중간 5, 낮음 12). 반박에 부친 여섯 건은 모두 재현됐다 | 패키지는 세 바퀴 고쳤고 바퀴마다 확인 검증을 돌렸다(패키지 커밋의 `Verification:` 줄). 통합의 높음은 원래 있던 결함인 `$'…'`로 쓴 명령의 게이트 우회로, 622a677과 ef410d9가 닫았다. 중간은 80c62b3, 530c7ab, 3f4ec4b, 낮음은 49c0497, 1c85223, 422de15와 문서 커밋. tmux 설정 파일을 읽는 판정의 오탐은 [게이트](#게이트)에 있다. 수정 자체를 따로 검증했는지는 기록이 없다 |
| W2 | 기준 be0fa8f. 패키지 넷: 관제 터미널(45ccf70), 페이지의 첫 화면·흐름 탭·명령 띠(22d4c2e), 한눈·상태 줄·탭의 진행 표시(e838932), 보좌 세션(3b24396). 합친 뒤 통합 be0fa8f..ec7c26b(리드의 수정 포함) | 2026-12-03 | 패키지마다 하나, 보좌 세션에는 보안 검토자 하나 더. 통합은 접합부·리드의 수정·문서 세 관점과 반박자 셋 | 패키지 60(중간 13, 낮음 47). 통합 18(높음 1, 중간 2, 낮음 15). 반박자는 모두 재현했고 높음 하나를 중간으로 내렸다 | 패키지는 네 바퀴 고쳤다. 넷째 바퀴에는 확인 검증자가 없었고 통합 검증이 맡았다. 통합의 중간 셋: Allow가 하는 일(0c1f452, b067b3b, 7ef3c0d, D52), 남는 규칙(57171c0), `api.js`의 보좌 프레임(3816f90). 낮음은 5cebdb9·db2fb08, 22d7a78, 4ace51c, 1db528d·eb0d963, f687db9, f342aba, b888614, 93441b8. 패키지의 한계는 [알려진 한계](#알려진-한계)에 영역마다 있다 |
| W2 뒤의 재검증 | 머리 edf393e. 승인(Allow와 `grants`), 페이지와 보좌, 관제 터미널과 컨텍스트(셋 다 기준 6e25e84), 프로세스와 CI(기준 60c66f0). 이어서 수정 두 바퀴(기준 99272d4, 481bf57) | 2026-12-04 | 영역마다 하나와 중간 발견마다 반박자 하나. 수정 묶음마다 확인 검증자 하나 | 19(중간 5, 낮음 14). 반박자는 중간 다섯을 모두 재현했고 낮음으로 내렸다. 회귀는 CI 보고가 `pipefail` 아래에서 죽는 것 하나다. 수정의 확인 검증이 새로 중간 1, 낮음 18을 냈다 | a6d274d, f4a1c14, 481bf57, 7259160, 6506dc9. 둘째 바퀴의 e4eb828, e1c5b06, 15eb1ed. 마지막 낮음 묶음(dc3d89e부터 f62f747까지 여섯 커밋)은 리드의 diff 검토와 `npm run check`만 거쳤다. 남긴 것: [보좌 세션](#보좌-세션)의 `configStamp`, [플랫폼과 테스트](#플랫폼과-테스트)의 `rmSync`. 닫은 커밋을 찾지 못한 낮음 둘(E2E가 보좌 프레임과 보좌 상태를 돌리지 않음, 컨텍스트 상세의 맨 위 숫자)은 c887cee에서 닫혀 있다: `test/e2e/assist.test.js`가 둘을 돌리고, 상세는 Claude Code의 퍼센트와 트랜스크립트의 수가 다르면 수를 싣지 않는다(`web/js/deck.js`의 `contextOf`) |
| W3(세 번째 물결) | 기준 481bf57에서 작업 탭과 작업 공간의 편집 패널(d812e17), 쓰는 페이지(9783bce). 기준 f62f747에서 관제 터미널의 살펴보기 창(532ade5), 표면들의 한 이야기를 지키는 정합성 하네스(20893d8). 통합은 합친 머리 3a8f0b8을 다섯 영역으로 | 2026-12-04 | 패키지마다 검증자와 보안 검토자(하네스는 검증자만), 수정 바퀴마다 확인 검증자. 통합은 영역마다 하나와 중간 이상 발견마다 반박자, 모두 19 | 패키지 60(높음 3, 중간 19, 낮음 38). 통합 46(높음 2, 중간 12, 낮음 32). 반박자는 14건 가운데 13건을 재현했고 높음 하나와 중간 다섯을 내렸다. 재현된 13건 가운데 10건은 이 물결의 회귀다 | 패키지는 작업 쪽 네 바퀴, 쓰는 쪽 세 바퀴, 둘째 무리는 패키지 안과 접합부를 한 바퀴씩 고쳤다. 통합은 세 수정 라운드로 고쳤다: 다섯 묶음(합쳐 bc2a6f1), G-A–G-E(81cba02), H-A–H-D(0ebdbfe, d68c43c, a958cdb, 76eb987). 셋째 라운드의 확인이 낸 회귀 둘과 413 문구는 리드가 32f4a40, d2940f0, fdeb167로 고쳤다. 반박된 한 건은 S23이 됐다. 남긴 것은 [알려진 한계](#알려진-한계)의 해당 영역, S22, D54, D58·S26, D37에 있다 |
| 최종 검증 | 기준 93441b8부터 d2940f0까지: W3 세 수정 라운드의 병합과 리드 커밋 전부 | 2026-12-05 | 셋(어느 diff에도 들지 않은 리드 커밋 여덟, 묶음과 라운드의 이음매, 문서)과 반박자 넷 | 6, 모두 낮음. 회귀는 수정 라운드의 발견 이름(`(D12)`, `(D2-1)`…)이 DECISIONS의 D12와 D2를 인용하는 것처럼 읽히는 것 하나다. 문서의 틀린 문장이 여섯 | fa7a3cf가 발견 이름을 바꿨고 틀린 문장은 모두 고쳤다. 나머지 낮음은 [관제 터미널](#관제-터미널), [작업과 작업 공간](#작업과-작업-공간), [화면](#화면)에 있다 |
| Node 22·26과 2.1.337 실측 뒤 | 기준 572c989(2차 병합)부터 0fe95a3까지: 지원 Node의 하한과 CI 행렬(a4b8a65), 2.1.337 실측의 기록(ae3a167). 실측의 로그·트랜스크립트·텔레메트리도 넘겼다 | 2026-12-05 | 하나 | 7, 모두 문서(중간 1, 낮음~중간 2, 낮음 4) | 4703cc8. 하한이 `engines`·doctor·CI 행렬·README에서 같은 숫자인지 보는 테스트를 더했다 |
| 실측 스크립트 뒤 | 기준 9675552부터 2e6e9c2까지: 실측 스크립트와 그 테스트, 스크립트로 돌린 첫 실행과 그 기록(D60). 실행의 보고서·로그·텔레메트리도 넘겼다 | 2026-12-05 | 셋(판정, 저장소의 규칙과 스크립트의 약속, 문서) | 29건, 겹친 것을 합쳐 21(높음 1, 중간 5, 낮음 15). 높음은 Claude Code가 권한 규칙에 없는 `rm`을 스스로도 거부해서, 게이트의 다섯 단계가 훅의 답이 무시돼도 통과한다는 것이다 | d95fd1d(판정이 그 호출 뒤의 `PermissionRequest`를 읽음, 비용은 세션마다 마지막 누계), 69e526e(75초 뒤의 거부). 문서는 D60과 GROUND-TRUTH §3·§6을 고쳤다 |
| 확인 검증 | 기준 2e6e9c2부터 1456d0a까지: d95fd1d, 69e526e와 그 기록. 2.1.337 실행의 기록도 넘겼다 | 2026-12-05 | 둘(판정, 문서) | 15(중간 2, 낮음 13). 코드의 중간은 거부하는 단계들이 그 호출에 `PermissionRequest`가 없다는 것만 봐서 훅이 결정 전에 호출을 놓아도 통과하는 것, 문서의 중간은 살아남은 변이가 없다고 적은 것이다 | 70ed492, 8cc5f91(그 호출의 배치가 결정 뒤에 끝났는지 읽음, 75초를 밀리초로 판정). 서브에이전트의 id를 아무도 보지 못한 요청은 [플랫폼과 테스트](#플랫폼과-테스트)에 한계로 있다 |
| 수정 확인 검증 | 기준 1456d0a부터 d4a6120까지: 70ed492, 8cc5f91과 그 기록. 이어서 그 처리(7fe224a..c73a779), CI 실패를 고친 3b3da33, 꼬리(bf551a1, 87fd30c, 01e0ec5, cd85142)를 다시 봤다 | 2026-12-05 | 하나. 처리는 둘(코드, 문서), 3b3da33은 하나, 꼬리는 하나(9291be4의 사본에서) | 8(중간 1, 낮음 7). 중간은 D60이 거부와 `ask`를 가르지 못하는 이유로 든 것이 사실이 아니라는 것이다. 다시 본 처리에서 낮음 6과 사소한 것 3, 3b3da33에서 중간 2와 낮음 3, 꼬리에서 낮음 4(회귀 없음) | 7fe224a(판정이 그 호출의 결과를 읽음), d9b76fe, 840ea0f, dca844b, 01e0ec5, bf551a1, 87fd30c와 그 뒤의 커밋. 남긴 것: `gateTrace`의 시각과 `tried`의 변이([플랫폼과 테스트](#플랫폼과-테스트)), 여러 호출이 든 배치([실제 Claude Code](#실제-claude-code)) |
| A1 | 기준 57f1ee5. 네 갈래: L1 훅과 판, L2 트랜스크립트 모델과 상태, L3 셸 분석, L4 코어 흐름. 이어서 통합(c39c8b6, f740af7, c83e6b8..cdcd322), 문서(f8fde06..7195c75), 문서 검증이 낸 코드 수정(d853946..89d683f, 67d5a29) | 2026-12-05 | 갈래마다 하나(첫 판을 기준과 함께), 통합 하나, 문서 하나, 수정 하나 | 갈래 26(높음 2, 중간 7, 낮음 17). 통합 7(낮음). 문서 16(높음 1, 중간 5, 낮음 10). 수정 7(중간 1, 낮음 6). 문서의 높음은 속도 제한으로 멈춘 세션이 어느 화면에도 그렇게 말해지지 않던 것이다 | 갈래마다 한 바퀴: L1 2ab6d64·54e0be5·66e5be7·c4e65e7, L2 71f66f4, L3 c478444·5f9085b·92a5f92·7c92506, L4 259128a·2706d07·4ead1a7과 잃은 일의 표시(14d938f, 37bb1d8, 298b77f, cdcd322). 깨운 종류를 읽는 쪽은 f740af7. 그 뒤 리드의 c39c8b6·55eb118·bc8490e·f8fde06, 1f5e29a, 3ee4ffc, f0787fe(d853946..89d683f), c3af581. 받아들인 것은 D61·D65의 대가와 [밖으로 나간 것](#밖으로-나간-것), [작업과 작업 공간](#작업과-작업-공간), [증거](#증거)에 있다 |
| A2 | 기준 851a94f. 갈래 L5가 store와 server를 지었다(첫 판 ba3c5ff..a7bedc1, 수정 d72481b..4e1573f). 합친 뒤 리드의 d1f1cc0..82db4f6, 문서 b8f365b와 그 수정 3e9c892 | 2026-12-05 | 둘(정합성·계약, 규모·성능), 확인 하나, 리드 수정 하나, 문서 하나, 문서 수정의 확인 하나 | 정합성 7(중간 3, 낮음 4), 규모 3(중간 1, 낮음–중간 1, 낮음 1). 확인 2(낮음). 리드 수정 5(낮음). 문서 10(중간 2, 낮음 8). 문서 수정의 확인 10(낮음) | d72481b, 7114b9a, c4126cf, 4e1573f, d1f1cc0, 3a8c014, 3e9c892와 그 확인을 고친 커밋. 받아들인 것: 계약과 다른 모양 셋(라벨, `meta.worktree`, 링크 없는 `meta`의 `prs`), `hookErrorsGrew`의 기준이 인덱스마다인 것, 흐름 탭의 CPU와 끝난 서브에이전트가 10초까지 늦게 보이는 것(D68의 대가), 둔 이야기의 메모리([ARCHITECTURE의 인덱스](ARCHITECTURE.md#인덱스)), 같은 밀리초의 두 상태 줄 보고([한눈과 상태 줄](#한눈과-상태-줄)) |
| B | 기준 0e24829. 함께 쓰는 말 B0(5b65a9a) 위의 두 갈래: L6 터미널(5b65a9a..7a03816), L7 페이지(5b65a9a..3177e23). 갈래마다 한 바퀴 고쳐 3284c20과 85b6000으로 합치고, 합친 머리 52c61e0에서 두 바퀴를 더 고쳤다(811b5b9, 1122a1a까지). 리드의 52c61e0..820a3e4 | 2026-12-05–06 | 첫 판마다 둘(L6 정합성·배치, L7 정합성·사용과 배치), 고친 판마다 하나, 셋째 바퀴 하나. B0에는 따로 없고, 네 검증자가 B0의 소스에 갈래의 테스트를 얹어 실패를 봤다 | 첫 판: L6 정합성 4(중간 1, 낮음 3), L6 배치 5(중간 2, 낮음 3), L7 정합성 6(중간 1, 낮음 5), L7 사용·배치 11(중간 4, 낮음 7). 첫 확인: L6 중간 1·낮음 4, L7 중간 3(모두 수정의 회귀)·낮음 4. 둘째 확인: 중간 1·낮음 6. 셋째 확인: 열린 낮음 2·새 낮음 2 | 갈래의 한 바퀴(L6 fd372f8..4783c85, L7 26ab98b..9d37a17), 둘째 바퀴(be10753..9fe7c6a, d751903..4c22a73), 셋째 바퀴(58a87e8, bbe9792, 911a80c, bd570e7, a526c82, 4b32c66, 1bcb058), 리드의 56e5ef9와 b40ada1. 정한 것은 D64의 보충, D69, D70에, 받아들인 것은 [화면](#화면)과 [한눈과 상태 줄](#한눈과-상태-줄)에 있다. 리드의 수정은 물결 E의 통합 검증이 읽었다. 기록 커밋 b43a4f6은 [아래](#독립-검증을-거치지-않은-커밋)에 있다 |
| B의 정합성 하네스 | 820a3e4 뒤. 첫 갈래 1bc9448·0c28a1a(6f2204c로 합침), 둘째 갈래 ec34b7d..888576b, 수정 50d2989..c8b6be5(c3784cb로 합침) | 2026-12-06 | 물결 B 문서의 검증자가 첫 갈래를 합친 트리에 변형 14개, 검증자 하나가 888576b를 6f2204c와 견줘 | 변형 넷이 어느 테스트에도 걸리지 않았다(픽스처나 읽는 화면이 없어서). 검증자 9(중간 3, 낮음 6) | 둘째 갈래가 넷을 닫았고 D46의 갈림 둘을 고쳤다. 수정이 문서 하나를 뺀 여덟을 닫았다. 물결 E의 통합 검증이 수정 갈래의 하네스와 테스트를 변형으로 읽었고, 같은 갈래가 바꾼 제품 코드(`story.js`, `flow.js`, `lines.js`, `deck.js`, `words.js`, `strings/page.js`, 관제 터미널의 세션 창)는 읽지 않았다. 하네스가 맞추지 않는 곳은 [검증과 CI](#검증과-ci)에 있다 |
| C | 기준 2f70a10. C1 쓸기(2f70a10..4ff82b4: 보좌 세션의 이름 하나, 쓰이지 않는 문구 키·스타일 규칙과 그것을 잡는 검사, 다른 모듈이 쓰지 않는 내보내기), C2 밀도(2f70a10..99a9e7c: 끝난 덱의 보고를 한 번). 수정은 8192b97과 71ac0b8까지, f566f37과 04bbe06으로 합쳤다. 리드의 fe53ed0..930f513 | 2026-12-06 | 갈래마다 하나 | C1 7(낮음). C2 9(높음 1, 중간 2, 낮음 6). 높음은 보고를 카드의 두 줄에만 두자 두 줄을 넘는 보고의 끝이 첫 화면 어디에도 없게 된 것이다 | C1 817b2a5, 168330d, fc4b233, ab52571, 8192b97. C2 2b38e62, 71ac0b8(D72). 리드 fe53ed0, 4121ff9, cd16ae6, 930f513, 8e8d713. 남긴 것: [화면](#화면)의 홀로 선 CR. 수정과 리드의 커밋은 물결 E의 통합 검증이 읽었다 |
| D | 기준 c887cee. 문서 작성 5cc05cc..fda7e1c와 이어받은 4b0b2c4·08976e3: README(빠른 시작, 스크린샷, 샘플을 견주는 테스트), CHARTER, ARCHITECTURE, GROUND-TRUTH, DECISIONS(D31·D47의 대가, D73, D74), 이 문서, SEEDS(S32–S36). 수정 2aa042b..d441c8f를 c659dcb로 합쳤다 | 2026-12-06 | 문서만 읽고 과제 여덟 개를 해 본 독자 하나, 08976e3을 c887cee와 견준 검증자 하나 | 검증자 13(중간 2, 낮음 11). 중간은 README 샘플 테스트가 실행 시간에 따라 느는 기다림을 가리지 않은 것, 접힌 라운드 표가 확인하지 못한 것 다섯을 잃은 것이다. 독자는 문서 사이의 어긋남 4, 모호함 6, 빠진 것 7을 적었다 | 수정이 검증 발견 11, 어긋남 4, 모호함 2를 닫았다. 비공개 취약점 신고가 꺼져 있는 것(D74의 대가)은 저장소 소유자의 결정으로 남았고, 규모와 시간 절을 옮긴 것은 바꿀 것이 없었다. 독자의 나머지 모호함 넷과 빠진 것 다섯은 문서가 이미 답하거나(Windows Terminal에서만 켜지는 탭 진행 표시, 두 "본 때"의 기준, 보고의 꼬리표와 단추, 보고를 키보드로 끝까지 펼치는 길(상태 줄의 턴이 포커스를 받는 단추다), 접두어 목록이 있는 파일, 웹의 클라우드 세션이 README의 클라우드 컨테이너 절에 드는지), 제품에 없는 것(페이지의 함대 전체 합계)이나 재지 않은 것(설치 뒤 다시 시작해야 하는지), 사소한 문구(브리핑 처리 목록의 제목)를 묻는다고 보고 바꾸지 않았다. 빠진 것 가운데 PATH 설치는 리드가 8bcb274에서 고쳤고, 클라우드 세션에 플러그인을 들이는 길은 같은 커밋이 문서 등급으로 적었다. 수정과 리드의 커밋은 물결 E의 통합 검증이 읽었다 |
| E | 기준은 커밋마다 그 부모. 어느 검증자도 읽지 않았던 3차 커밋(물결 B·C의 리드 수정과 수정 갈래, 물결 D의 수정과 그 뒤 리드의 커밋, 판을 0.3.0으로 올린 9d5c6a3까지. 기록 커밋 b43a4f6, aaae7e2, dba09c4, 2f70a10, 9ab6d5a, c887cee는 빼고)을 네 관점으로: 터미널·CLI·출시 도구, 페이지, 하네스·E2E·CI, 기록과 근거. 이어서 9d5c6a3에서 가른 수정 세 갈래(페이지 0cb3fbf, 도구 9a2a2b6, 하네스 999cc97. bdf1d7d, 50ee911, bee8e39로 합쳤다). 출시 전에 c1db2f2와 bee8e39..a1b833b(리드의 후속과 기록)를 다시, 그 뒤의 리드 커밋을 세 번 더(484da73부터 f8c3ee9까지, faceabc부터 1d6adaf까지, be16b54부터 0054d5c까지) | 2026-12-06 | 관점마다 하나와 중간 이상 발견마다 반박자 하나(다섯). 갈래마다 확인 검증자 하나. 출시 전 검증과 세 확인 검증은 두 관점(코드, 기록)과 중간 이상 발견마다 반박자 하나(셋, 없음, 하나, 없음) | 통합 35(중간 5, 낮음 30). 반박자는 다섯을 모두 재현했고 둘을 낮음으로 내렸다. 남은 중간 셋은 훅 닫힘의 기록 없이 판이 0.3.0으로 오른 것과 기록의 틀린 문장 둘(Node 22 시기의 연속 통과 수, Windows E2E가 단언한다고 적은 것)이다. 검증자들이 회귀로 표시한 것은 35 가운데 22(중간 넷)이고, 그 가운데 제품 동작에서 사람에게 보이는 것은 fe53ed0에서 끝난 턴이 신호를 말할 때 덱에서 보고로 가는 단추가 없어진 것, 930f513에서 1024 영어의 셸 메뉴가 PowerShell의 판을 잘라 낸 것, 56e5ef9에서 `${HOME}`으로 시작하는 `--then` 경로를 doctor가 없어졌다고 알리지 않게 된 것이다. 갈래의 확인 14(중간 1, 낮음 13). 중간은 영어 첫 화면 테스트가 1920의 덱 3과 5를 약 5.6 px 여유로만 짧지 않다고 요구한 것이다(CI 러너에서는 실제로 짧았다). 출시 전 검증 24(코드 11: 중간 1, 낮음 10. 기록 13: 중간 2, 낮음 11). 반박자는 셋을 모두 재현했고 하나(경계 덱의 허용이 첫 턴 줄 검사까지 면제한 것)를 낮음으로 내렸다. 기록의 중간 둘은 D21의 가짜 기계 수(경우의 수와 출처)와 이 행의 회귀 수다. 첫 확인 17, 모두 낮음(코드 8, 기록 9). 검증자들이 회귀로 표시한 것은 아홉(코드 셋, 기록 여섯)이고, 코드의 동작에 닿는 것은 넷이다: E2E 가드가 `node_modules/./playwright`를 놓침, 닫힘이 정규식의 글과 타입만 가져오는 줄을 실패로 읽음, 줄임표가 이름을 이음, `.cjs`의 `require('node:module')`이 통과함. 둘째 확인 23(코드 13, 기록 10). 중간은 기록 하나로 반박자가 재현했다: 첫 확인의 회귀를 넷으로만 적은 것. 회귀로 표시한 것은 열넷(코드 일곱, 기록 일곱)이고, 코드의 것은 닫힘이 CommonJS와 TypeScript를 읽으려고 둔 예외 규칙(구조 분해한 `require`가 통과, 세미콜론 없는 타입 선언이 다음 불러오기를 가림, ES 모듈의 문자열 `'require'`가 실패), 정규식을 빼고 읽어 나눗셈 속의 `import(`가 숨은 것, E2E 가드가 `./playwright`를 패키지로, 이름이 browserType인 변수를 브라우저로 읽은 것이다. 셋째 확인 11, 모두 낮음(코드 6, 기록 5). 회귀로 표시한 것은 열(코드 여섯, 기록 넷)이고, 코드의 것은 닫힘이 템플릿으로 이름 댄 로더를 놓치고 정규식에 든 불러오기 낱말과 주석이 이름 댄 문서를 실패로 읽은 것, E2E 가드를 좁혀 구조 분해한 BrowserType, 평범한 글자 하나가 아닌 실행기의 키, 문자열 속 `import type {` 뒤의 불러오기, `import types from`을 놓친 것이다 | 통합 검증의 기록 발견은 c1db2f2와 a1b833b가, 코드 발견은 갈래가 닫았다(페이지 6항목, 도구 12항목, 하네스 6항목). 판의 기록은 출시 커밋에서 쓰기로 했다(D62). 갈래 확인의 발견은 리드의 50f52bc, 5522a99, 90ae58f, 89d6e30, 70a39b1, edb1a3c와 a1b833b가, 출시 전 검증의 발견은 91368d6, e3d8846, 20d636f, aefa6c0, 1cc17c7과 f8c3ee9가, 첫 확인의 발견은 faceabc, 4c16d8a, 933162c, 161852f와 1d6adaf가, 둘째 확인의 발견은 be16b54(닫힘이 ES 모듈만 받는다, D62의 보충), 9f53092, 87488fa와 0054d5c가, 셋째 확인의 발견은 bab28c6(닫힘이 따라가는 것과 판정하는 것을 한 읽기로), bcd9db6(E2E 가드는 읽기가 의심스러우면 실패한다)과 그 기록 커밋이 닫았다([아래](#독립-검증을-거치지-않은-커밋)). 그 마지막 수정과 기록, 출시 커밋은 독립 검증을 거치지 않았다. 소스를 정규식으로 읽는 두 검사는 확인마다 새 모서리 사례가 나와, 넷째 확인을 돌리는 대신 리드의 테스트와 셋째 확인의 공격 하네스를 고치기 전과 뒤에 돌려 끝냈다. 받아들인 것: `growth()`의 두 번째 보기가 잘게 바쁜 기계에서 제곱을 통과시키기도 하는 것(D21의 대가), 캐시 파일이 프로그램 자신인 다른 프로그램의 `--then`, 훅 닫힘이 실행 중에 조각을 이어 짓는 불러오기와 진입점에서 훅보다 먼저 둔 동적 불러오기를 보지 못하는 것([ARCHITECTURE의 자기 관찰](ARCHITECTURE.md#자기-관찰-p9)) |
| dj 결 A | 기준 2bd57ed. K0·K1(dj 재료를 들이는 `scripts/dj-sync.js`, 모시 테마, 덧씌운 팔레트의 대비 시험, 사용자 변수 이름 고정, 강제 색, D77)과 K2(터미널 색의 뜻, 꼬리표 색, 주의 1단계, 탭 진행 표시, D78). 두 갈래를 따로 | 2026-12-07 | 갈래마다 맥락을 받지 않은 검토자 하나. 바꾼 것을 되돌려 시험이 실패하는지 보았다 | K0·K1: 중간 1(dj-sync가 `web/cast`나 `web/dj`의 심볼릭 링크를 따라가 관제탑 밖의 파일을 지웠다, 재현), 낮음 3(README가 테마·얼굴 여부를 SOURCE.json과 다르게 적어도 시험이 모름, 문서 초안의 수치·서술, 해시 설명), 자잘 3. K2: 낮음 3(관제 터미널의 자리 비움 요약이 ⚑·◆를 무색으로 씀, 1단계 경고 줄의 색을 지키는 시험이 없음, 문서 초안), 자잘 1 | 9a13945: 링크를 따라가지 않고 쓰기 전에 거절(시험: 링크 셋 × 얼굴 있고 없이), README와 SOURCE.json의 테마·얼굴 대조, `awayRows`, 1단계 시험. 문서 초안의 어긋남은 문서를 적을 때 고쳤다. 그 고침(9a13945)과 문서(6722035)는 다른 검증자가 다시 읽었다: 중간 1(상태 줄을 플러그인의 복사본이 그린다는 문장이 거짓, 실행으로 보임), 낮음 6(하드 링크와 체크아웃 쪽 링크를 따라감, SOURCE.json의 낡은 해시 설명, 링크 시험이 고침의 일부만 붙듦, README 표의 테마 이름, GUIDE 색 표 두 줄, 문서 사이에 겹친 수치). cd3f248가 닫았다 |
| dj 결 B | 기준 ac61c3d. K3(사람이 쓰는 폭의 랙, D79), K4a(사람의 순간, D80), K4b(승인 카드와 탭의 아이콘, D81 · D82). 세 갈래를 따로, 그 뒤 합친 가지를 | 2026-12-07 | 갈래마다 맥락을 받지 않은 검토자 하나와, 고친 뒤 좁은 확인 검토 하나. 바꾼 것을 되돌려 시험이 실패하는지 보았다. 합친 가지(8db9c5d)는 코드 · 문서 · 화면 앞의 사람, 세 렌즈의 검증자가 따로 읽었고, 그 고침은 두 렌즈의 확인 검토가 다시 읽었다 | K3: 높음 1(넓힌 랙이 덱의 첫 턴 줄을 67px까지 내림, 재현), 중간 1(문서의 물러나는 차례가 CSS와 다름), 낮음 3. 확인 검토에서 중간 1(나이 표시가 두 자리가 되면 긴 이름이 잘리고 스트립이 높아짐, 시계만으로). K4a: 중간 2(한 세션의 스냅샷이 함대의 since를 말함, `directives.onStop`이 꺼져도 턴 끝 지시가 간다고 말함), 낮음 4, 문서 1, 자잘 1. 확인 검토에서 문서 낮음 2. K4b: 중간 1(빈 북극성이 좁은 폭에서 카드를 18px 키움), 낮음 3. 확인 검토에서 낮음 2와 앞부터 있던 결함 1(덱의 북극성이 숨은 문자를 그대로 그림). 합친 가지: 코드 낮음 3(지금 줄이 빈 세션에서 나이가 제목에 겹침, 회귀. 시험 빈틈 둘), 문서 중간 1(검토 항목 번호가 SEEDS 번호와 겹침)과 낮음 6, 사람 중간 2(1200–1280px 영어의 한 줄 승인 카드에서 북극성 글 0자, 나이가 지금 줄을 줄임)와 낮음 4(화면 읽는 법의 빈 곳, 토큰을 바꾼 뒤 "다시 시작됨", 1024px 영어 계정 띠의 조각, 390px 범례). 그 고침의 확인 검토에서 문서 낮음 1(나이의 자리를 옛 꼴로 말하는 한계 줄)과 자잘들 | K3: d771fc0 · 5e89fbb · 2bdcfe4(랙 폭을 되돌리고 연료 막대를 밑변으로), 2acf0cb · 1110bcc · 10a9141 · 98ae2b6(나이를 지금 줄 끝으로, 다섯 나이로 잼). K4a: 21f45c0 · d2251aa · 41a1314 · 28667be · 86c96d5, 8f22b01(문서). K4b: 34223cb · 5f402e8 · abf8667, 6693a37(덱의 북극성, 여백 시험, D81). 합친 가지: c0fc48b부터 9cafddc까지(나이는 지금 줄 끝에 제 폭으로, 빈 지금 줄, 한 줄 카드의 짧은 출처와 줄 전체의 title, 화면 읽는 법, 잠긴 화면의 말, 계정 띠를 묶음째, 범례, 시험 셋, 번호, 문서)와 e14b8ca(확인 검토의 문서 지적). 남긴 것: 1200px 영어의 한 줄 카드와 390px 카드에서 북극성 글이 보이지 않는 것(위의 한계 표, title은 줄 어디서나 닿는다), 계정 띠가 틈의 폭 때문에 몇 px 일찍 묶음을 덜어 내는 것 |
| 옆 세션의 발견 | 기준 4647ab0. 옆의 독립 세션이 0.3.0을 분석해 적은 발견 F1–F6과 문서 어긋남(#13). 발견마다 따로 | 2026-12-07 | 발견마다 맥락을 받지 않은 재현자가 지금의 트리에서 재현하거나 반박했다. 고침은 독립 검토와 좁은 확인 검토 셋을 거쳤고, main에 합친 뒤 코드와 문서 두 렌즈의 검증자가 다시 읽었다 | 재현: 진짜 6(F1 중: 거부돼 돌지 않은 명령이 증거에 듦. 관제탑 자기 게이트의 거부도 없던 실패를 만듦), 부분 1(F4: 보류는 정한 대가). 확인 검토에서 고침이 만든 회귀 1(pass와 꺼진 게이트의 꼬리말 말이 길어 관제 터미널의 함대 줄이 기다리는 세션의 이름을 잃음)과 낮음들(비켜선 요청을 "터미널로"라고 말하는 화면, 7일로 묶은 풀림, README의 판 번호). 합친 뒤 문서 중 1(README가 가리키는 이 절이 0.3.0의 훅만 말함)과 낮음 · 자잘, 코드 낮음 1(`--setup`과 함께 친 틀린 옵션을 settings.json 탓으로 말함). dj 계약의 어휘 한 칸(`drift`)이 어긋남 | 7388fea까지 F1–F6과 문서, 901db80(비켜선 요청의 말), d0537bb(덱의 "거부됨"), 5a1bd4c와 5580926(풀림 시각 7일, 그다음 31일), 49491df와 fb6efb6(꼬리말 말과 그 폭), 시험 8e70dfb, 문서 fd2be87, 0a1fa4e · 0ee0505(문서, 사용 오류의 길). dj 어휘는 dj-assets 쪽 PR이 맞춘다. 남긴 것: 지시 예산의 틀 몫(`STAR_FRAME`)을 지키는 시험 |
| dj 결 C | PR의 바탕 1d71a73. K5 세션 얼굴(D83), README 최종형(#10의 제안 검토), 출시 0.4.0. K5 검토는 35fbaf0..d0c9d01, D11 세 렌즈는 e6950ac..1326692, 재확인은 1326692..50e04d7을 읽었다 | 2026-12-07 | 구현 뒤 맥락을 받지 않은 검토자와 확인 검토. 합친 가지를 코드 · 문서 · 화면 앞의 사람, 세 렌즈의 검증자가 읽었고(D11), 그 고침을 두 렌즈의 확인 검토가 다시 읽었다. README 하나만 준 새 독자 시험 | K5 검토: 높음 1(스트립 얼굴이 이름 줄을 먹어 이름이 둘째 줄로 넘음), 중간 1(덱 머리가 561–980px에서 높아짐), 낮음들. 합친 가지: 문서 중 3(덱 머리 얼굴이 느슨한 권한 모드의 빨간 표지를 밀어냄, 지우기가 `--then`으로 감싼 상태 줄을 잃게 함, 이 절이 0.3.0을 말함), 사람 낮음(얼굴이 도착할 때 글이 30px 출렁임, 스위치가 덜 보임), 코드 낮음(깨진 그림 아이콘, 보이지 않는 폭의 그림 내려받기, 그림 경로 검사의 시험 빈틈). 독자 시험: 게이트의 한계와 정책 파일이 보안 절에 없음, 명령 표기, 포트 | 4a93149 · 1a9ad2f(얼굴의 자리), 16f7961 · b2ab30c(덱의 상태, 빈 제목), e19670e(표지를 맨 앞, 스위치가 자리를 정함, 깨진 그림 · 늦은 그림, 경로 시험), 50e04d7 · 1451439 · 258b5a8(문서와 README), 이 출시 커밋(이 절). 남긴 것: 덱 머리 사실 줄이 넘칠 때 끝의 사실이 30px까지 더 잘림(사실은 모두 세션 정보에 있다) |
| Windows 파일 ID | 기준 258b5a8. a9f3c86(파일 ID를 온전한 수로 견줌), 그 검증이 낸 806c443, 806c443의 검증이 낸 4371b62와 이 출시 커밋 | 2026-12-07 | a9f3c86에 맥락을 받지 않은 검증자 하나: 새 테스트를 옛 코드에 얹어 실패하는지, ID 흉내를 끄면 통과하는지 보았다. 806c443에 코드 렌즈 하나와 중간 이상 발견마다 반박자(없었다). 4371b62와 이 기록의 첫 판은 출시 전 확인이, 4a5fd32와 이 기록의 둘째 판은 확인 검토가 읽었다(아래 두 행) | a9f3c86: 중간 1(수로 담기지 않는 ID를 다시 묻는 사이에 파일이 사라지면 알던 ID를 잃고 다음 교체를 놓침, 재현), 낮음 4(진단 줄이 겹칠 때만 찍혀 러너의 ID 크기가 남지 않음, ReFS의 모든 비트가 1인 ID, 문서의 자리와 재지 않은 "흔히", ID가 넓은 볼륨에서 이어 읽기의 stat 두 번). 806c443: 낮음 3(진단의 "한 수"를 음수 bigint로 셈, 데스크 다시 읽기의 절에서 온전한 ID가 빠짐, 이 기록이 아직 없음)과 자잘 2(순번을 재사용 횟수로 부름, 도우미 주석의 간격) | 806c443(경쟁, 진단 줄, 문서의 자리), 4371b62(806c443의 낮음과 자잘), 이 출시 커밋(이 기록과 [CI가 잡은 결함](#ci가-잡은-결함), 플랫폼과 작업 공간의 한계). 남긴 것: ReFS의 모든 비트가 1인 ID([이어 읽기](ARCHITECTURE.md#인덱스)와 [작업과 작업 공간](#작업과-작업-공간)), ID가 넓은 볼륨에서 이어 읽기가 stat을 두 번 하는 것(검증자가 Linux에서 잰 37 µs가 76 µs) |
| 출시 전 확인 | 4371b62와 커밋하기 전의 출시 diff의 첫 판(이 문서, 훅 닫힘의 기록. 그 뒤 이 기록의 대부분을 다시 썼다), 그리고 어느 검증자의 diff에도 들지 않았던 1451439와 258b5a8(기준 50e04d7) | 2026-12-07 | 검증자 넷: 코드와 기록(4371b62와 출시 diff), 문서와 README의 새 독자(1451439와 258b5a8). 중간 이상 발견마다 반박자 하나(다섯) | 기록: 중간 2(`main` 1d71a73의 push 실행이 windows E2E로 실패한 것이 어디에도 없음, 1451439와 258b5a8을 읽은 검증자가 없음), 낮음 4(항목 1이 빠뜨린 0.3.0의 훅 변경, 옆 세션 행이 문서 커밋을 고침으로 적음, ARCHITECTURE의 사실을 되풀이함, 0.4.0으로 고쳐 쓰지 않은 절), 자잘 4. 코드: 낮음 1, 자잘 2(진단이 맨 위 비트가 선 ID를 음수로 찍음, "2^53을 넘는다"의 경계). 문서 렌즈: 중간 1(README가 정책 파일의 변경 알림을 실제보다 넓게 말함. 관제탑이 꺼져 있던 동안 바뀐 것은 알리지 않고, 바뀐 정책은 확인 전에도 다음 훅부터 적용된다), 낮음 4, 자잘 4. 새 독자 렌즈: 같은 중간 1과 중간 1(README가 가리키는 비공개 취약점 신고가 꺼져 있음, 그 전부터), 낮음 5, 자잘 2. 두 렌즈가 함께 짚은 것이 넷이다. 반박자 다섯은 모두 재현했고, 그 가운데 하나는 README 정책 문장을 낮음으로 봤다 | 4a5fd32(E2E의 정리 차례와 `passOn`, 진단의 부호, "2^53 이상"), 1ab08fd(README의 정책 알림과 신고의 길, 명령 표기, GUIDE의 지우기와 얼굴, D83, D74의 보충), 이 출시 커밋(기록의 나머지). 남긴 것: 비공개 취약점 신고를 켜는 것은 저장소 소유자의 설정이다 |
| 확인 검토 | 4a5fd32(기준 4371b62), 1ab08fd(기준 4a5fd32), 커밋하기 전의 출시 diff의 둘째 판(기준 1ab08fd) | 2026-12-07 | 검증자 둘(하네스, 기록)과 중간 이상 발견마다 반박자 하나(둘) | 하네스: 중간 1(`passOn`이 관제탑이 없을 때만이 아니라 살아 있는 관제탑에 대한 `route.fetch()`의 실패도 놓아 줌. 반박자는 그렇게 되는 것을 재현했지만 낮음으로 봤다: 좁혀 잡으면 고친 정리 경쟁이 돌아오고, 페이지의 문제를 단언하는 시험은 그 실패를 여전히 잡는다), 낮음 2(페이지가 닫힌 뒤의 본문 읽기, 긴 TMPDIR에서 소켓 없이 도는 작업 공간 픽스처. 뒤의 것은 그 전부터), 자잘 2. 기록: 중간 1(이 기록이 출시 전 확인 뒤에 쓴 것까지 그 확인이 읽었다고 적음. 반박자가 시각과 diff로 재현), 낮음 5(README가 실측한 명령을 대화형으로 적음, 큰 파일 ID의 눈금 문장, Windows의 `ctimeNs`를 확인한 것처럼 적음, 푸시하지 않은 dj 가지, D83의 1920px), 자잘 4 | 0b77db7(`passOn`의 설명, band의 본문 읽기, 소켓 픽스처, README · GUIDE · ARCHITECTURE의 정책 알림과 설치 길, D83), 이 출시 커밋(이 기록의 범위와 문장). dj 가지는 푸시했다. 남긴 것: `passOn`이 살아 있는 관제탑의 끊김도 놓아 주는 것(설명에 적었다) |

#### 독립 검증을 거치지 않은 커밋

위 범위들의 사이나 뒤에 들어가 어느 검증자의 diff에도 들지 않은 커밋이다. 0.5.0의 줄은 리드의 기록에 그 커밋을 읽은 검증자가 없는 것이다.

| 커밋 | 바꾼 것 | 다른 확인 |
|---|---|---|
| 1fd1579, 1aed133(0.6.0 가지) | ARCHITECTURE · DECISIONS · GUIDE · VERIFICATION을 8fc8ce4의 코드와 그 재검토에 맞춘 것. 그 앞의 0.6.0 고침은 코드 머리 8fc8ce4까지 저마다 재검토를 거쳤고, 문서 177bb53은 검토를 거쳤다([0.6.0 칸과 결정 일지](#060-칸과-결정-일지)) | 두 커밋의 트리에서 `check.js` 전체. 1fd1579의 자리에서는 CI가 돌지 않았고, 1aed133의 실행은 Windows 여섯 잡이 모두 통과했다([50809210302](https://github.com/d-j-lee/centaur-tower/actions/runs/50809210302)) |
| 77b0fe5, 500924d와 이 행을 더한 커밋(26f2dd8 위) | 출시 전 확인의 지적을 고친 것: doctor가 centaur의 `--then`이 부른 파일만 사라지면 그 몫만 어둡다고 말함, 쉼의 시계와 색인의 셈을 잇는 시험, Defender를 읽지 못하면 그렇게 적음(77b0fe5), 이 문서(500924d), 0.5.3 노트를 사실 대조한 검증자가 짚은 README의 올리기 문단: 0.5.1에서도 같은 네 단계와 판을 고정한 설치의 옮기기(이 행을 더한 커밋) | 77b0fe5의 check · E2E · 그림, 고치기 전에 붉은 시험과 두 변이, 이 행을 더한 커밋의 check, PR #22의 CI |
| 0.5.2의 마지막 커밋(c21c849 위) | VERIFICATION: c21c849의 기록 렌즈가 짚은 여덟 곳 | check, PR #21의 CI |
| d437fee, 60c66f0 | 문자 묶음을 조각으로 나눔(D51), `growth()`가 두 크기를 번갈아 잼(D21) | 단위 테스트(조각 크기마다 통째로 나눈 결과와 같은지, `growth` 자신은 가짜 시계로), 그 뒤의 CI([CI](#ci)) |
| 3149560, d3e8e2a, 99272d4 | `/api/health`의 보좌 상태, 행이 세는 검사 뒤 변경과 실패한 서브에이전트, 페이지의 API 클라이언트 | 단위 테스트와 E2E, 99272d4의 CI 열 잡 |
| 33f9e50 | H2 테스트가 쉬는 보드를 재고 움직인 부분을 이름 댐 | CI 열 잡, 첫 시도 |
| c403785, f342aba | DECISIONS, SEEDS | — |
| e51b84c, 001d837 | 감사 스크립트([감사](#감사)) | e51b84c: 작업자와 따로 띄운 확인자가 같은 판정을 냈다. 001d837: 풀어 둔 f342aba에 대고 돌렸다고 적혀 있다 |
| fa7a3cf와 이 문서를 채운 커밋 둘 | 수정 라운드의 발견 이름(테스트 제목과 주석), ARCHITECTURE의 `stop()` 문장, 이 문서 | 전체 검사, 감사 54개, CI([마지막 결과](#마지막-결과)) |
| 4703cc8과 그 뒤 이 문서의 커밋 | 위 검증의 발견 일곱을 고친 것과 하한이 같은 숫자인지 보는 테스트, 이 문서의 CI 기록 | 전체 검사, CI([마지막 결과](#마지막-결과)) |
| 67d5a29, 15e65c2, c3af581 | 결정 장부의 푸시와 PR의 말(`outboundWords`): 페이지의 장부와 관제 터미널의 `d` 창. 답 아래 사실 줄을 사실 사이에서만 접음(15e65c2, `packFacts`). 수정의 검증이 찾은 다섯(장부의 표지, URL 권한, `--m`, `NaN` 시각, Windows 캐시 뿌리, c3af581) | 그 커밋이 더한 단위 테스트(`words.test.js`, `overlays.test.js`), 문서만 바꾼 그 위의 트리에서 `check.js` 전체(Node 22.23.5, 단위 1,767개 가운데 1,766 통과, 1 건너뜀, 2026-12-05), CI([실행 47562328021](https://github.com/d-j-lee/centaur-tower/actions/runs/47562328021)): 여덟 잡 통과. Windows `check`(Node 26)는 `brief-cli.test.js`의 한 테스트(`centaur brief` prints a Thai or Arabic answer …)가 실패했다. 답의 사실 줄이 "보낸 이:"와 "terminal" 사이에서 접혀 테스트가 찾는 글이 한 줄에 없었다. 그 테스트와 `src/cli/brief.js`는 같은 잡이 통과한 c0c4b71의 것과 같다. 사실 줄은 아무 공백에서나 접혔고, 접히는 자리는 걸린 시간의 말에 따라 옮겨졌다: 가짜 실행이 1초 안에 끝난 곳에서는 "1초 미만", 1초를 넘긴 그 Windows 러너에서는 "1초"였다. 15e65c2가 사실 사이에서만 접게 했다. 폭 20–90칸마다 사실이 온전한지 보는 테스트가 고치기 전에 21칸에서 실패했다. Windows E2E는 그 가지에 뒤 커밋이 올라와 취소됐다 |
| 3ee4ffc, ac7c314, c0c4b71과 이 행을 더한 커밋 | A1 문서 검증의 문서 발견(3ee4ffc), Windows E2E 뒤에 소켓 표를 찍는 CI 단계와 그 기록(ac7c314, c0c4b71), 문서를 67d5a29의 코드에 맞춘 것(이 행의 커밋) | `check.js --no-tests`(상대 링크와 `#절` 앵커). CI: 3ee4ffc는 Windows E2E의 `ERR_NO_BUFFER_SPACE`로 실패([흔들린 테스트](#흔들린-테스트)), ac7c314([47560834433](https://github.com/d-j-lee/centaur-tower/actions/runs/47560834433))와 c0c4b71([47561449990](https://github.com/d-j-lee/centaur-tower/actions/runs/47561449990))은 통과. 이 행의 커밋은 푸시하지 않아 CI가 돌지 않았다 |
| 3e9c892의 확인 검증을 고친 커밋(이 행을 더한 커밋) | D38·D68의 무게와 상한, 측정표의 커밋과 잰 쪽, ARCHITECTURE의 문장들, 코드와 테스트 주석의 항목 번호 | `check.js` 전체(Node 22.23.5, 단위 1,806개 가운데 1,805 통과, 1 건너뜀, 2026-12-05) |
| 물결 B의 기록을 적은 커밋(b43a4f6) | README, ARCHITECTURE, DECISIONS의 D69·D70과 보충, GROUND-TRUTH의 한 줄, SEEDS의 S29–S31, 이 문서 | `check.js --no-tests`(상대 링크와 `#절` 앵커). 이 커밋은 독립 검증을 거치지 않았다 |
| aaae7e2, dba09c4와 이 행을 고친 커밋 | 그 기록, B의 정합성 하네스의 기록, README·ARCHITECTURE·DECISIONS(D70의 보충)의 바뀐 말, dba09c4의 CI 기록 | `check.js --no-tests`. aaae7e2([47612224375](https://github.com/d-j-lee/centaur-tower/actions/runs/47612224375))와 dba09c4([47619792685](https://github.com/d-j-lee/centaur-tower/actions/runs/47619792685))의 CI는 열 잡이 첫 시도에 통과했다 |
| 물결 C의 기록을 적은 커밋(9ab6d5a) | README, ARCHITECTURE, DECISIONS의 D48·D70 보충과 D72, 이 문서 | `check.js --no-tests`. CI([47633126582](https://github.com/d-j-lee/centaur-tower/actions/runs/47633126582))는 E2E 둘이 실패했다([CI가 잡은 결함](#ci가-잡은-결함)) |
| c887cee | 긴 세션의 흐름 탭 CPU([C](#c))와 D68의 대가 | `check.js --no-tests`. CI([47633967398](https://github.com/d-j-lee/centaur-tower/actions/runs/47633967398))는 9ab6d5a와 같은 E2E 둘이 실패했다 |
| bab28c6, bcd9db6과 그 기록 커밋, 출시 커밋 | 셋째 확인 검증의 발견: 훅 닫힘이 따라가는 것과 판정하는 것을 한 읽기(`readModule`)로 하고 템플릿으로 이름 댄 로더와 줄 이음을 보며, 정규식 안에서는 따옴표 친 인자를 받은 `import(`만 봄. E2E 가드가 읽기가 의심스러우면 실패하고(BrowserType의 어떤 이름, 실행기의 어떤 계산된 키, 정규식도 코드로), 알려진 세 낱말(`versions.chromium[0]`, 문자열 `'_parent'`와 `'Playwright'`)만 통과시킴. 기록: 셋째 확인의 수, D71, ARCHITECTURE의 닫힘. 출시 커밋: 0.3.0의 훅 닫힘 기록, 마지막 결과 | 리드가 먼저 실패하는 테스트를 보고 고쳤고, 셋째 확인의 공격 하네스를 고치기 전과 뒤에 돌렸다. 이 커밋들은 독립 검증을 거치지 않았다 |
| 0b77db7과 0.4.0의 출시 커밋 | 확인 검토가 짚은 것을 고친 것(`passOn`의 설명, band의 본문 읽기, 작업 공간의 소켓 픽스처, README · GUIDE · ARCHITECTURE · D83의 문장)과 이 기록의 셋째 판, 0.4.0의 훅 닫힘 기록 | `check.js` 전체(Node 22.23.5, 단위 2,079개 가운데 2,078 통과, 1 건너뜀), 긴 TMPDIR에서 작업 공간 테스트 38/38, band·browser E2E 22/22, 그리고 출시 커밋의 CI. 이 두 커밋은 독립 검증을 거치지 않았다 |
| 487a23c, 54d8dcf, 3697c4d | 판을 0.5.0으로 올림(훅 닫힘은 출시 커밋에서 기록), W0의 리드 후속(정책 문제 문장의 무한대, 관제탑이 떠 있을 때의 디스패치 시험, GUIDE 정책 절), 목록 뒤 읽기 전에 사라진 레지스트리 항목을 끝난 세션으로 읽음. W1의 패키지는 3697c4d를 기준으로 냈다 | 그 위에서 돈 W1의 검사와 CI |
| 1a0aa60, 15e2251 | 답 코어가 cmd의 스크립트를 읽지 않고 늘 터미널에 둠(P4a 두 바퀴 뒤 리드가 고른 하나), 얼굴의 주석 한 줄 | 그 위에서 돈 W1의 검사와 15e2251의 CI(열 잡 첫 시도 통과, [49084578338](https://github.com/d-j-lee/centaur-tower/actions/runs/49084578338)) |
| 899bfde, 5838951 | 자동 이어 감 연결 시험의 날짜(시험만), 읽기 전용 관제 터미널이 관제탑의 한눈에서 멈춤을 읽음 | 그 위에서 돈 W2 고침 묶음의 검사 |
| 7d60378 | 답 텔레메트리 시험의 비밀 낱말이 요청 id의 무작위 꼬리에 우연히 들지 않게(시험만, CI b854997의 실패) | W3 고침 묶음의 기준. 그 위의 검사와 CI |
| 3ff1808, b403192 | 보내는 중에 빠진 카드의 실패를 이미 아는 기록으로 바로 말하고 그 시험을 결정적으로(T1·T2), 입력의 깊이를 플랫폼의 스택이 아니라 수로 정함(`MAX_DEPTH`, Windows CI가 잡은 Node 22·26의 갈림) | 리드가 고치기 전에 붉은 시험과 변이를 봤다. b403192의 CI는 열 잡이 첫 시도에 통과했다([49192371313](https://github.com/d-j-lee/centaur-tower/actions/runs/49192371313)) |
| 4b5d11a | doctor의 깨우기 꺼짐 비교 시험이 두 실행의 임시 디렉터리를 제 철자대로 지움(시험만) | Linux에서 TMPDIR을 /dev/shm에 두어 재현하고 확인. CI 열 잡 첫 시도 통과([49214569863](https://github.com/d-j-lee/centaur-tower/actions/runs/49214569863)) |
| bd47bb3 | 실측 스크립트의 깨우기 순서: 깨운 글의 레코드를 찾으면 첫 턴의 끝은 그 줄로만 가름(M 확인의 N1) | CI 열 잡 첫 시도 통과([49222982525](https://github.com/d-j-lee/centaur-tower/actions/runs/49222982525)). W4 고침 묶음의 기준이라 그 검증자의 diff에 들지 않았다 |
| f6836e8 | 526479a의 확인 지적을 고친 것(시험의 스텁이 `TZ`에 기대지 않게, 단계의 날짜와 `TZ` 없음을 시험이 봄, D98의 마크다운 링크, D101과 이 문서의 겹친 말, 주석, 이 기록) | `check.js` 전체. CI는 다섯 잡이 첫 시도에 통과했다([49312672626](https://github.com/d-j-lee/centaur-tower/actions/runs/49312672626)). 그 뒤 독립 검증은 거치지 않았다 |


### 0.5.0의 파도

0.5.0을 지은 차례와 그 확인의 기록이다(2026-12-13–14, `release/0.5.0`). 패키지마다 구현, 맥락을 받지 않은 검증자, 고침, 확인 검증자를 거쳤다. 패키지를 합친 뒤에는 리드가 이음매를 고쳤다. W2부터는 파도의 통합 머리를 여러 렌즈의 검증자와 반박 검증자에게 결론 없이 넘겼다(D11). W0·W1의 합친 머리는 통합 검증을 거치지 않았다. 발견 수와 심각도는 저장소 밖의 워크플로 기록에서 셌다. 단위 테스트의 수는 `npm run check`가 센 것이고, 수마다 그 실행의 커밋을 붙인다. 출시 커밋 뒤 모든 검사를 다시 잰 마지막 트리(6768815)의 수는 [마지막 결과](#마지막-결과)에 있다.

#### W0 바탕

- 2026-12-13에 패키지 넷을 합쳤다: P0a 정책 키 전부(f2d0c4c), P0b 매니페스트와 게이트가 보는 도구(59bdfd3), P0c 판 비교·합성 텔레메트리·살아 있음 세 갈래(b1dbf15), P0d 문구 이음매(fdbc9a6). 리드 후속은 54d8dcf, 3697c4d다.
- 검증: P0a 낮음 6, P0b 낮음 2, P0c 중간 1·낮음 2, P0d 중간 1·낮음 1. 하나(P0d)의 반려를 받아들이고 나머지는 고쳤다. 확인 검증의 새 지적은 낮음 5였다.
- 새 매처, Agent·Workflow의 게이트, `Interrupt` 훅, `PermissionRequest`의 600초는 단위 테스트로만 확인했다(ec1beed).

#### W1 진실한 말, dj, 순수 코어

- 2026-12-13에 패키지 다섯을 합쳤다: P3 dj 터미널(add0934), P1 전달 모형(da2f467), P2 dj 페이지(6af5c3d), P4a 답 코어(5b34858), P4b 깨우기·링크 코어(a2893a0). 리드 후속은 5d20038, 1a0aa60이고, CI가 잡은 것을 고친 갈래를 5241b22로 합쳤다(15e2251까지).
- 검증: P1 중간 2·낮음 5, P2 높음 1·중간 1·낮음 4, P3 낮음 5, P4a 낮음 5, P4b 중간 2·낮음 3. 확인 검증의 새 지적: P1 낮음 2, P2 낮음 1, P3 낮음 2, P4a 높음 1·낮음 6, P4b 중간 1·낮음 4.
- P4a와 P4b는 고침과 확인을 두 바퀴 더 돌렸다. P4a의 확인은 바퀴마다 숨은 지우기의 새 갈래를 냈고(중간 2·낮음 3, 다음 바퀴 중간 4·낮음 3), 리드가 쫓기를 멈췄다([답하기](#답하기)). P4b는 낮음 2, 낮음 2로 수렴했다. 대기자가 한 번만 거는 규칙은 29aa941에서 Linux의 단위 테스트로 확인했다: 프로세스 안에서는 가짜 입출력이 걸기를 거절하고, 시간을 넘기고, 503이나 JSON 아닌 몸을 돌려줬다. 프로세스로는 실제 대기자가 같은 127.0.0.1 포트를 차례로 잡은 HTTP 서버 둘을 만났고(고정한 pid는 살려 둠), 걸기는 한 번, 종료 0, 둘째 서버에는 아무것도 묻지 않았다. 그때는 실제 관제탑, 실제 좀비 관제탑, Claude Code의 `asyncRewake` 아래에서 돌리지 않았다. 진짜 관제탑에 대고 대기자 프로세스를 거는 시험은 W4의 `wake-hook.test.js`가 더했다.
- P3: 깨끗한 dj-assets a6a6de8 체크아웃에서 `dj-sync`를 돌려 터미널 파일이 f2dd9a7의 것과 같았고, 데모 관제탑에 대고 실제 `statusline --face`를 돌렸다. 527123e에서 E2E 313/313, 그림 191/192(todo 1).
- P1·P2의 후속(턴 안의 헤드리스 장부 줄 시험, 얼굴의 자리)에서 확인 검증의 새 지적은 낮음 2와 낮음 3이었다. 얼굴의 자리는 CI의 ubuntu가 다르게 잰 뒤 지금의 자리로 바꿨고, 그 수는 [세션 얼굴의 원판](#세션-얼굴의-원판-d95)에 있다. 그 고침의 확인은 새 지적 낮음 2를 냈고, 한 줄 승인 행의 1200–1279px에서 영어 북극성이 보이지 않는 것을 W3로 넘겼다. 15e2251의 CI는 열 잡이 첫 시도에 통과했다([49084578338](https://github.com/d-j-lee/centaur-tower/actions/runs/49084578338)).

#### W2 멈춤과 관측

- 2026-12-13에 패키지 셋을 합쳤다: P5b 상태·한도·관측 코어(8043042), P5a 멈춤 서버(d8c8067), P6 멈춤 화면(7e775ba). 리드 이음매 b4c623d(멈춤의 결과를 인덱스 한 곳이 판정), ceec16e(덱·장부·관제 터미널이 멈춤을 한 읽기로). 실측 스크립트 갈래 M의 첫 판(3ca68f9)은 W4 끝에 합쳤다.
- 검증: P5a 높음 1·중간 3·낮음 4, P5b 중간 1·낮음 5, P6 중간 2·낮음 5, M 중간 2·낮음 11. 확인 검증의 새 지적: P5a 중간 1·낮음 3, P5b 낮음 1, P6 낮음 2, M 중간 1·낮음 1. P6의 고침 da4fa33에서 단위 2,296/2,297(1 건너뜀), E2E 337/337, 그림 212(todo 1).
- 통합 검증(ceec16e): 지적 22, 두 번째 에이전트가 모두 확인했다. 중간 4(`watch`가 멈춤을 못 봄, 관제 터미널의 C행, 받아 간 멈춤의 쉼 경주, 위조된 이른 `Stop` 보고). 21건이 이 파도의 회귀였다.
- 고침 1차(A·B·C, a190f2e로 합침): 15항목 가운데 12가 확인에서 닫히고 3이 일부만 닫혔다. 확인의 새 지적 10건은 2차로 보냈고, 그 가운데 중간 하나(시각에 기대는 연결 시험)는 리드가 899bfde에서 고쳤다. C의 기록(fc9ca5f): `index-fresh.test.js`가 레지스트리 없는 조용한 세션의 한도·입력 요청·`Interrupt` 보고를 읽는지 보고, `auto-continue-wiring.test.js`가 관제탑·`watch`·스냅샷·관제 터미널이 자동 이어 감 설정을 읽는 이음을 지킨다(검증자의 변이 다섯이 모두 잡힌다).
- 고침 2차(D·E, e74ac6c와 e127e28로 합침): 12항목 모두 닫혔다. 합친 뒤 단위 2,470/2,471, 가지마다 E2E 337/337, 그림 218/219와 212/213. 단위 테스트 전체에 fs 감시를 걸고 빈 임시 HOME에 `CLAUDE_CONFIG_DIR`을 지운 채 돌리자, `~/.claude/settings.json`과 `/etc/claude-code/*`를 연 횟수가 15에서 0이 됐다(3532c44). 관리 설정 폴더는 시험이 `claudeSettings.useManagedSettingsDir`로 제 임시 폴더를 가리킨다.
- 고침 3차(F·G, 582ff42와 ac4eb4e로 합침): 9항목 모두 닫혔다. 가지마다 check 종료 0, E2E 337/337, 그림 218/219. 시간대 쓸기(e127e28 → d79e8f3, Linux, Node 22): 기준에서 Pacific/Auckland 5, Pacific/Kiritimati 3, Etc/GMT-12 2, Etc/GMT+12 2, Pacific/Pago_Pago 5개가 실패했고 Asia/Kolkata, Asia/Kathmandu, America/St_Johns는 0이었다. 머리에서는 여덟 모두 0(2,478개)이었고, 확인자는 Pacific/Honolulu에서도 0을 봤다. 그 뒤 CI가 Linux에서 먼 시간대 둘로 단위 테스트를 한 번 더 돈다. 남은 낮음 6건은 W3의 통합 고침으로 넘겼다.

#### W3 관제탑에서 답하기

- 2026-12-13에 패키지 셋을 합쳤다: P7a 답 서버(d05c94a), P7b 답의 바깥(2d6c964), P8 답 화면(b854997). 검증: P7a 낮음 6(다섯 닫힘, 하나는 문서 몫), P7b 10(높음 1: 하트비트의 nonce가 둘. 여덟 닫힘, 하나는 병합에서 이음으로 풀린 의도된 걸림, 하나는 반려 받아들임), P8 중간 3·낮음 5(여섯 닫힘, 둘 반려 받아들임). P8 확인의 새 지적은 낮음 2였다.
- 병합 확인(b854997): 단위 2,591/2,593(1 건너뜀, 1 todo), E2E 348/348, 그림 236/237. 검토자가 같은 수를 다시 냈고, 답하기가 꺼진 탐침에서 훅 출력·`tower.json`·doctor가 ac4eb4e와 같았다. 검토의 지적은 중간 1(한눈이 요청의 종류를 버려 읽기 전용 관제 터미널·`watch`·상태 줄이 질문과 계획을 게이트 승인으로 말함)과 낮음 2였다.
- CI b854997: ubuntu·Node 26의 check가 답 텔레메트리 시험에서 실패했다. 시험의 '기타' 글이 요청 id의 무작위 16진수 꼬리에 우연히 든 것(약 1/200)이다. 7d60378이 어떤 id나 해시에도 들 수 없는 글로 바꿨다. 그 실패의 풀 리퀘스트 보고는 마지막 줄에 먼 시간대 실행의 `fail 0`을 보여 실패를 가렸다. 먼 시간대의 로그를 따로 두는 까닭이다.
- 통합 검증(b854997, 기준 ac4eb4e): 다섯 렌즈(훅, 말, 화면, 상태, 시험)에서 31건, 반박 검증자가 거절한 것은 0이었다(확인 27, 부분 4). 가장 무거운 것은 토큰 없는 `POST /hook/answer`가 기본 정책과 모르는 세션에서도 카드를 먼저 짓고, 지우기 읽기의 두 정규식이 공백 없는 첫 낱말에 제곱으로 늘어 한 요청이 이벤트 루프를 3.6초 막은 것이다.
- 고침 네 묶음(기준 7d60378): H 답 서버·인덱스·doctor, S 멈춤·관측의 남은 것, C 띠 밖의 표면, P 띠의 카드. 44838c3, e52c385, ddd3628, e4fae8d로 합쳐 단위 2,656/2,657. 독립 확인 52항목 가운데 46이 닫히고 5가 일부만, 1이 열렸다(리드 몫). 새 지적은 중간 1, 낮음 9였다. H의 쓸기(39b6801): 카드를 읽는 함수에 적대적 모양 약 270가지(40,000자까지)와 56,000자의 `growth()`를 대어, 두 정규식(한 요청에 3.6초까지)과 들여쓴 JSON(137 KB 몸에 350 ms까지)을 선형으로 고쳤다. 깊은 cwd와 많은 대상의 곱은 PATH_MAX로 묶여 최대 약 120 ms이고 `growth()`가 선형으로 읽어 그대로 뒀다. 그때 단위 2,607/2,609, E2E 348/348, 그림 236/237. P의 늦은 결정 시험은 인덱스가 1초마다 보는 사이의 경주를 찾아 고쳤다(fe3c78e, E2E 357/357).
- 리드 고침(3c4173d, 25b309d, ed56ce8)의 확인은 세 바퀴였다. 첫 바퀴가 중간 1(리드의 회귀)과 낮음 몇을 냈고 9dde44f가 고쳤다. 둘째 바퀴의 낮음은 5fc5139와 c449cba가, 셋째 바퀴의 낮음 2(리드의 새 시험 코드)는 3ff1808이 고쳤다. 고침마다 변이를 돌려 시험이 붉어지는 것을 봤다. 9dde44f에서 돌린 전체 E2E와 그림은 도중에 파일이 바뀐 트리라 증거로 쓰지 않았다.
- CI 3ff1808: ubuntu와 windows의 Node 26 check가 실패했다. 100,000단 깊이의 입력을 Node 22는 스택을 넘겨 쓰지 못하고 Node 26은 써 내어, 같은 입력의 거절 이유가 판마다 갈렸다. 측정 컨테이너에서는 Node 22로만 돌려 보지 못했다. b403192가 깊이를 수(`MAX_DEPTH` 100)로 정했고, b403192의 CI는 열 잡이 첫 시도에 통과했다([49192371313](https://github.com/d-j-lee/centaur-tower/actions/runs/49192371313)).

#### W4 깨우기와 터미널 열기

- 2026-12-14에 패키지 셋을 합쳤다: P9b 바깥(bcb8d33), P9a 깨우기 서버(df50985), P10 쉬는 세션 화면(2a6ea25). 리드 고침은 13a6869(`WAKE_SETTLE_MS`), fa9cdce(깨운 글은 normalize가 한 번 알아본다), 3d8a32e(데모의 깨운 턴, 깨우기 거절의 말 하나)다.
- 검증: P9a 낮음 6(모두 고침), P9b 중간 2·낮음 4(셋 고침, 셋 반려 받아들임), P10 높음 1·중간 3·낮음 5(여덟 고침, 하나 반려 받아들임). 확인 검증의 새 지적: P9a 낮음 2, P9b 낮음 1, P10 낮음 1.
- 통합 확인(3d8a32e): 단위 2,779/2,780(1 건너뜀), E2E 367/367, 그림 255/256(todo 1). 3d8a32e의 CI에서 windows의 check 둘이 doctor 시험 하나로 실패했다. 임시 경로를 `/tmp/` 정규식으로만 지운 시험의 플랫폼 가정이었다. 4b5d11a가 각 실행의 뿌리와 홈을 제 철자대로 지우게 고쳤고(Linux에서 TMPDIR을 /dev/shm에 두어 재현), CI 열 잡이 첫 시도에 통과했다([49214569863](https://github.com/d-j-lee/centaur-tower/actions/runs/49214569863)).
- 실측 스크립트 갈래 M(0bab556, fdd93ff로 합침): 검증 높음 1·중간 1·낮음 3, 모두 고침. 확인의 새 지적은 중간 1(리드가 bd47bb3에서 고침)과 낮음 2. bd47bb3에서 단위 2,859/2,860, CI 열 잡 첫 시도 통과([49222982525](https://github.com/d-j-lee/centaur-tower/actions/runs/49222982525)).
- 통합 검증(3d8a32e): 지적 21, 반박 검증에서 20이 확인되고(중간 3) 하나가 반박됐다. 고침 두 묶음: A 깨우기 코어(ac21511, 94cc941로 합침)와 B 화면(3d6dc51, e1a0cc2로 합침). A는 실측 스크립트가 원시 필드를 직접 읽지 않게 레코드의 모양 읽기를 `src/core/normalize.js`의 함수로 옮겼다(CLAUDE.md 규칙 2). A의 변이 38개 가운데 36개를 단위 테스트가 잡았고, 1개는 시험을 더해 잡았으며, 1개는 동치였다(5114c8a에서 단위 2,888/2,889, E2E 367/367). B가 파일 범위 밖이라 반려한 하나는 리드가 고쳤다(a4d8a7c).
- 리드 고침과 검증 세 바퀴(바퀴마다 검증자 하나). a4d8a7c(단위 2,908/2,909, E2E 367/367, 그림 264/265, CI 열 잡 첫 시도 통과 [49240524465](https://github.com/d-j-lee/centaur-tower/actions/runs/49240524465))의 검증은 중간 1(넘겨준 뒤의 모든 프롬프트를 사람의 턴으로 치면 깨운 턴 자신의 것도 지워져, 이미 돈 지시를 다시 보내게 권함)과 낮음 2를 냈다. 61951f0(변이 10개 붉음, 단위 2,913/2,914, CI 열 잡 첫 시도 통과 [49245100601](https://github.com/d-j-lee/centaur-tower/actions/runs/49245100601))의 재검증은 중간 1(한 깨움의 프롬프트가 같은 세션의 앞선 미확인 깨움까지 깨운 것으로 올림), 낮음~중간 1, 낮음 1을 냈다. ad5d764(변이 12개 붉음, 단위 2,915/2,916, E2E 367/367, 그림 264/265)의 세 번째 검증은 낮음 1과 겉보기 1을 냈다. 437dc12(변이 붉음, 단위 2,916/2,917, E2E 367/367, 그림 264/265, CI 열 잡 첫 시도 통과 [49249928411](https://github.com/d-j-lee/centaur-tower/actions/runs/49249928411))로 닫았다. 중간, 중간, 낮음으로 수렴했다. 증거가 모호하면 깨운 턴 쪽으로 기운다: 이미 돈 지시를 다시 보내게 하는 것이 추정이라 밝힌 깨움보다 무겁다고 봤다.
- ZIP으로 받아 띄우는 길은 fa9cdce에서 리드가 쟀다([마지막 결과](#마지막-결과)).

#### W5 문서

- 2026-12-14에 작성자 여섯이 제 파일만 고쳐 437dc12 위에 문어발로 합쳤다(0c03cd0, 충돌 없음): DECISIONS·CHARTER(c490c07), GROUND-TRUTH(7cc42b4), ARCHITECTURE(39de4e7), GUIDE(923a3b1), README(2c34080), 이 문서와 SEEDS(1cdea85). 0c03cd0에서 check 종료 0, 단위 2,916/2,917, 문서의 상대 링크 948개(절로 764).
- 사실검증자 셋(결정·헌장·GROUND-TRUTH, ARCHITECTURE·GUIDE, README·이 문서)이 문장을 코드와 견줘 43건을 냈다(높음 2, 중간 9, 낮음 32). 높음 둘은 ARCHITECTURE가 깨움의 확인을 검증자의 기준(a4d8a7c)에 아직 없던 코드로 적은 것이고, 리드가 문서는 0c03cd0의 코드를 말한다고 정해 그 코드로 다시 판정하게 했다. README로 따라 한 새 동료는 16걸음 가운데 셋에서 헷갈리고 둘(실제 `claude`가 드는 걸음)을 건너뛰었으며, 물음 여섯의 답은 모두 찾았다.
- 리드의 판정(그 밖에 플러그인 명령 줄은 GUIDE, Claude Code 쪽 플러그인 사실은 GROUND-TRUTH §3, Release와 그림은 출시 단계) 위에서 작성자 여섯이 다시 제 파일만 고쳤다: 고침 76, 반려 7(a952573, f240269, 83ab360, 4979085, 6c9bd37, 275057a). 그 여섯을 0c03cd0 위에 합친 머리를 사실검증자 셋이 다시 읽어 28건을 냈고(중간 1, 낮음 27), 앞선 지적 다섯이 열린 채였다(그 가운데 둘은 일부만 닫혔다). 다시 따라 한 새 동료는 11걸음 가운데 아홉이 됐고, 하나(플러그인, 실제 `claude`가 든다)는 건너뛰고 하나(`statusline --setup`이 컴파일 캐시를 남김)에서 헷갈렸다. 헷갈림은 10건이고 물음 여섯의 답은 모두 찾았다. 고침 여섯은 bdc869b 위에 f8a2db7로 합쳤다(CI 열 잡 첫 시도 통과, [49280439271](https://github.com/d-j-lee/centaur-tower/actions/runs/49280439271)).
- 마지막 다듬기(17e06f0으로 합침): 재검증의 28건과 앞선 지적 다섯, 새 동료의 헷갈림 10건, dj-assets v0.7.1을 들인 사실을 작성자 여섯이 다시 제 파일만 고쳤다. 고침 50, 반려 2였고, 반려한 둘(Release와 그림)은 출시 단계로 넘겼다. 그림은 출시 커밋이 다시 찍었다([R](#r-출시)).
- 0c03cd0의 CI([49266305139](https://github.com/d-j-lee/centaur-tower/actions/runs/49266305139))는 첫 시도에서 Windows E2E의 멈춤 시험 하나가 실패했고, 그 잡만 다시 돌려 통과했다([흔들린 테스트](#흔들린-테스트)).

#### X · Z dj-assets v0.7.1

- X: 관제탑 437dc12에 맞춘 dj-assets 쪽 PR #13(feat/tower-0.5.0, 바탕은 dj `main`의 v0.7.0 e506594)이 다리의 강조 자리와 어두운 경보, 계약, 어휘, 어댑터와 터미널 안내를 고쳤다. 구현, 검증, 고침, 확인을 거쳤다: 검증 6건(중간 2: 다시 들일 때 관제탑의 `view` E2E가 깨진다는 것을 안내가 빠뜨림, 너비 문턱을 계약이 보지 않음. 낮음 4)을 모두 고쳐 확인에서 닫혔고, 확인의 새 낮음 1은 리드가 961c779에서 고쳤다. 그 PR의 본문과 CHANGELOG에 dj의 `tower_check`가 437dc12의 트리에 대고 28개 모두 맞았다고 적혀 있다(너비 문턱 `width-steps` 같은 새 검사 다섯으로 23에서 28). 2026-12-14 10:51에 병합되어 dj `main`은 54168b8(v0.7.1)이 됐다.
- Z(bdc869b): 54168b8의 체크아웃에서 `node scripts/dj-sync.js <dj> --theme mosi --faces`로 다시 들였다. 다리(`web/dj/theme.css`)는 색 변수 26개를 정하고, 이제 제 강조색(`--accent`·`--accent-ink`, 모시 밝음 `#2c6a5d`, 어둠 `#5db3a0`)도 정한다. 어두운 판의 `--alarm`은 `#f5a396`에서 신호색 `#ee6a58`이 되어, 기다림(`--hold`)과의 휘도비가 1.06에서 1.64로 올랐다. `web/cast/`는 상태 다섯의 정지 그림만 남아 117개에서 74개가 됐다(깜빡임과 미터 그림 43개는 dj의 다른 폴더라 들이지 않는다). 갈래 이름 relay · review를 키트(dj C-067)의 말로 맞췄고('중계 · 정기 작업'/'Relay & routine runs', '리뷰 · 교차 점검'/'Review & second look'), 모든 갈래 이름이 키트의 것과 같은지 보는 시험(`faces.test.js`)은 고치기 전에 붉었다. `l7-contrast`에 dj 테마의 지킴 둘을 더했다: 강조색이 상태 신호 넷과 CIE76 ΔE(D65) 10 이상, 경보와 기다림이 두 모드에서 휘도비 1.5 이상(v0.6.3의 다리로는 경보 쪽이 붉다). `view` E2E는 강조색이 테마의 것인지 본다. bdc869b에서 단위 2,920/2,921, E2E 367/367, 그림 264/265(todo 1), CI 열 잡 첫 시도 통과([49272228241](https://github.com/d-j-lee/centaur-tower/actions/runs/49272228241), Windows E2E의 멈춤 시험 포함). 관제탑의 이 커밋은 출시 전 마지막 검증([R](#r-출시))이 읽었다.

#### R 출시

- 1380c41은 리드의 후속이다: 확인되지 않은 깨움을 말하는 화면의 문구(`nt.st.unconfirmed`, 한국어와 영어), ARCHITECTURE의 증거의 무게, 재개의 권한 모드는 GROUND-TRUTH §7 한 곳, D83 → 보충, `src/core/normalize.js`의 주석 하나. b1ae4d1은 출시 커밋으로, 판 0.5.0의 훅 닫힘(17 파일)을 기록하고 README와 GUIDE의 그림 일곱을 데모로 다시 찍었다. b1ae4d1에서 단위 2,920/2,921, E2E 367/367, 그림 264/265(todo 1), CI 열 잡 첫 시도 통과([49289086408](https://github.com/d-j-lee/centaur-tower/actions/runs/49289086408)).
- 출시 전 마지막 검증(2026-12-14): 아직 아무 검증자도 읽지 않은 코드(ad5d764..437dc12, 437dc12..b1ae4d1)와 출시 트리를 네 렌즈가 결론 없이 받았다. 코드 렌즈는 낮음 3, 출시 렌즈(묶음, 매니페스트, 훅 닫힘, 훅이 불러오는 모듈의 추적)는 중간 1 · 낮음 3, 문서 렌즈(문서를 코드와, 이 문서의 수를 기록과 견줌)는 낮음 5, 새 동료 렌즈(ZIP으로 받아 README를 따라 함, Linux)는 중간 2 · 낮음 6을 냈다. 출시와 새 동료의 중간 하나는 같은 것이다: v0.5.0 태그와 Release가 아직 없어 README의 Releases ZIP과 판을 고정하는 줄이 가리킬 곳이 없다. 그것은 태그와 Release를 만드는 출시 단계의 몫이다. 새 동료의 다른 중간은 팀 저장소에서 `--scope project`로 넣은 플러그인을 GUIDE의 줄대로 지우면 그 범위에서 지워지지 않는다는 것이다.
- 검증자들이 b1ae4d1에서 직접 돌린 것: check 종료 0, E2E 367/367(두 렌즈가 따로), 그림 264/265, 훅 닫힘 "released as 0.5.0"(풀어 놓은 묶음에서도). `git archive`로 만든 묶음을 풀어 `env -i`와 node만 있는 PATH에서 `--help`, `doctor`, `demo`를 돌렸고, `npm pack --dry-run`은 284 항목이었다. `hooks.json`의 이벤트 열하나와 대기자 하나를 모듈 추적 아래 돌려 열둘 모두 0으로 끝났다.
- 리드가 지적마다 코드와 기록에 대 보고 모두 받아들였다. 둘은 저장소 쪽의 몫으로 남았다: 태그와 Release, 그리고 꺼져 있는 비공개 취약점 신고(README의 보안 절은 그 단추가 없을 때의 길을 함께 적는다). 나머지는 6768815가 고쳤다: 강조색과 깨움 확인의 낡은 주석(`web/styles.css`, `src/store/desk.js`), `l7-contrast`의 시험 제목 둘(덧씌운 테마가 제 강조색을 정한다, ΔE는 보통의 색각의 거리다), 픽스처의 모델 별칭을 자리표시 이름으로, D62의 기록이 판마다 다시 쓰인다는 것, ARCHITECTURE의 빈 제목 행의 얼굴, S56의 `Notification`, 이 문서의 수와 받지 않은 커밋, README의 `doctor` 행 · `centaur.cmd` · 플러그인의 스킬과 에이전트 · 말을 고르는 법 · 빈칸이 든 경로, GUIDE의 범위가 있는 지우기.
- 6768815를 독립 검증자 하나가 b1ae4d1과 견줘 읽었다(2026-12-14). 동작은 바뀌지 않았고 코드를 말하는 새 문장은 모두 맞았다. 지적은 이 절과 문장의 범위에 있었다: 중간 1(이 절이 아직 열린 둘, 꺼진 취약점 신고와 기록에 빠진 W5의 마지막 다듬기 17e06f0을 고친 것으로 적었다)과 낮음 6(색각 모의를 하지 않았다는 말, ZIP 행의 Hooks, 강조를 그리는 자리의 목록, 1380c41이 문서만이라는 말, 문서 렌즈의 범위, GUIDE의 겹친 말). 모두 a8fc5e0이 고쳤다. 6768815에서 check 종료 0(단위 2,920/2,921), E2E 367/367, 그림 264/265, CI 열 잡 첫 시도 통과([49297069871](https://github.com/d-j-lee/centaur-tower/actions/runs/49297069871)).
- a8fc5e0과 CI를 Windows로 한정한 bd4aa62(D101)를 확인 렌즈 둘이 읽었다(2026-12-14): 중간 2("Windows는 `TZ`를 읽지 않는다"의 근거, 강조를 쓰는 자리의 목록이 다섯 곳에서 달랐던 것)와 낮음 12. 526479a가 고쳤다. 526479a를 확인자 하나가 다시 읽어 높음 1(그 커밋의 시험 스텁이 Git Bash에서 Windows의 Node에 닿지 않는 `TZ`에 기대어 Windows `check` 둘이 붉었다, [CI가 잡은 결함](#ci가-잡은-결함)), 중간 1(그 사실로 D22 보충과 D101의 `TZ` 말이 다시 틀림), 낮음 7을 냈고, f6836e8이 고쳤다([49312672626](https://github.com/d-j-lee/centaur-tower/actions/runs/49312672626)).

#### 0.5.1 다듬기

- 머지 뒤 점검(2026-12-14, main 2366415): 네 렌즈가 결론 없이 읽었다. Windows 동료의 길은 높음 1 · 중간 2 · 낮음 4, 코드는 높음 1 · 중간 2 · 낮음 4, 문서는 높음 1 · 중간 4 · 낮음 7, 화면은 중간 2 · 낮음 13이었다. 세 렌즈의 높음은 같은 것(v0.5.0 태그와 Release가 없다)이고, 코드의 높음은 cmd의 붙인 스위치(`rd /s/q`, `rd/s/q`)로 쓴 재귀 삭제가 게이트를 지나는 것이었다. 완결성 비평은 높음과 중간 16건을 짚어 14건을 확인하고 둘을 의심했으며(PowerShell이 굽은 따옴표를 따옴표로 읽는지, 한글 줄이 음절 사이에서 끊기는지), 빠진 것 9건(중간 4: 게이트 고침이 훅 닫힘을 바꿔 판을 올려야 한다는 것, GitHub가 알아보지 못하는 LICENSE, main과 태그를 지키는 규칙이 없다는 것, 판마다 바뀐 것의 기록이 없다는 것)을 더했다.
- 작성자 넷이 제 파일만 고쳐 d0c2ac1로 합쳤다. 게이트(wip/051-gate)는 다섯을 고치고 하나는 좁혀 고쳤다. 굽은 따옴표와 줄표는 PowerShell 토크나이저의 소스(CharTraits)로 먼저 확인했다고 그 보고에 적혀 있다. 터미널과 화면(wip/051-cli)은 열둘, 문서(wip/051-docs)는 열여섯과 씨앗 S60–S72, CI(wip/051-ci)는 `install` 잡과 그 시험이다. 점검이 제안한 잡에서 깨지기 쉬운 다섯(콘솔에 붙어 Ctrl-C를 보내는 것, AllSigned 실행, 그룹 정책이면 건너뛰는 것, 콘솔의 코드 페이지로 한글을 읽는 것, 조각의 스킴 수)은 덜어 냈다. 고침마다 시험이 먼저 붉었다고 작성자들의 보고에 적혀 있다.
- 리드의 1caaac5: 판 0.5.1, 작성자 사이의 이음매(상태 줄의 node 꼴과 Windows의 설정 경로, `STOP_SIGNALS`의 SIGBREAK, (추정)의 셋째 까닭, `-CI` 없는 `Invoke-Pester`, 막힌 포트의 말), D9과 D101의 보충. 1caaac5에서 check 종료 0(단위 2,940/2,941), 그림 264/265, E2E 367/367. 출시 커밋은 그 위에 훅 닫힘의 기록, 이 절, 마지막 결과의 수를 더한다.
- 출시 전 독립 검증(2026-12-15, 919c7d1, 실제 Windows 11 데스크톱, Node 22.17.0): 결론 없이 산출물만 받은 검증자가 base 2366415와 나란히 일상 명령 약 230개, 위험 명령의 다른 철자 약 1,200개, 무작위 입력 약 8만 개를 판정에 넣었다. 0.5.0 대비 회귀는 없었다. 0.5.0이 묻고 0.5.1이 지나보내는 줄 약 30개는 실제 pwsh 7·5.1에서 아무것도 지우지 않았다(PowerShell의 `rd`·`del`은 `Remove-Item`이라 cmd의 스위치를 받지 않는다). 새 robocopy 규칙이 대시로 쓴 스위치(`-MIR`·`-PURGE`)를 놓치는 것은 실제 삭제로 증명됐고(중상. Git Bash에서는 `/MIR`가 경로로 바뀌어 robocopy가 실패하고 `-MIR`가 도는 철자다), 같은 커밋에서 고쳤다. 0.5.1은 태그 전이라 훅 닫힘을 같은 판으로 다시 기록했다. 고치지 않고 남긴 것: cmd의 `if exist`·`for` 안에서 `bin`·`obj`·`Intermediate`를 지우는 줄을 이제 묻는다(그 폴더들이 다시 지을 수 있는 대상에 없는 것은 0.5.0부터다), 큰 PowerShell here-string 안의 `$(`가 읽는 시간을 상수배 늘린다(248 KB에 236 ms, 늘어남은 선형), `.github/ISSUE_TEMPLATE/bug.yml`의 판 예시는 판 검사 밖이다, `doctor`의 상태 줄 안내는 `npm i -g` 없이는 없는 `centaur` 이름을 쓴다.
- 저장소 쪽의 몫(2026-12-15): PR #18을 병합 커밋 5c19774로 합치고, 그 커밋에 주석 태그 `v0.5.1`, 0.5.0의 병합 커밋 2366415에 `v0.5.0`을 달았다. `v0.5.1`로 GitHub Release를 냈다(최신). 비공개 취약점 신고를 켰고, 규칙 세트 둘이 main의 삭제와 강제 푸시, `v*` 태그의 삭제와 옮김을 막는다(우회하는 주체 없음). CI 여섯 잡은 PR의 머리 3065321에서, 그리고 병합 커밋 5c19774의 push 실행([49453704145](https://github.com/d-j-lee/centaur-tower/actions/runs/49453704145))에서 모두 통과했다.

#### Windows 데스크톱 파일럿

첫 파일럿 PC에서 README의 길대로 0.5.1을 받아 설치하고 잰 것이다(2026-12-15, Windows 11 데스크톱, Windows Terminal, Node 22.17.0, Claude Code 2.1.347). 그 PC의 사용자 설정에는 다른 `PreToolUse` · `PermissionRequest` 훅, 권한 규칙, 플러그인이 있었다.

- 받기와 검사: `git clone`, `--help`, `watch --demo --once`, `cockpit --demo --frame`, `claude plugin validate`가 모두 종료 0이었다. `npm run check`는 Windows Terminal 탭에서 2366415(0.5.0)이 단위 테스트 9개, 919c7d1(0.5.1)이 10개로 실패했다. 둘 다 8개는 테스트가 셸의 `WT_SESSION`을 물려받아 훅이 탭 진행 표시를 낸 것이고, 하나는 깊은 입력 시험이 테스트 쪽에서 부른 `JSON.stringify`가 Node 22.17의 스택을 넘은 것이다. 0.5.1의 열째는 부하에서 흔들린 깨우기 시험이다([흔들린 테스트](#흔들린-테스트)). `WT_SESSION`을 뺀 셸에서는 깊은 입력 시험과 흔들린 로컬 fetch 하나씩, 2개였다. 테스트 실행기가 사람 쪽 환경 변수를 비우고 그 시험이 깊이를 재귀 없이 재게 고친 7d3ac44에서, 같은 탭의 check가 종료 0이었다(단위 2,943/2,974, 건너뜀 31).
- 설치: `npm i -g .`(전역 `centaur`는 체크아웃을 가리키는 링크), `claude plugin marketplace add d-j-lee/centaur-tower`, `claude plugin install centaur@centaur-tower`가 성공했다. 사본은 0.5.1, 병합 커밋 5c19774다. 사본의 절반가량은 Claude Code가 설치한 개발용 패키지다([GROUND-TRUTH의 플러그인 배포](GROUND-TRUTH.md#플러그인-배포)). 설치 뒤 `doctor --integrations`는 Hooks와 Hook version까지 ok였고, 경고는 2.1.347의 모르는 기록 종류 여덟([SEEDS](SEEDS.md) S78)과 Centaur가 아닌 상태 줄이 있다는 것이었다.
- `claude -p` 여덟 번(haiku, 합계 0.048달러, 스크래치 폴더): 훅의 발화, 폴더 설정의 `enabledPlugins: false`로 빼기, 보는 사람이 없는 관제탑 아래의 `git push --force`(게이트가 `force-push`로 승인 요청을 올리고 `unwatched`로 거둔 뒤 `-p`에서 거부)를 사용자 설정이 있을 때 · 없을 때 · ask 규칙 하나만 줬을 때로, 관제탑이 없을 때의 훅 시간. 처음 세 번은 그 PC의 상태 디렉터리에 띄운 관제탑을, 관제탑 없음을 잰 한 번은 빈 상태 디렉터리를, 나머지는 다른 포트와 스크래치 상태 디렉터리에 띄운 관제탑을 썼다. 관제탑은 모두 보는 사람 없이 떠 있었다. 그 사실들은 [GROUND-TRUTH §3](GROUND-TRUTH.md#실측-마켓플레이스로-설치-windows)에 있다. 실측 스크립트(`live-claude.mjs --yes`, 최대 60번 · 30.5달러)는 돌리지 않았다.
- 훅 한 번의 시간(Claude Code 안과 밖)은 [훅 한 번](#훅-한-번)의 Windows 표에 있다.
- 그 PC에서 시간마다 `claude -p`를 띄우는 상주 자동화는 그 폴더의 설정으로 플러그인을 뺐다([다른 훅 · 자동화와 함께](GUIDE.md#다른-훅--자동화와-함께)).
- 보지 못한 것: 대화형 세션의 훅과 그 화면(덱의 "훅 연결됨", Windows Terminal의 탭 진행 표시), 사람이 관제탑에서 내리는 결정, 지시 · 북극성 · 멈춤, 깨우기, `watch` · `cockpit`의 실제 터미널, Node 26.

#### 0.5.2 게이트

0.5.1의 게이트 읽기를 0.5.0(2366415)과 나란히 놓고 결론 없이 산출물만 받은 확인 검증이 아홉 번 읽었고, 그 사이에 고침이 여덟 있었다. 검증자의 하네스는 저장소 밖의 스크래치 폴더에 있고, 아래의 수는 그 보고에 적힌 것이다.

- 919c7d1(2026-12-15, 세 렌즈): 높음 1 · 중간 5 · 낮음 12. 0.5.0 대비 회귀는 둘이었다: PowerShell이 띄운 배치 파일 심에 붙여 쓴 리다이렉션(`az group delete>out.txt -n x --yes`. cmd가 그 줄을 다시 읽어 리다이렉션으로 돌린다)과, cmd 줄의 POSIX 읽기에 둔 내장 삭제 명령의 예외(`cmd /c "rd /s /q node_modules^& src"`). 높음은 0.5.1 전부터 있던 것으로, U+0085·NBSP 같은 PowerShell의 빈칸으로 끝나는 히어스트링 머리를 머리로 읽지 않는 것이었다. 나머지는 배치 파일 심에 넘긴 `&`, `rd..\src` 같은 cmd 이름, 점으로 시작하는 glob, `start` 뒤의 증거, cmd 안의 cmd, 갈리는 구간의 `<#`·`@{`, 판 고정 검사, 문서였고, 고치지 않은 것은 [게이트](#게이트)의 한계에 있다. 이 라운드는 0.5.1의 병합(PR #18, 03:16 UTC)보다 앞선 01:48 UTC에 끝났지만, 두 회귀는 0.5.1에 그대로 실렸다. 같은 날 같은 커밋을 본 출시 전 독립 검증([0.5.1 다듬기](#051-다듬기))은 0.5.0 대비 회귀가 없다고 적었다. 두 기록은 같은 커밋을 다른 입력으로 쟀다.
- 0e51a8b(2026-12-15, 그 라운드의 판 고정 낮음), 5c58f88과 판을 올린 de3f460(2026-12-19): 그 예외와 0.5.1의 점 glob 규칙을 거두고(점 glob은 [게이트](#게이트)의 한계로 남는다), 배치 파일 심일 수 있는 프로그램의 Legacy 줄을 cmd로도 읽으며, PowerShell의 빈칸을 그 토크나이저대로, cmd의 내장 삭제 명령 이름을 `.`·`\`·`:`·`+`·`[`·`]`에서도 끝낸다. 0.5.0이 묻던 그대로 다시 묻는 대가로 0.5.0의 잘못 묻기 둘이 돌아왔다(게이트 절의 잘못 묻는 쪽).
- de3f460(2026-12-19, 두 렌즈): cmd로 싼 명령 893개에서 0.5.0이 묻고 de3f460이 지나보내는 것은 없었다. 중간 2 · 낮음 8. 중간은 `--%` 뒤의 글을 배치 파일 심의 줄에 넣지 않아 `az --% vm list & rd /s /q C:\work` 꼴의 1,280줄을 0.5.0과 달리 지나보낸 것과, 이 문서가 아직 0.5.1을 말하던 것이다. 70c305f가 고치고 999d6f9가 훅 닫힘을 다시 기록했다(그 꼴은 1,280줄에서 1줄로).
- 999d6f9(2026-12-19, 한 렌즈): 리터럴 31,375개를 cmd 감싸기 다섯으로 72,385번 판정해, de3f460이 묻고 999d6f9가 지나보내는 것은 1(의도한 U+0085), 0.5.0 대비는 39였다. 중간 2 · 낮음 4. 70c305f가 더한, 배치 파일 심의 cmd 읽기로 검사의 가려짐을 보는 규칙이 `dotnet test --filter "Priority=1|Priority=2"` 같은 평범한 실행을 가려진 것으로 만들었다. 그리고 PowerShell이 `,`에서도 끝내는 `--%`를(`cmd /c --%,echo a & rd /s /q C:\work`) 낱말로 읽어 지나보냈는데, 0.5.1부터 그랬고 0.5.0은 물었다. 앞의 것은 미리 정한 대로 고쳐 나가지 않고 되돌렸고, 뒤의 것은 고쳤다(2c491e1). 낮음 가운데 `${x}'&rd'`와 Git Bash가 띄운 배치 파일 심은 [게이트](#게이트)의 한계로 적었고(둘 다 0.5.0도 묻지 않았다), 하나는 되돌린 규칙의 것이며, 판 고정 검사가 표 밖의 `|`도 주소의 끝으로 보는 것은 검사가 실패하는 쪽이라 설명만 고쳤다.
- 2c491e1(2026-12-19, 한 렌즈): 문자열 29,218개를 68,056번 판정해 999d6f9가 묻고 2c491e1이 지나보내는 것은 없었다. 높음 1 · 중간 2 · 낮음 2. 높음과 중간 하나는 0.5.1부터의 0.5.0 대비 회귀였다. PowerShell은 멈춤 표시를 낱말의 값으로 읽어 이스케이프나 따옴표가 든 `` `--% ``·`-''-%`도 멈춤 표시인데 읽기는 맨 `--%`만 그렇게 읽었고(`` cmd /c `--% echo a & rd /s /q C:\work ``), PowerShell의 `--%,`가 cmd에 넘기는 `,/c`를 스위치로 읽지 않았다(`cmd --%,/c echo a & rd /s /q C:\work`). cd80acc가 둘을 고쳤다. 다른 중간은 되돌린 가려짐의 대가였다: 이름이 `.cmd`·`.bat`인 줄도, 0.5.0이 가리던 `mvn --% test & echo done`도 가려지지 않는다. 그래서 [증거](#증거)의 한계를 좁혀 적었다. 낮음 둘(되돌림이 남긴 주석, ARCHITECTURE가 `--%`의 끝 글자를 넓게 말한 것)도 cd80acc가 고쳤다.
- cd80acc(2026-12-19, 한 렌즈): 2c491e1 대비 문자열 차등은 0이었다. 높음 2 · 중간 1 · 낮음 1. 높음 하나는 cd80acc의 회귀였다: 읽기 루프의 머리에서 본 멈춤 표시가 백틱 줄 이음 뒤에서도 발화해 다음 줄의 명령을 글로 숨겼다(`` git status --%`<LF>; Remove-Item -Recurse -Force C:\work ``). 중간은 콜론 매개변수의 값으로 선 `--%`(`-x: --%`)에서도 멈춘 것(맨 꼴은 0.5.1부터)이고, 낮음은 cmd 구분자 규칙이 `cmd =/rd /c rd …`의 예전 읽기를 잃은 것이다. a8cdb05가 셋을 고쳤다. 다른 높음은 0.5.0부터 있던 PowerShell 7의 `` `u{…} `` 이스케이프로, 일부러 감춘 표기라 [게이트](#게이트)의 한계로 적었다.
- a8cdb05(2026-12-19, 한 렌즈): 높음 2 · 낮음 2. 높음 둘은 앞 고침의 판단이 맥락을 다 보지 못한 것이었다: 콜론 매개변수로 보이기만 하는 낱말(`'-x:'`, `-y: -x:`의 `-x:`, `-- -x:`, `-x:''`) 뒤의 `--%`에서 멈추지 않았고, 토큰 가운데의 줄 이음(`` --`<LF>% ``)을 보지 못했다. 둘 다 0.5.0이 묻던 줄이다. 판단을 또 다듬는 대신 45efea6은 값이 `--%`인 낱말이 있는 줄을 게이트가 그런 낱말이 하나도 멈추지 않은 읽기와 모두 멈춘 읽기로도 읽게 했다(D102). 읽기의 판단은 증거를 위해 맞췄고, 멈춘 자리를 기록해 멈추지 않은 `--%` 뒤의 값도 다시 읽는다(낮음 하나, 0.5.0도 놓친 꼴). 다른 낮음(`cmd =/r…`를 겹친 줄을 두 번 읽는 상수배)은 길이에 선형이라 두었다.
- 45efea6(2026-12-19, 한 렌즈): 검증자가 실제 파서로 고른, Remove-Item이 도는 퍼지 줄 644개에서 PowerShell 도구로는 45efea6이 놓친 줄이 0이었다(0.5.0과 a8cdb05는 108). 중간 1 · 낮음 5. 중간은 세 읽기를 맨 위 셸이 PowerShell일 때만 해서 Bash에서 넘긴 `pwsh -Command '…'`가 빠진 것이고(a8cdb05가 묻던 22줄), ca23060이 고쳤다. 낮음은 문서의 과장(고쳤다), 0.5.0도 놓친 꼴 셋(앞의 `--%`를 잘못 멈추고 뒤의 진짜를 삼키는 줄, 멈춤 표시 뒤의 글을 받는 셸, 점 소싱과 겹친 대입), 그리고 45efea6에서 생긴 증거 쪽 회귀 하나(읽기가 값을 기다리는 콜론 매개변수로 보지 못하는 `` -a`: ``·`-a.b:` 뒤의 `--%`. 게이트는 멈추지 않은 읽기로 묻는다)다. 모두 [게이트](#게이트)와 [증거](#증거)의 한계로 적었다.
- ca23060(2026-12-19, 한 렌즈): 중간 1 · 낮음 3. 중간은 0.5.0부터 있던 것으로, PowerShell에 글을 넘기는 다른 길(`--command`·`/c`·`-cwa` 철자, 표준 입력, `| iex`, `Start-Process`)을 읽지 않는 것이라 [게이트](#게이트)의 한계로 적었다. 낮음 하나는 ca23060의 비용 회귀였다: 겹마다 세 읽기가 곱해져, 운반 명령을 세 겹 겹친 줄이 20만 글자 근처에서 5초를 넘었다. 557d8bd는 한 검사에서 같은 줄을 한 번만 판정하게 해 그 줄을 20만 글자에 0.36초로 줄였다. 나머지 낮음 둘(증거 한계 행의 범위, `docker run --entrypoint`가 길이의 1.5제곱쯤으로 느는 것)은 한계로 적었다.
- 557d8bd(2026-12-19, 한 렌즈): 메모는 판정을 바꾸지 않았다(ca23060과 245,974번 견줘 차이 0. 운반 명령을 세 겹 겹친 `--%` 줄 64,512번 포함). 낮음 2. 하나는 `docker run --entrypoint` 꼴이 길이의 1.5제곱쯤으로 느는 것이다(0.5.0부터이고 0.5.2에서 5배쯤 느리다. 70만 글자쯤에서 PreToolUse의 시간 한도에 닿는다). 다른 하나는 다른 길의 행에 `-EncodedCommand`가 빠진 것이다. 둘 다 [게이트](#게이트)의 한계 글을 고쳤다.
- 0.5.0이 묻고 0.5.2가 지나보내는 줄은 문자열 차등에서 25줄이다(999d6f9에서는 39줄. 45efea6의 읽기가 `cmd /c --% … | psql` 같은 14줄을 다시 묻는다). 모두 0.5.1부터 지나갔고, 검증자가 Linux용 pwsh 7.4.6의 파서와 `Remove-Item -WhatIf`로 판정해 아무것도 지우거나 밀지 않는 줄로 보고했다: PowerShell의 `rd /s /q src`(`Remove-Item`이 위치 인자 `/q`를 거절한다), 주석이 되는 `Write-Output "a"#c; git push -f`, git이 `-f'x`라는 낱말을 받는 `git push '-f''x'` 같은 것이다.
- 돌리지 않은 것: cmd.exe, Git Bash, Windows PowerShell 5.1. 그 동작은 cmd /?·Microsoft Learn·ReactOS의 소스와 Linux용 pwsh 7.4.6에 대어 읽었고, 문서로만 정한 규칙은 묻는 쪽으로 기운다([PowerShell 자체](#플랫폼)). 실제 Claude Code에서도 돌리지 않았다.
- 557d8bd에서 check 종료 0(단위 2,978/2,979), 그림 264/265, E2E 368/368, CI는 다섯 잡이 첫 시도에 통과하고 check(Node 22)가 흔들린 시험 하나로 실패했다가 재실행에서 통과했다([50478456421](https://github.com/d-j-lee/centaur-tower/actions/runs/50478456421)). 557d8bd 뒤로는 이 문서의 기록과 흔들린 시험 하나(`assist-run.test.js`의 killAll, [흔들린 테스트](#흔들린-테스트))만 바꿨다. 그 기록 커밋 c21c849의 CI는 여섯 잡 모두 첫 시도에 통과했다([50482301353](https://github.com/d-j-lee/centaur-tower/actions/runs/50482301353)). 그 앞의 ca23060([50474138904](https://github.com/d-j-lee/centaur-tower/actions/runs/50474138904)), 45efea6([50470770494](https://github.com/d-j-lee/centaur-tower/actions/runs/50470770494)), a8cdb05([50466881075](https://github.com/d-j-lee/centaur-tower/actions/runs/50466881075)), cd80acc([50463770120](https://github.com/d-j-lee/centaur-tower/actions/runs/50463770120)), 2c491e1([50460875695](https://github.com/d-j-lee/centaur-tower/actions/runs/50460875695)), 999d6f9([50457782907](https://github.com/d-j-lee/centaur-tower/actions/runs/50457782907))와 판을 0.5.2로 올린 de3f460([50451407585](https://github.com/d-j-lee/centaur-tower/actions/runs/50451407585))에서도 여섯 잡 모두 첫 시도에 통과했다.
- c21c849의 기록(2026-12-19, 기록 렌즈 하나): 첫 화면, 마지막 결과, 이 절을 커밋과 CI 실행, 검증의 기록에 대어 읽었다. 중간 1 · 낮음 7. 중간은 첫 화면이 919c7d1의 라운드를 0.5.1을 낸 뒤의 것으로 적은 것이었다. 낮음은 CI 행과 마지막 결과의 표현, 흔들린 시험의 시간 셈, 빠진 커밋 0e51a8b, 남아 있던 `#v0.5.1`, `-EncodedCommand`를 D15에 기댄 것이었다. 그 지적을 고친 다음 커밋은 검증을 거치지 않았다.

#### 0.5.3 속도

0.5.3을 지은 차례와 그 확인의 기록이다(2026-12-19–20, 가지 `claude/perf-053`, PR #22). 기준은 main f1a330a(0.5.2)이고 c0692c9가 판을 0.5.3으로 올렸다.

- 파도 1(2026-12-19): 일곱 갈래를 합쳤다. 훅 둘(9d5199c 훅의 자리, b0d0607 가벼운 읽기 · 북극성 · 답 없는 관제탑 · 게이트 20초, 그 시험을 고친 c04b81e), 상태 줄(0e7c36a), 관제탑의 1,000세션 절벽과 얼굴 캐시 · 기다림이 끝난 게이트 카드 · 건너뜀 배너(9a61a83), 잘라 둔 글의 메모리 · 함대 배치 기억 · 1초 틱이 끝난 워크플로를 건너뜀(b355729), 멈춤 판정과 문구(7757837), 측정 도구와 `if` 탐침(e6c74d5)이다. 갈래 안에서는 검증 에이전트를 띄우지 못했고, 갈래마다 작성자가 돌린 검사로 끝났다. 리드의 433bb7d가 기다리는 요청을 끝내는 `SessionStart`를 `resume`으로 좁히고 결정 번호(D103–D110)를 매겼다.
- 파도 2(2026-12-19): doctor(5a98a51), 실측 시나리오(5ef17fc, `live-claude.mjs`와 그 시험), 문서 다섯 갈래(4d3197f–ce68330)를 합쳤다. 리드의 e7a5366은 북극성이 세션에 들어가는지 말하는 글을 이름 줄로 옮겼고(1920px에서 흐름이 437 px로 한도 420을 넘었다), E2E를 게이트 20초와 새 배너 문구에 맞췄다. ea810e6은 갈래 사이에 빠진 문서를 이었다. ea810e6의 Windows CI가 측정 도구 하나와 시험 하나의 결함으로 실패해 0abf69a가 고쳤고, 0abf69a의 CI에서 실패한 색인 시험은 88b2209가 고쳤다([CI가 잡은 결함](#ci가-잡은-결함)).
- 통합 검증(2026-12-19, 기준 f1a330a, 머리 ea810e6): 네 렌즈가 결론 없이 읽었다. 훅 · 데스크 · 멈춤은 중간 1 · 낮음 3, 관제탑과 페이지(띠와 성능)는 중간 1 · 낮음 4, 문서는 중간 3 · 낮음 6, 출시 · Windows · 판 올림은 높음 1 · 낮음 6을 냈다. 반박 검증자가 스물다섯 건을 하나씩 다시 보아(적어도 셋은 다시 돌리지 않고 코드와 매니페스트로 읽었다) 높음 1 · 중간 2 · 낮음 19를 확인했고(문서의 중간 셋은 낮음으로), 둘은 판정하지 못했고(`/clear`의 끝과 시작이 백그라운드에서 순서 없이 쓰이는 것, 늦게 쓰인 시작 줄이 세션의 끝을 지우는 것), 하나를 반박했다(필요할 때 불러오는 모듈이 깨지면 그 이름 없이 기록된다는 것. 0.5.2는 같은 경우에 모든 이벤트가 실패했다). 높음은 Windows CI가 측정 도구의 새 시험 둘로 실패한 것이고 0abf69a가 먼저 고쳤다. 중간 둘은 0.5.3의 회귀였다. 하나는 통과하는 `PreToolUse`에 실어 넘긴 지시를 데스크가 2분 뒤 대기로 되돌린 것이다: 결과가 2분 넘게 걸리는 호출이면 사람이 그사이 고친 글은 세션에 닿지 않는데 데스크는 고친 글이 전달됐다고 적을 수 있었다. 다른 하나는 기다림이 끝난 게이트 카드가 10분 동안 카드 자리를 차지해 새로 온 요청이 Allow 없는 한 줄로 밀린 것이다.
- 고침(2026-12-19): 네 갈래가 제 파일만 고쳐 합쳤다. 데스크와 색인(d540c73: 실어 넘긴 지시는 시간이 아니라 턴이 끝난 뒤에 되돌리고, 세션의 끝을 지우는 시작 줄은 `resume`뿐), 승인 띠(03d3871: 살아 있는 요청이 늘 닫힌 카드보다 먼저 카드 자리를 얻고, 닫힌 카드 여럿은 하나와 한 줄로 묶인다), 문구 · 측정 도구 · doctor(c57c629), 문서(141c098)다. 코드 갈래는 고치기 전에 시험이 붉은 것을 봤다고 보고에 적었다. 리드의 5a98e3f는 멈춤 문구의 훅 지점, D103의 보충, CLAUDE.md 규칙 4를 고쳤다. 받아들인 것은 [알려진 한계](#알려진-한계)와 D103 · D106 · D109의 대가에 있다.
- 확인 검증 1차(2026-12-19, 기준 88b2209, 머리 5a98e3f): 두 렌즈(코드, 문서)가 앞의 발견 스무 건을 다시 봐 열여섯은 닫혔고, 셋은 덜 닫혔고(실어 넘긴 지시, 멈춤 문구의 훅 지점, GROUND-TRUTH의 캐시 읽기), 하나(Windows PowerShell 5.1이 표본기의 출력 인코딩을 따르는지)는 Windows가 없어 보지 못했다고 적었다. 새로 낸 것은 중간 1 · 낮음 10이다. 중간은 고침이 턴 도중의 `UserPromptSubmit`(Claude Code가 턴 도중에 여는 프롬프트)과 같은 세션을 다른 터미널에서 이어 연 `SessionStart`(`resume`)도 턴의 끝으로 세어, 실어 넘긴 지시가 2분이 아니라 10초 만에 대기로 돌아가는 것이었다. 낮음은 턴의 끝이 보이지 않으면 실어 넘긴 지시를 6시간 동안 고칠 수 없다는 것(대가로 받아들여 ARCHITECTURE와 GUIDE에 적었다), 늦게 쓰인 시작 줄이 Esc와 한도 알림을 지우는 것, 접히는 닫힌 카드가 사람이 머문 카드의 포커스를 빼앗는 것, doctor가 같은 상태 줄을 ok와 경고로 함께 말하는 것, 쉼을 본 것만으로 턴의 끝을 친 것, 그리고 문서 다섯이었다. 세 갈래가 고쳐 합쳤다: 데스크 · 색인(acca2c6: 턴의 끝은 `Stop` · `StopFailure` · `Interrupt`와 10초 이어 본 쉼뿐), 승인 띠(7cccd3d), doctor · 문서(e3c3147).
- 확인 검증 2차(2026-12-20, 기준 5a98e3f, 머리 e3c3147): 1차의 새 발견 열하나 가운데 열이 닫혔고, 남은 하나는 받아들인 6시간이다. 새로 낸 것은 낮음 5였다. 상태 줄 항목의 `--then`이 가리키는 파일이 없을 때 그 항목 전체를 어둡다고 하는 것, 6시간 상한이 6시간 넘게 걸리는 호출에서 같은 문제를 다시 여는 것과 같은 세션을 연 다른 터미널의 대가가 문서에 없는 것, 쉼의 시계가 세션마다 하나라 늦게 넘긴 지시가 일찍 턴의 끝으로 표시되는 것, README의 지시 그림이 "답하기를 끈"을 빠뜨린 것이다. 리드의 6c99adc가 셋을 고치고(`--then`, 쉼은 지시마다 넘긴 시각 뒤로만 센다, README) 둘을 대가로 적었다(6시간은 ARCHITECTURE · GUIDE · D103의 보충에, 다른 터미널은 ARCHITECTURE와 D103의 보충에). 고치기 전에 새 시험 셋(`--then` 하나, 늦게 넘긴 지시 둘)이 붉은 것을 봤다. 검증자는 Claude Code가 호출이 도는 중에 주 세션의 `Stop`이나 `Interrupt`를 내는지와 프롬프트 레코드가 `UserPromptSubmit` 앞에 쓰이는지([실제 Claude Code](#실제-claude-code)), 함대가 클 때 훑기가 10초를 넘으면 표시를 읽기 전에 지시를 되돌리는지([규모와 기록](#규모와-기록))는 확인하지 못했다고 적었다.
- 출시 전 확인(2026-12-20): 어느 검증자의 diff에도 들지 않았던 0abf69a · 88b2209 · 6c99adc를 코드 렌즈가, 출시 커밋 26f2dd8의 이 기록을 기록 렌즈가 결론 없이 읽고, 렌즈마다 반박자가 다시 봤다. 코드는 낮음 4(확인 3, 판정 못 함 1)였다. doctor가 centaur의 `--then`이 부르는 사라진 파일을 두고 Status line 줄은 ok, Status line path 줄은 "이 상태 줄은 아무것도 보이지 않는다"고 함께 말한 것, 쉼의 시계를 잇는 시험이 쉼이 시작된 때를 넘기는 변이를 잡지 못한 것, 88b2209의 셈이 끝난 실행이 늘수록 열린 실행의 파일을 더 자주 보는 변이를 놓친 것, 그리고 Defender 질의가 임시 환경에서 답하지 못하면 보고에서 말없이 빠지는 것(Windows가 없어 판정 못 함)이다. 기록은 낮음 9(모두 확인)였다: 433bb7d · 파도 갈래의 몫과 CI 실패의 원인을 틀리게 적은 것, 다른 터미널의 대가가 GUIDE에도 있다고 한 것, 판정 못 한 함대 훑기를 엉뚱한 절에 건 것, 첫 화면이 마지막 고침을 아무도 읽지 않았다는 것을 말하지 않은 것, 끝난 출시 커밋의 CI를 아직이라고 한 것, 근거보다 센 말 넷, 한 사실을 여러 곳에 적은 것이다. 77b0fe5가 코드를, 이 절을 고친 커밋이 기록을 고쳤다. 코드는 고치기 전에 붉은 시험을 봤고(두 변이는 고친 시험에서 붉고 원래 코드에서 푸르다. 88b2209의 셈은 파일 ID를 2^53 너머로 흉내 낸 실행 8번에서 모두 통과했다), Defender는 답하지 않으면 보고에 "읽지 못함"을 적는다. 두 커밋은 독립 검증을 거치지 않았다([독립 검증을 거치지 않은 커밋](#독립-검증을-거치지-않은-커밋)).
- 77b0fe5에서 잰 측정 컨테이너의 결과와 26f2dd8의 CI는 [마지막 결과](#마지막-결과)에 있다. 26f2dd8은 이 문서와 훅 닫힘의 기록(18 파일)만 바꿨다.

### 0.6.0 칸과 결정 일지

0.6.0의 칸, 칸 데스크, 결정 일지를 지은 차례와 그 확인의 기록이다(2026-12-20–21, 가지 `claude/autopilot-060`, 초안 PR #24). 기준은 관제탑의 문을 조인 앞 부분(D111)의 마지막 커밋 3653041이고, 862d271이 판을 0.6.0으로 올렸다. 아래의 수와 사실은 코드 머리 8fc8ce4와 그 위에 이 문서들을 고친 커밋의 것이다(2026-12-21). 그 커밋까지 이 판의 훅 닫힘은 기록하지 않았다(출시 커밋이 쓴다, D62). 0.5.3 뒤로 닫힘의 파일 가운데 바뀐 것은 `redact.js`와 `state.js`다.

- 지은 것(2026-12-20–21): 정책 키 `pilot.enabled`와 칸 폴더(6c6fb46), 보좌 세션의 메일 가림(18f7114, d54e550), 칸 id(52d6d54), 단의 표(b005d64), 일지 한 줄과 core의 순수성 검사(ff72f99, c2ad982), 자식 환경의 계약(0c12148, 5cbc5ff), 상태와 칩의 말(632f420), 결정 일지(e4c0538, 24b5223, eb9a99b), 칸 데스크(8d5889b, 4a82bf9), 관제탑의 조립과 경보(ff3a752, 41e00b7), 사람의 경로(36e1252, b5b9fa1), 사람의 결정 줄(fa749d2, c71f2f3), 페이지의 칩 · 팝오버 · 시트(f4f051f, a7d17ba, a1a47ff, 4cec0fd, 9e72674), 타임라인의 [결정](633e041, 862760e), README · GUIDE(2cf3fdf, cae41a5), 정리(29b1247, e86dc35, ef63aa1, d49bb43, a75af13, beffb8b), 문서(ef32ccc, 3b20f16), 칸 선언 줄의 되돌릴 수 있음(a110b83). 동작을 바꾼 코드 변경은 작성자가 고치기 전에 붉은 시험을 봤다고 보고했다. a110b83도 코드 변경이다: 칸 선언과 그 확인의 줄의 `impact.reversible`을 참으로 바꾸고 그 두 줄의 시험에 그 값을 보는 단언을 더했으며(고치기 전에 붉었다고 보고했다), 시험 이름 몇을 말로 고쳤다. 그 커밋은 아래 E2E(beffb8b)와 Windows CI(9e72674)보다 뒤다. 코드와 시험의 이름과 주석만 바꾼 29b1247, 그리고 문서만 바꾼 커밋(2cf3fdf, cae41a5, ef32ccc, 3b20f16)에는 붉은 시험이 없다. 변경마다 과제 검토자가 과제의 요구와 그에 대한 판정, 작성자의 보고(확인되지 않은 주장으로)와 함께 diff를 읽었고, 중요한 지적은 뒤따르는 커밋이 고쳤다.
- 칩이 선 머리(D80의 보충): f4f051f의 CI에서 Windows E2E 하나가 실패했다([50707836853](https://github.com/d-j-lee/centaur-tower/actions/runs/50707836853), 383개 가운데 379 통과 · 3 건너뜀 · 1 실패). 칩이 선 머리가 560×800에서 두 줄이 되어(50 → 80 px) 대기열이 30 px 내려갔고, 1366px 한국어에서 계정 띠가 둘째 묶음을 잃었다. 측정 컨테이너의 글꼴로는 지나갔다. 4cec0fd가 1600px 아래에서 브랜드의 둘째 낱말을 칩에 내주게 했고, 그 고침의 확인 검토가 1600px 이상에서도 칩이 머리를 늘리는 것을 띠를 넣어 재현했다(영어 1600px, 멈춤의 띠, 머리 48 → 68 px). 9e72674가 칩이 서 있는 동안 브랜드를 어느 폭에서나 "Centaur"로 두고 단의 이름은 2240px부터 그리게 했다. 그 문턱은 9e72674의 작성자가 잰 것이다: 가장 긴 계정 띠(다른 날 풀리는 멈춤과 알려진 모든 한도)를 두 언어로, 한글을 145%로 키운 글꼴까지 넣어 재니, 영어 1920px에서는 가장 긴 두 띠에 자리가 모자랐고(−17.5 px, −64.8 px), 2200px에서 처음 40 px 넘게 남았으며(44.1 px), 2240px부터는 84.1 px 넘게 남았다. 그 고침의 확인 검토가 390–3840px를 두 언어, 100% · 145% 글꼴, 띠 여섯 가지로 다시 재어 머리가 늘지 않는 것, 2240px부터 가장 좁은 여유가 84.1 px(Windows의 스크롤 막대가 서면 약 67 px)인 것, 정책이 꺼진 머리가 2cf3fdf와 픽셀까지 같은 것(48가지 모두)을 봤다고 보고했다.
- CI: 9e72674의 실행은 여섯 잡이 통과했다(PR #24, [50726445837](https://github.com/d-j-lee/centaur-tower/actions/runs/50726445837), 2026-12-21). `check`는 Node 22와 26에서 단위 3,370개 가운데 3,351 통과 · 19 건너뜀, `render`는 둘 다 264/265(todo 1), E2E는 389개 가운데 386 통과 · 3 건너뜀, 그리고 `install`. 그 E2E에 칩이 선 머리의 시험(390–1920px, 1600px와 2240px 양쪽의 계정 띠, 다른 날 풀리는 멈춤까지, 두 언어)이 든다. 그 앞의 3653041, 41e00b7, 4cec0fd의 실행도 통과했다. 그 뒤로 푸시한 머리 1aed133([50809210302](https://github.com/d-j-lee/centaur-tower/actions/runs/50809210302), 2026-12-21), 2475437([50885273920](https://github.com/d-j-lee/centaur-tower/actions/runs/50885273920), 2026-12-21), 2c361ad([50923967442](https://github.com/d-j-lee/centaur-tower/actions/runs/50923967442), 2026-12-21), 89eee4b([51013030540](https://github.com/d-j-lee/centaur-tower/actions/runs/51013030540), 2026-12-22)의 실행도 Windows 여섯 잡(`check` Node 22 · 26, `render` Node 22 · 26, `e2e`, `install`)이 모두 통과했다. CI는 푸시한 머리에서만 돌아, 그 사이의 커밋은 그 자리에서 돌지 않았다.
- 독립 검증(D11, 2026-12-21): 3653041..3b20f16을 맥락을 공유하지 않은 네 렌즈가 결론 없이 읽었다. 렌즈는 권위와 안전, 정책을 켠 사람의 화면과 무결성, 문서와 코드, 정책을 켜지 않는 사람이다. 발견은 35개였고 높음 이상은 없었다: 권위 8(중간 2), 켠 사람 9(중간 2), 문서 12(중간 2), 켜지 않는 사람 6(중간 1). 28개는 재현 스크립트나 실행으로 보였고(PROVED) 7개는 추론이다. 중간은 일곱이다: 도는 동안 바깥에서 사슬을 바르게 이어 덧붙인 사람의 줄이 드러나지 않고 다음 시작도 받아들인 것, 메일 가림이 ASCII 주소만 알아 비ASCII 이름 · IDN · `%40` · 따옴표 이름이 나간 것, 시작할 때의 검사가 옮긴 파일 안을 보지 않은 것, [결정]과 그 띠가 옮긴 파일을 읽지 않은 것, 시작할 때의 경보가 페이지의 배너와 나중에 붙은 관제 터미널에 보이지 않아 GUIDE의 말과 어긋난 것, 그리고 두 렌즈가 따로 찾은 하나: 박동 시험이 벽시계 400 ms 안의 박동 수를 단언해 부하 아래 `npm run check`가 가끔 실패한 것이다. 낮음 가운데에는 `--no-auth`의 줄, 깊게 중첩한 줄의 500, 따옴표 글의 출처 표, 자식 환경의 플랫폼 · 폴더 · `ANTHROPIC_CUSTOM_HEADERS`, 칸의 `state.json`에 넣은 부푼 모르는 키, 꺼진 사람의 일지 읽기 · 헛계산 · 건강의 정책 두 번 읽기, 페이지의 꺼짐 · 켜짐 · 이름 칸 · 단 목록, 이 기록과 README · D112 · GROUND-TRUTH의 말, 시험 이름의 계획 번호, 그리고 훅 닫힘의 `state.js`가 이 판에서 아무도 쓰지 않는 칸 파일 `points.json`의 이름을 받는 것이 들었다. 이 가운데 `state.json`의 키는 1c4ab1a가 고쳤고(아래), `points.json`은 고침에 들지 않았다. 켜지 않는 사람의 렌즈는 정책이 없거나 꺼진 관제탑에서 페이지의 픽셀, 훅의 출력과 종료 코드(두 트리에서 432번), 터미널 화면, SSE 이벤트, 상태 디렉터리가 3653041과 같고, 페이지가 모듈 둘(`pilot.js`, `strings/pilot.js`)을, 상태 줄이 문구 파일 하나를 더 불러오며, 훅 · 상태 줄 · 건강의 시간 비율이 소음 안이라고 적었다. `growth.test.js`의 흔들림은 코드가 아니라 새 프로세스의 첫 표본에서 온다고 적었다.
- 고친 것(2026-12-21): 발견을 묶음으로 나눠 고쳤다. 코드 묶음마다 작성자가 고치기 전에 붉은 시험을 봤다고 보고했고, 묶음마다 재검토자가 그 묶음의 요구와 그에 대한 판정, 작성자의 보고(확인되지 않은 주장으로)를 받아 diff와 그 트리를 다시 읽었다. 페이지 묶음 밖의 재검토는 재현 스크립트도 돌렸다. 재검토가 새로 찾은 결함은 다음 커밋이 고쳤다. 커밋과 그 재검토는 이렇다.
  - 페이지 74319c0. 재검토는 일곱 항목을 모두 닫았다고 보고 새 중요를 찾지 않았다. 작은 넷(포커스, 센 수의 라이브 영역, 배너를 다시 읽음, 여러 지금 단)은 [오토파일럿](#오토파일럿)의 한계에 있다.
  - 메일 가림과 자식 환경 e4b130a · 22a2667 · 37ea823. 재검토는 네 항목을 닫았다고 보고 작은 넷을 찾았다: 빈 이름이 든 도메인(`kim@corp..example`)을 더는 가리지 않는 회귀, JSON의 `":"`를 넘는 따옴표 이름, 주소 없는 비ASCII 글이 몇 배 느려진 것, 주소 앞에 붙여 쓴 한글·한자. 66a7952가 앞의 셋을 고쳤고 넷째는 조이는 쪽으로 두었다. 66a7952의 재검토는 셋을 닫았고, 더한 고침(주소 바로 뒤의 `@`와 도메인)을 건전하다고 보았으며, 작은 둘을 남겼다(글자 · 숫자 · `\` 바로 뒤에서 여는 따옴표 이름, 주소가 든 글에서 따옴표를 보는 비용).
  - 결정 일지 aa686e2 · 7d65cab. 재검토는 여덟 항목을 닫았다고 보고 새 중요 둘을 찾았다: 관제탑이 스스로 옮긴 파일을 끊김으로 읽는 것, 도는 동안 읽는 옮긴 파일을 다시 보지 않는 것. 12ba1e5가 고쳤다. 그 재검토는 둘을 닫았고 새 중요 하나를 찾았다: 시작할 때 본 옮긴 파일 가운데 번호가 지금 파일의 첫 seq 이상인 것을 걷지 않는 회귀. 43683f2가 고쳤고, 그 재검토는 새 중요를 찾지 않았다.
  - 관제탑 · 경로 · 시험 c05d8d5 · 7367cba · 1a4520b. 박동 시험은 박동 간격을 여섯 배로 늦춘 실행에서 옛 시험이 실패하고 새 시험이 통과했고, `growth()`는 부하 아래 40번에 2번 실패하던 것이 60번에 0번이 되었다(1a4520b). 재검토는 여덟 항목을 닫았다고 보고 새 중요 하나를 찾았다: 정책이 꺼진 채 시작한 관제탑이 그사이 바깥에서 덧붙인 줄과, 읽지 못하던 일지를 바꿔 넣은 사슬을 받아들이는 것. 51a5bb6이 그것을 고쳤다: 꺼진 동안에도 열 때 파일의 모습만 적고 첫 검사에서 견준다.
  - 51a5bb6. 결정 일지 고침을 관제탑 고침 위에 합치고 위의 고침을 지었으며, 단위 시험의 출력이 1 MiB를 넘어 `scripts/check.js`가 요약 없이 끝나던 것을 고쳤다(출력 버퍼). 그 재검토(1a4520b..51a5bb6)는 합침과 덧붙임을 닫았다고 보고 새 중요 하나를 찾았다: 꺼진 동안 같은 inode로 자란 지금 파일을 덧붙임으로 읽어, 열 때의 크기 앞에 놓인 위조 줄을 보증된 줄로 보이는 것. a2c7ce9가 그것을 고쳤다: 꺼진 동안의 어떤 바뀜이든 그 파일의 첫 줄부터 바깥 바뀜이고, 찾은 끊김마다 경보가 난다.
  - a2c7ce9. 그 재검토는 그 고침을 닫았다고 보고 새 중요 하나를 찾았다: seq가 그 파일이 시작하는 seq보다 앞인 줄이 보증된 줄로 보이는 것(넘긴 일지에서는 이 고침이 51a5bb6보다 나쁘게 했다). 작은 셋도 남겼다: 꺼진 동안 가장 최근에 옮긴 파일을 지우면 `missing` 경보가 하나 더 나는 것, 끊김이 셋 이상이면 페이지가 가운데 것을 보이지 않는 것, 배너의 열쇠가 파일을 빼는 것. d344aa8이 그것을 고쳤다: 관제탑이 쓰지 않은 줄의 끊김을 그 줄들이 가진 가장 낮은 seq에 두고, 1 아래로는 가지 않는다.
  - 칸의 `state.json` 1c4ab1a(권위 렌즈의 낮음 하나). 그 재검토는 닫았다고 보고 새 중요를 찾지 않았다(200 MB 키로 시작이 1 ms, 메모리가 늘지 않음). 작은 하나: 게이지의 세션 맵이 요청 본문 한도에 가까우면 정당한 파일도 64 KiB를 넘을 수 있다(그때는 시작할 때의 규칙으로 간다).
  - d344aa8. 그 재검토는 그 고침을 닫았다고 보고 새 중요를 찾지 않았고, 전부터 있던 결함 둘을 찾았다: 관제탑이 꺼진 동안 끼워 넣은, seq가 어긋났지만 파일의 시작보다 앞은 아닌 줄이 보증된 줄로 보이는 것(중요), seq로 잇는 [더 보기]가 정직한 줄을 빠뜨리고 몇 줄을 두 번 보이는 것(작은 것).
  - 8fc8ce4. d344aa8의 재검토가 찾은 둘을 고쳤다: 보증의 표시는 사슬을 걷는 자리로, 쪽은 자리로 잇는다(작성자는 새 시험 22개 가운데 19개가 d344aa8에서 붉었고, 재현 스크립트에서 위조 줄이 보증되지 않고 451줄이 한 번씩 나왔다고 보고했다). 그 재검토는 그 둘을 닫았다고 보고 새 중요를 찾지 않았다: 앞의 재현 아홉 가지에서 보증된 위조 줄이 없었고(앞 줄을 바르게 잇는 위조 줄은 사슬에 열쇠가 없어 보증되고, 밀려난 정직한 줄이 표시된다), 실제 관제탑이 10,491줄을 쓴 일지에서 잘못 표시된 줄이 없었으며, 쪽 크기 1부터 12까지 빠지거나 두 번 나온 줄이 없었고, 300 · 위조 1 · 150줄의 일지에서 451줄 모두에 닿았으며, 꼴이 틀린 `before` 31가지가 모두 200으로 답했고, 시작할 때의 검사는 d344aa8의 0.94–1.02배였다. 작은 넷을 남겼다: 끼워 넣은 줄 뒤로 관제탑이 두 번째로 옮긴 파일의 관제탑 줄이 다음 시작까지 보증된 줄로 보이는 것, 배너가 끊긴 곳을 seq로 말하고 표시는 자리를 따르는 것, [더 보기]가 다시 읽는 사이에 칸을 바꾸면 앞 칸의 쪽이 서는 것, `web/js/api.js`의 낡은 설명. 앞의 셋은 [오토파일럿](#오토파일럿)의 한계에 있고, `api.js`의 설명은 2ebb0d3이 고쳤다(2026-12-22).
  - 문서 177bb53. 그 검토는 명세와 어긋난 중요 둘(이 기록이 a2c7ce9를 빼고 51a5bb6 위의 트리에 묶인 것과 고친 커밋의 재검토를 잘못 적은 것, 재검토가 작성자의 보고를 받은 것을 적지 않아 그 독립성을 부풀린 것)과 작은 여덟을 찾았다. 이 문서들을 고친 커밋이 그것과 위 코드 커밋들의 사실을 적었다.
  - 재검토가 받아들여 고치지 않은 작은 것은 [오토파일럿](#오토파일럿)과 [마스킹](#마스킹)의 한계에 있다.
- 측정 컨테이너(Node 22.23.5, 2026-12-21): E2E `npm run e2e`는 beffb8b의 트리에서 389/389(05:24–05:29 UTC, `HOME`·`CENTAUR_HOME`·`CLAUDE_CONFIG_DIR`·`TMPDIR`를 새 임시 폴더에 두고). 고친 묶음의 작성자들이 같은 격리로 돌린 E2E는 `pilot.test.js` 19/19(74319c0, 7d65cab, 1a4520b, 51a5bb6, a2c7ce9, d344aa8)와 20/20(8fc8ce4, 새 시험 하나), `view.test.js` 7/7과 `layout.test.js` 20/20(74319c0, 7d65cab)이다. 정합성 검사와 단위 테스트 `node scripts/check.js`는 8fc8ce4 위에 이 문서들을 고친 트리에서 종료 0이었다: 구문 462 파일, 훅 이벤트 10, 훅 닫힘 18 파일(0.5.3 뒤로 바뀌었고 0.6.0은 기록하지 않음), UI 문자열 키 2,112개, 스타일시트 규칙 956개, 문서 26 파일의 상대 링크 1,353개(절로 가는 것 1,141), 판 고정 6곳, 단위 테스트 3,482개 가운데 3,481 통과 · 1 건너뜀.

### CI

무엇을 어디서 돌리는지는 [검증의 층](#검증의-층)에 있다. 여기에는 실행에서 본 것을 적는다.

#### 실행

CI는 `main`으로의 push와 풀 리퀘스트에서만 돈다. 2차는 풀 리퀘스트 #2의 가지(feat/phase2), Node 22·26 행렬은 #3(feat/node26-live), 실측 스크립트는 #4(feat/live-measure), 3차는 feat/stage3의 풀 리퀘스트로 돌았다. 0.4.0은 feat/stage3(#6–#8), docs/ladder-headless(#9), feat/dj-gyeol-a(#11), feat/dj-gyeol-2(#12), fix/findings-f1-f6(#13), feat/dj-gyeol-3(#14)의 풀 리퀘스트로, 0.5.0은 release/0.5.0의 풀 리퀘스트(#17)로 돌았다. 다음 push에 취소된 실행은 세지 않는다. 실패한 실행의 원인은 아래 [CI가 잡은 결함](#ci가-잡은-결함)과 [흔들린 테스트](#흔들린-테스트)에 있고, 마지막으로 열 잡이 통과한 실행은 [마지막 결과](#마지막-결과)에 있다. 2차의 실행은 33f9e50까지 17번이었다: 첫 시도에 모든 잡이 통과한 것 10번, 재실행에서 통과한 것 2번, 실패 3번, 취소 2번.

0.4.0의 마지막 결과는 4a5fd32의 실행([47812081498](https://github.com/d-j-lee/centaur-tower/actions/runs/47812081498), 2026-12-07)이다: 단위 테스트는 ubuntu의 Node 22와 26에서 2,079개 모두 통과, windows의 Node 22와 26에서 2,062 통과·17 건너뜀. 그림은 네 잡 모두 191/192(todo 1). E2E는 ubuntu 313/313, windows 310 통과·3 건너뜀(관제 터미널의 pty 둘, POSIX에만 있는 SIGSTOP 하나). 측정 컨테이너에서는 4a5fd32의 트리에서 단위 2,079개 가운데 2,078 통과·1 건너뜀(Node 22.23.5), E2E 313/313(Node 26.14.0), 258b5a8에서 그림 191/192였다. 0.4.0을 내는 #14의 가지에서 4a5fd32가 열 잡 모두 첫 시도에 통과했고, 문서만 바꾼 1ab08fd도 그렇다([47813759189](https://github.com/d-j-lee/centaur-tower/actions/runs/47813759189)). 그 앞의 4371b62([47805048942](https://github.com/d-j-lee/centaur-tower/actions/runs/47805048942)), 806c443([47802491161](https://github.com/d-j-lee/centaur-tower/actions/runs/47802491161))과 a9f3c86([47799509457](https://github.com/d-j-lee/centaur-tower/actions/runs/47799509457))도 첫 시도 통과, 258b5a8은 windows·Node 22의 `check` 하나가 실패했다([47796779571](https://github.com/d-j-lee/centaur-tower/actions/runs/47796779571), [CI가 잡은 결함](#ci가-잡은-결함)의 큰 파일 ID). 0.3.0 뒤 `main`에 합친 묶음의 push 실행: #6–#9의 2bd57ed([47700712972](https://github.com/d-j-lee/centaur-tower/actions/runs/47700712972)), #11의 ac61c3d([47725896691](https://github.com/d-j-lee/centaur-tower/actions/runs/47725896691)), #12의 4647ab0([47771134371](https://github.com/d-j-lee/centaur-tower/actions/runs/47771134371))은 열 잡이 통과했고, #13의 1d71a73([47778176821](https://github.com/d-j-lee/centaur-tower/actions/runs/47778176821))은 windows E2E의 `band.test.js` 하나가 정리 차례에서 실패했다([흔들린 테스트](#흔들린-테스트)). 0.3.0의 `main` bb3208e는 [47681726309](https://github.com/d-j-lee/centaur-tower/actions/runs/47681726309)다. 0.5.0의 실행은 [0.5.0의 파도](#050의-파도)에 있다.

#### CI가 잡은 결함

**Node 20의 문자 묶음 분할.** ec7c26b의 `check`(ubuntu, Node 20)가 편집기의 증가율 가드에서 실패했다: 40,152자에 212 ms, 10,164자에 17 ms(한도 11.9배, 상한 5,000 ms)([실행 47230794444](https://github.com/d-j-lee/centaur-tower/actions/runs/47230794444)). 원인은 Node 20의 `Intl.Segmenter`가 받은 글 길이의 제곱으로 시간이 드는 것이고, 잰 값과 고친 법은 D51에 있다. d437fee가 `web/js/graphemes.js`로 조각마다 나누게 고쳤다. 같은 가드와 편집기 코드는 544e72b부터 ec7c26b까지 바뀌지 않았고 그동안 Ubuntu · Node 20 실행 일곱 번에서 통과했다. 가드는 제곱의 작업을 늘 잡지는 않는다(D21의 대가). 60c66f0이 `growth()`가 두 크기를 번갈아 재게 했다. 그 메시지는 몰아서 재면 제곱의 작업이 시드 2,000개 가운데 7–28%에서 통과했고 번갈아 재면 0.3–6%였다고 적는다. 지금 지원하는 Node는 22부터다(D59).

**Windows 러너에서 끝나지 않는 실행.** ec7c26b와 6e25e84에서 Windows `check`가 끝나지 않았다. ec7c26b에서는 56분쯤 아무것도 찍지 않다가 다음 push에 취소됐고, 6e25e84에서는 잡이 20분 한도에 닿아 취소되고 보고 단계는 돌지 않았다([실행 47238318108](https://github.com/d-j-lee/centaur-tower/actions/runs/47238318108)). 상태 줄의 `--then`을 의심한 77f9c86은 원인이 아니었다. 진단 가지(bf4d28e)에서 테스트 파일 86개를 파일마다 180초 한도로 하나씩 돌리자 85개가 통과하고 `assist-tower.test.js`가 시간을 넘겼다([실행 47241589377](https://github.com/d-j-lee/centaur-tower/actions/runs/47241589377), 2026-12-04 01:14). 그 안의 "the tower's stop ends an assisting run in flight"는 192 ms에 실패했고, 가짜 `claude`는 180초 뒤에도 살아 있었다. 원인은 D53에 있다: 그 테스트(ae3ee0e)가 PATH를 가짜 디렉터리 하나로 좁혔고, `stopTree`가 그 PATH에서 `taskkill`을 찾지 못한 오류를 삼켰다. de0187e가 `taskkill.exe`를 System32에서 찾고, 끄지 못하면 자식 하나라도 끄고, 테스트가 가짜를 pid로 끄게 했다. b7aeae7(있는지 먼저 보고, 5초를 주고, 끝난 자식에는 부르지 않음)과 6506dc9(실제 프로세스 테스트에 손자를 둠)가 뒤따랐다. a5bad87이 단위 테스트를 `tee`로 흘려, 끝나지 않는 실행도 어디까지 갔는지 로그에 남게 했다. a5bad87부터 33f9e50까지 Windows `check`는 모든 실행에서 통과했다.

**Windows의 작업 공간 목록.** 221836f와 d3505fe의 Windows `check`가 `readTouched`·`samePlace`·목록 테스트에서 실패했다([실행 47117949192](https://github.com/d-j-lee/centaur-tower/actions/runs/47117949192), [47120069579](https://github.com/d-j-lee/centaur-tower/actions/runs/47120069579)). d3505fe(항목의 종류를 `lstat`으로 정함)와 147e20c(Windows가 그대로 읽는 `\\?\` 표기로 비교)가 고쳤다. Node 20이 링크와 디렉터리 가운데 무엇을 잘못 분류했는지는 모른다. Node 20 Windows의 `link_outside` 목록 이상은 [ARCHITECTURE의 작업 공간 절](ARCHITECTURE.md#작업-공간과-마크다운)에 있다.

**자식 프로세스에 넘긴 Windows 경로.** cdcd322의 Windows `check` 둘(Node 22·26)이 `s3-l1-hook-load.test.js`의 상태 디렉터리 테스트에서 실패했다([실행 47556103229](https://github.com/d-j-lee/centaur-tower/actions/runs/47556103229)). 테스트가 자식 프로세스에 `import('D:\…\paths.js')`를 넘겼고, Windows의 ESM 로더는 `d:`를 URL의 스킴으로 읽어 거절한다. 4960142가 `pathToFileURL`로 넘기게 했고, 4960142의 실행에서 두 잡이 통과했다. 제품 코드는 아니다.

**c4e5fda의 다섯 잡.** c4e5fda의 실행([47349577369](https://github.com/d-j-lee/centaur-tower/actions/runs/47349577369), 2026-12-04 14:01–14:08 UTC)에서 열 잡 가운데 다섯이 실패했다. 그 앞 bc2a6f1의 Windows 잡 셋은 c4e5fda의 push에 취소되었으므로, W3 첫 수정 라운드가 더한 테스트가 Windows에서 처음 돈 실행이었다.

- Windows `check` 둘(Node 22·20): `coherence.test.js`의 "a fixture works in the background"와 `snap-lite.test.js`. 원인은 하네스였다. 픽스처는 세션 프로세스의 시작 시각을 제 시계로 적고, 시작 시각을 읽을 수 없는 Windows에서 인덱스는 그것을 호스트의 가동 시간과 견준다. 부팅한 지 20분이 안 된 러너에서는 20분 전에 시작했다는 프로세스가 기계보다 먼저 시작한 것이 되어 사라졌다. Linux에서 `/proc`을 막고 가동 시간을 300초로 둔 시뮬레이션이 같은 두 실패를 냈다. 6ebee26이 하네스의 모든 인덱스(관제탑, `glance`, `watch`, `cockpit`)에 하루의 가동 시간을 준다. 같은 시뮬레이션으로 단위 테스트 전체를 돌리자 다섯 개가 더 실패했는데, 모두 잠금을 쥔 자식 프로세스는 `/proc`을 읽고 부모만 읽지 못하는, 실제로는 없는 섞인 플랫폼에서 생긴 것이었다.
- Ubuntu `check`(Node 22): "edits that fail while many others are still out are taken back in time that grows with their number, not its square"가 12.5배(한도 12배)로 실패했다. `retractEdit`가 실패한 편집의 변경을 배열에서 찾아 잘라 내느라(`findLastIndex`, `lastIndexOf`, `splice`) 일이 편집 수보다 빨리 늘었다. 러너에서는 편집이 4배일 때 438 ms 대 35 ms였다(그 잡의 로그, 62cf13c의 메시지). 입력이 4배일 때 선형은 4배, 한도는 12배, 제곱은 16배라서 그 사이의 일은 러너에 따라 통과하기도 했다. 62cf13c가 철회를 표시만 하고 다음에 읽을 때 한 번에 치우게 했고, 테스트는 입력을 8배로 넓혔다(선형 8배, 한도 24배, 제곱 64배). 넓힌 테스트는 고치기 전 코드(81cba02)에서 1,245 ms 대 33 ms, 37.7배로 실패했다고 62cf13c에 적혀 있다.
- Windows `render`(Node 22): `watch --demo, wt 60→120→80`에서 낡은 꼬리말 행이 기록에 남았다. 화면은 리사이즈를 기다렸다가(60 ms) 받아들이는데, 그 사이에 그린 프레임이 터미널이 이미 다시 접은 꼬리말을 옛 행 수로 셌다. 기다리는 동안 그리게 만든 테스트(편집기가 있을 때와 없을 때, 화면의 60 ms 지연)가 고치기 전에 16개 모두 실패했다고 2849fea에 적혀 있다. 2849fea가 기다리는 동안 주 화면의 프레임을 미룬다.
- Windows E2E: B6은 Windows 클립보드가 줄 끝을 CRLF로 돌려주어 실패했다. 제품은 LF로 쓴다. 319a9ab가 비교할 때 줄 끝을 맞춘다. B-L5는 메모 칸으로 가는 키(`m`)가 덱이 그려지는 사이에 와서 사라진 것으로 보이고, 둘째 수정 라운드의 B2-2(5680c51)가 그 키를 고쳤다.

다섯 잡은 고친 뒤 처음 돈 d9d0cc8의 실행([47489021588](https://github.com/d-j-lee/centaur-tower/actions/runs/47489021588))에서 모두 첫 시도에 통과했다. 다만 B6 말고는 모두 실행마다 나기도 하고 안 나기도 하는 실패였다(부팅한 지 얼마 안 된 러너, 한도 근처의 증가율, 창 크기 변경과 그리기의 경합, 덱이 그려지는 사이의 키). 그래서 한 번의 통과는 고쳤다는 증거로 약하고, 고친 근거는 위의 각 항목에 적은 것이다.

**가동 시간을 받지 않은 테스트.** 52c61e0의 ubuntu `check`(Node 26)와 fd9455e의 ubuntu `check` 둘(Node 22·26)이 다른 세션 줄을 보는 단위 테스트("the others line names each session that waits and why …")에서 실패했다. 그 테스트의 세션은 이 프로세스로 살아 있다고 적혀 있는데, `runWatch`의 인덱스는 테스트의 가짜 시계가 아니라 기계의 실제 가동 시간과 견주었다. 부팅한 지 몇 분 안 된 러너에서는 세션이 부팅보다 먼저 시작한 것이 되어 살아 있지 않았고, 다른 세션 줄이 비었다. 위 c4e5fda의 Windows `check`와 같은 꼴의 원인이다. 리드가 `os.uptime()`을 60초로 두고 단위 테스트 전체를 돌리자 이 테스트 하나만 실패했다. a264b0c가 그 테스트에 시계에 맞는 가동 시간을 준다. 테스트만 바꿨다.

**Windows에서 다시 푼 절대 폴더.** fd9455e의 Windows `check` 둘(Node 22·26)이 테스트 다섯에서, a264b0c의 Windows `check`(Node 26)가 넷에서 실패했다. 넷은 `watch`의 읽는 범위, 12시간 넘게 움직이지 않은 세션을 놓는 것, 일하는 서브에이전트를 다시 읽는 것, 읽는 중 행의 테스트이고, 다섯째는 위의 가동 시간이다. `runWatch`가 폴더를 `path.resolve`로 다시 풀어, Windows에서 테스트의 `/work/shop-api`가 `D:\work\shop-api`가 되었다. 그것을 Claude Code처럼 이름 지으면 다른 프로젝트 이름이라 범위가 아무것도 받지 못했고, `watch`가 모든 프로젝트를 읽었다. 43bc77a가 절대 폴더를 적힌 그대로 쓰고(`watchFolder`), `path.win32`로 견주는 단위 테스트를 더했다. 제품의 `watch`는 지금 디렉터리에 서므로 그 폴더는 이미 그 OS의 절대 경로이고, 다시 풀어도 바뀌지 않는다(코드를 읽은 추론). 43bc77a의 실행에서 열 잡이 통과했다.

**Linux의 `/proc`에 기댄 기대값.** 7baee9b의 Windows `check` 둘(Node 22·26)이 물결 B의 정합성 테스트 하나("a terminal that words a fact beside the state otherwise …")에서 실패했다([실행 47610586130](https://github.com/d-j-lee/centaur-tower/actions/runs/47610586130)). 그 테스트는 관제 터미널의 C 행에서 읽은 상태의 근거를 '관찰'로 못 박았다. 하네스는 살아 있는 픽스처를 이 테스트 프로세스의 pid로 적는데, 프로세스의 시작 시각(`procStartOf`)은 Linux의 `/proc`에서만 읽힌다. 그래서 Windows와 macOS에서는 그 pid가 세션의 것인지 가릴 수 없고, 살아 있는 픽스처의 상태는 모두 '추정'이다. 다른 비교는 행이 정한 사실(`truthOf`)과 맞추므로 통과했다. cd474ec가 실제 줄은 행의 근거와 맞추고, 압축의 추정 표시를 상태의 추정으로 읽지 않는지는 테스트 안에서 만든 줄로 본다. 측정 컨테이너에서 `/proc/<pid>/stat`을 읽지 못하게 해 같은 실패를 재현했고, 고친 뒤에는 그 조건과 보통 조건 모두 통과한다. 같은 조건으로 단위 테스트 1,933개를 모두 돌리면 실패는 하나다. AssistLog 잠금 테스트인데, `/proc/self/stat`이 있을 때만 실제 프로세스 표를 보는 그 테스트의 가드를 이 흉내가 속인 것이다.

**2분 전에 시작한 일하는 세션.** 7baee9b의 Windows E2E가 프롬프트 풀 테스트("the pool is on the briefing …")에서 실패했다. 첫 스트립을 8초 기다리다 시간이 넘었고, 페이지는 두 세션을 모두 쉬는 중으로 보였다(같은 실행). `notes.test.js`와 `notify.test.js`의 `working()`은 2분 전에 시작한 세션이라, 마지막 기록이 꼬리로 작업 중을 추정하는 120초(`TIMING.activeMs`)의 899 ms 안에 있었다(잰 값). 픽스처를 쓴 뒤 관제탑이 처음 보기까지 그보다 오래 걸리면 두 세션이 쉬는 중이 되고, 쉬는 중 구역은 접힌 채 시작해 스트립이 보이지 않는다. 관제탑을 1.5초 늦게 띄우면 Linux에서도 같은 시간 초과가 난다. e38a317이 세 픽스처를 20초 전 시작으로 옮겼고, 늦춘 실행도 통과하며 두 파일 전체가 39/39다. 이 실행의 Windows E2E 로그에 `ERR_NO_BUFFER_SPACE`는 없다.

두 수정 뒤 e38a317의 실행([47611488328](https://github.com/d-j-lee/centaur-tower/actions/runs/47611488328))에서 열 잡 모두 첫 시도에 통과했다.

**글꼴에 기댄 줄 수와 포커스를 읽은 때.** 9ab6d5a([47633126582](https://github.com/d-j-lee/centaur-tower/actions/runs/47633126582))와 c887cee([47633967398](https://github.com/d-j-lee/centaur-tower/actions/runs/47633967398))에서 E2E가 실패했다. 측정 컨테이너에서는 통과한 테스트들이다. 덱 머리의 단추가 1024 px에서도 한 줄이라고 못 박은 `layout.test.js`의 테스트는 두 실행의 ubuntu와 windows E2E 네 잡 모두에서 실패했다. fc24460의 메시지는 원인을 둘로 적는다: 러너의 더 넓은 글꼴이 영어의 "Mark as reviewed"와 "Copy resume command"를 두 줄로 밀었고, 셸 메뉴의 flex 기준이 8em이라 6em까지 줄 수 있는데도 먼저 줄을 바꿨다. fc24460이 기준을 6em으로 내리고, 테스트는 줄 수 대신 규칙(단추와 가장 좁은 메뉴가 칸에 들지 않을 때만 두 줄)을 본다. 흐름 탭이 보고의 턴에 키보드 포커스를 주는지 본 `density.test.js`의 테스트는 세 잡(9ab6d5a의 ubuntu, c887cee의 둘)에서 실패했다. 다른 탭에서 오면 턴과 보고가 한 번에 그려지고 포커스는 그린 뒤의 효과에서 온다. 테스트가 처음 그린 프레임에서 읽은 것으로 보지만, 측정 컨테이너에서 CPU를 6배 늦춰도 재현하지 못해 추론이다. 테스트는 포커스를 3초까지 기다린다. 네 로그에 `ERR_NO_BUFFER_SPACE`는 없다. fc24460의 실행([47635192745](https://github.com/d-j-lee/centaur-tower/actions/runs/47635192745))에서 열 잡이 첫 시도에 통과했다.

**Windows의 큰 파일 ID.** 258b5a8의 `check`(windows, Node 22)가 이어 읽기 테스트에서 실패했다([47796779571](https://github.com/d-j-lee/centaur-tower/actions/runs/47796779571)). 옆으로 치운 트랜스크립트 자리에 새로 쓴 파일을 같은 파일로 보고, 옛 파일이 끝난 30바이트부터 읽었다. 같은 커밋의 Node 26 잡은 통과했고, #13의 실행([47776754270](https://github.com/d-j-lee/centaur-tower/actions/runs/47776754270))에서도 통과한 테스트다. 까닭은 NTFS 파일 ID가 2^53 이상일 때 Node의 기본 `stat`이 주는 수로는 이웃한 두 ID가 같은 수가 될 수 있는 것이다([ARCHITECTURE의 이어 읽기](ARCHITECTURE.md#인덱스)). 러너의 ID가 실제로 그렇다는 것은 806c443의 실행([47802491161](https://github.com/d-j-lee/centaur-tower/actions/runs/47802491161))에서 테스트가 남긴 진단 줄로 확인했다. Node 26 잡의 치운 파일과 새 파일은 12384898975576406과 11821949022155095(순번 44와 42, 이웃한 레코드 307542와 307543), Node 22 잡의 것은 9288674231612238과 9007199254901584(순번 33과 32, 레코드 160590과 160592)였다. 순번 32–63에서 수의 눈금은 2라서(64부터 4, 128부터 8), 순번이 같으면 이웃한 두 레코드가 같은 수가 될 수 있다(예: 307543과 307544). 4371b62([47805048942](https://github.com/d-j-lee/centaur-tower/actions/runs/47805048942))와 4a5fd32([47812081498](https://github.com/d-j-lee/centaur-tower/actions/runs/47812081498))의 실행에서도 여덟 ID가 모두 2^53을 넘었다(순번 35–166). 실패한 실행의 두 ID는 남지 않았으므로 그때 둘이 같은 수였다는 것은 추론이다. 그런 ID를 흉내 낸 테스트 도우미(`wideFileIds`)로는 Linux에서 같은 실패가 같은 줄(`[3,'w":2}']`)로 재현됐다. a9f3c86이 파일 ID를 온전한 수로 견주게 고쳤다(이어 읽기, 작업 공간 보기의 확인, 훅 오류 기록, `State.stamp`). 806c443은 그 독립 검증이 찾은 경쟁(두 번째 물음 사이에 사라진 파일)을 고치고, 진단 줄을 Windows에서 늘 남기게 했다.

**Git Bash가 넘기지 않은 `TZ`.** 526479a의 Windows `check` 둘이 `ci.test.js`의 먼 시간대 시험 둘에서 실패했다([실행 49308361566](https://github.com/d-j-lee/centaur-tower/actions/runs/49308361566)). 시험의 스텁이 단계의 오프셋 식을 `TZ=<시간대> node -p`로 돌렸는데, Git Bash에서 `TZ`를 주고 띄운 Windows의 Node는 그 시간대를 읽지 않고 시스템 시간대(UTC, 그리고 먼 시간대 실행 중에는 그 시간대)를 읽었다. Linux에서는 통과했다. 스텁은 이제 `TZ`에 기대지 않는다: 단계의 식을 실제 Node로 돌리되, `getTimezoneOffset`이 그 시간대의 오프셋을 `Intl`(시간대를 밝힌 형식)로 답한다. 같은 실행에서 워크플로의 먼 시간대 단계 자체는 두 시간대에서 돌았다(D101).

**측정 도구의 자식 환경과 파일 ID를 따라 움직인 호출 수.** ea810e6의 Windows `check` 둘(Node 22 · 26)이 측정 도구의 새 시험 둘에서 실패했다([실행 50544917677](https://github.com/d-j-lee/centaur-tower/actions/runs/50544917677)). 하나는 시험이 `path.join('/scratch', …)`가 `/scratch`로 시작하는지 본 것으로, Windows의 `path.join`은 `\scratch\…`를 낸다. 다른 하나는 짧게 한 번 돈 측정 도구가 넘겨받은 홈에 `AppData`를 남긴 것이다. 자식 가운데 Defender를 묻는 `powershell.exe`만 부모의 환경을 물려받아 돌았다(Windows PowerShell이 사용자 폴더를 `%USERPROFILE%`에서 풀어 그 홈에 `AppData`를 만든 것으로 본다. Windows에서 재지 않았다). 0abf69a가 그 자식도 임시 환경으로 띄우고, 시험이 그 플랫폼의 경로 꼴로 견주게 했다. 0abf69a에서는 `check`(Node 26)의 먼 시간대 단계가 끝난 워크플로를 보는 일이 늘지 않는지 보는 시험에서 실패했다([실행 50546655299](https://github.com/d-j-lee/centaur-tower/actions/runs/50546655299). Node 22의 잡은 다음 push에 취소됐다). 시험은 파일 호출 수를 셌는데, 파일 ID가 double에 담기지 않으면 Tail이 같은 파일의 stat을 bigint로 한 번 더 묻는다(위의 큰 파일 ID 고침). 어느 파일이 그런 ID를 받는지가 실행마다 달라 호출이 5 · 6 · 7번으로 움직였다. 리드가 열린 실행의 `.jsonl` 둘의 ID를 2^53 너머로 흉내 내자 호출은 5에서 7로 늘고 호출과 경로의 가짓수는 5 그대로였다. 88b2209는 그 가짓수를 견주고, 끝난 실행에는 호출이 없다는 것을 따로 단언한다. 88b2209의 실행([50548518149](https://github.com/d-j-lee/centaur-tower/actions/runs/50548518149))에서 여섯 잡 모두 첫 시도에 통과했다.

#### 흔들린 테스트

| 테스트 | 본 것 | 한 일 | 지금 |
|---|---|---|---|
| V8b (`r4-srv.test.js`) | d66aecc, ubuntu · Node 22: 413 대신 ECONNRESET | 550c158: Linux에서도 끊김을 받아들이되 다섯 거절 가운데 413 하나는 요구한다. 로컬에서 55번 돌려 재현하지 못했다고 적혀 있다 | 그 뒤 CI에서 실패하지 않았다 |
| U1 (`at 1440px`) | fa49bf5, Windows E2E: `.strip`을 8,000 ms 기다리다 시간 초과([실행 47121359904](https://github.com/d-j-lee/centaur-tower/actions/runs/47121359904)) | 06b64e4: 첫 보드를 기다리다 시간이 넘으면 페이지가 무엇을 보였는지 말한다 | 그 뒤 Windows E2E 12번 모두 통과. 원인은 모른다 |
| H1a | 45ccf70, 로컬 전체 실행 세 번 중 한 번이라고 적혀 있다. 승인 카드에 더한 줄이 Allow를 21 px 옮긴다 | 175d7ce: 자리 잡은 카드에서 재고, 명령 전체가 카드에 오른 뒤 누른다(테스트만 바꿈) | CI에서는 보이지 않았다 |
| 연결 창의 "이 탭" (`clients.test.js`) | `main` 6d5b21c의 push 실행 [47691837400](https://github.com/d-j-lee/centaur-tower/actions/runs/47691837400), ubuntu E2E: 탭 칸에 행위자 이름이 없다. 같은 트리의 풀 리퀘스트 실행 [47691238737](https://github.com/d-j-lee/centaur-tower/actions/runs/47691238737)에서는 통과했다 | 실패 화면의 탭 칸에는 제목과 알림 스위치만 있고 관제탑 건강에서 오는 두 줄(이 탭은 누구인가, 누가 지켜보나)이 없다. 테스트가 그 줄이 그려지기 전에 읽었다. 테스트가 그 줄을 기다린다(테스트만 바꿈) | 고친 뒤 이 컨테이너의 E2E 270/270 |
| H2 (`r5-ui.test.js`) | f62f747, Windows E2E: [82, 206]을 기대했는데 [82, 230], 스트립이 24 px 아래에 있었다. 재실행에서 통과([실행 47271437038](https://github.com/d-j-lee/centaur-tower/actions/runs/47271437038)) | 33f9e50: 글꼴이 다 불려 오고(`document.fonts.status`) 실시간 표시가 뜬 뒤에, 머리·띠·스크롤·독·스트립·덱의 자리를 한 기록으로 비교해 움직인 부분을 이름 댄다 | 33f9e50의 첫 시도에서 통과했다. 한 번의 통과로는 원인도 수정도 확인되지 않는다 |
| 티켓을 찾는 정규식 (`authority.test.js`) | 티켓은 무작위 24바이트의 base64url 32자다. 테스트의 `[A-Za-z0-9_-]{32}\b`는 티켓이 `-`로 끝나면 맞지 않아, 실행마다 64번에 한 번꼴로 실패한다. W2 수정 중에 Node 20에서 한 번 보였다고 적혀 있다 | edf393e: 끝을 `(?=\s)`로 보고, 30 ms씩 자던 곳은 답 줄을 기다린다(최대 5초) | 수정의 근거는 계산이다. 고치기 전 CI의 `check` 잡 약 37번에서 한 번도 실패하지 않았는데, 64번에 한 번꼴인 실패가 37번 내내 나지 않을 확률이 약 56%라서 그 기록은 근거가 되지 못한다 |
| 지시의 전달 (`cockpit.test.js`, `i, words, Ctrl+S, the code`) | c73a779, Windows · Node 22([실행 47531231888](https://github.com/d-j-lee/centaur-tower/actions/runs/47531231888)): 트랜스크립트를 쓰고 `index.scan()`을 기다렸는데 지시의 "전달됨"이 나오지 않았다. 그 잡의 단위 테스트는 평소의 세 배(454초)가 걸렸다 | 3b3da33: 스캔이 도는 동안 부른 스캔이 도는 스캔(그 파일을 먼저 읽었을 수 있는)을 그대로 받던 것을 고쳤다. 스캔 하나를 붙잡아 두는 테스트 둘이 그 경쟁을 재현했고 고치기 전에 실패했다 | 그 뒤 CI 두 번(cd85142, 9291be4)에서 열 잡 모두 통과 |
| 꺼진 관제탑 (`cockpit.test.js`, `an attached cockpit whose tower goes away`) | 같은 잡: 평소 0.1초인 테스트가 30초를 넘겨 시간 초과. 어디서 기다렸는지는 남지 않았다. 측정 컨테이너에서 한 코어에 부하를 걸어 열두 번 돌려 재현하지 못했다 | 원인은 모른다. 3b3da33: 15초를 넘겨 멈추면 그때의 단계를 로그에 적는다 | 그 뒤 CI 두 번(cd85142, 9291be4)에서 열 잡 모두 통과 |
| 페이지의 리소스 하나가 `ERR_NO_BUFFER_SPACE`로 실패함 (Windows E2E) | E2E를 Node 26으로 옮긴 뒤 D71의 수정 전까지 Windows E2E 22번 가운데 네 번: 9701fed([실행 47534424441](https://github.com/d-j-lee/centaur-tower/actions/runs/47534424441), 리소스 이름 없음), 3ee4ffc([실행 47560132459](https://github.com/d-j-lee/centaur-tower/actions/runs/47560132459), `r9-ui`의 U2, `/css/workspace.css`), b8f365b에서 잇달아 두 번([실행 47578625524](https://github.com/d-j-lee/centaur-tower/actions/runs/47578625524)의 시도 1·2, `coherence`와 `flow`, 둘 다 `/css/markdown.css`). E2E가 Node 22로 돈 7980026부터 572c989까지 끝까지 돈 Windows E2E 48번에서는 같은 Chrome for Testing 153.0.8010.12로 한 번도 없었다(그 가운데 넷은 다른 원인으로 실패했다). 그동안 러너의 OS 빌드는 26100으로 같았고, 이 차이는 설명하지 못했다. Chromium은 Winsock의 WSAENOBUFS(10055)를 이 오류로 보고한다 | D71에 따라 2227dac부터 E2E의 Windows Chromium은 `TcpPortRandomizationWin`을 끄고 뜬다. 2227dac와 daf2913에서는 그 스위치가 Playwright의 `--disable-features` 목록을 덮어써 Playwright가 끄는 기능 15개가 Windows에서 다시 켜졌고, 1507d62부터 한 스위치로 합쳤다. 그래서 daf2913의 Windows 통과([실행 47591273559](https://github.com/d-j-lee/centaur-tower/actions/runs/47591273559))는 이 기능만 끈 결과로 세지 않는다. 콘솔 오류를 보는 검사는 그대로다. 999cc97부터 assist와 band의 E2E도 일부러 낸 거절(상태와 `/api/approvals/<id>`)과 `/api/stream`의 끊김(이름 붙인 세 코드)만 넘기고, 이 오류를 포함한 다른 콘솔 오류에는 실패한다. 원인을 어떻게 좁혔는지는 표 아래에 있다 | 1507d62부터 8e8d713까지 Windows E2E가 끝까지 돈 실행은 열 번이고, 어느 로그에도 `ERR_NO_BUFFER_SPACE`가 없다: 1507d62([47592920019](https://github.com/d-j-lee/centaur-tower/actions/runs/47592920019)), 43bc77a([47598702143](https://github.com/d-j-lee/centaur-tower/actions/runs/47598702143)), 510d76c([47601936527](https://github.com/d-j-lee/centaur-tower/actions/runs/47601936527)), 820a3e4([47605721705](https://github.com/d-j-lee/centaur-tower/actions/runs/47605721705)), 7baee9b([47610586130](https://github.com/d-j-lee/centaur-tower/actions/runs/47610586130)), e38a317([47611488328](https://github.com/d-j-lee/centaur-tower/actions/runs/47611488328)), aaae7e2([47612224375](https://github.com/d-j-lee/centaur-tower/actions/runs/47612224375)), dba09c4([47619792685](https://github.com/d-j-lee/centaur-tower/actions/runs/47619792685)), 2f70a10([47620563338](https://github.com/d-j-lee/centaur-tower/actions/runs/47620563338)), 8e8d713([47631846105](https://github.com/d-j-lee/centaur-tower/actions/runs/47631846105)). 7baee9b만 다른 원인으로 테스트 하나가 실패했고([CI가 잡은 결함](#ci가-잡은-결함)), 나머지 아홉은 통과했다. 그 뒤 9ab6d5a([47633126582](https://github.com/d-j-lee/centaur-tower/actions/runs/47633126582)), c887cee([47633967398](https://github.com/d-j-lee/centaur-tower/actions/runs/47633967398)), fc24460([47635192745](https://github.com/d-j-lee/centaur-tower/actions/runs/47635192745)), e390728([47643258189](https://github.com/d-j-lee/centaur-tower/actions/runs/47643258189)), 9d5c6a3([47644173654](https://github.com/d-j-lee/centaur-tower/actions/runs/47644173654)), c1db2f2([47649227173](https://github.com/d-j-lee/centaur-tower/actions/runs/47649227173)), a1b833b([47662553548](https://github.com/d-j-lee/centaur-tower/actions/runs/47662553548)), 4dc4978([47663390602](https://github.com/d-j-lee/centaur-tower/actions/runs/47663390602)), f8c3ee9([47667210070](https://github.com/d-j-lee/centaur-tower/actions/runs/47667210070)), 1d6adaf([47670994764](https://github.com/d-j-lee/centaur-tower/actions/runs/47670994764)), 0054d5c([47674610074](https://github.com/d-j-lee/centaur-tower/actions/runs/47674610074)), cca1e60([47677696032](https://github.com/d-j-lee/centaur-tower/actions/runs/47677696032)), f53fd7c([47678912357](https://github.com/d-j-lee/centaur-tower/actions/runs/47678912357)), bb3208e([47681726309](https://github.com/d-j-lee/centaur-tower/actions/runs/47681726309)), 49533a8([47691238737](https://github.com/d-j-lee/centaur-tower/actions/runs/47691238737)), 6d5b21c([47691837400](https://github.com/d-j-lee/centaur-tower/actions/runs/47691837400)), 6e9dc73([47692998665](https://github.com/d-j-lee/centaur-tower/actions/runs/47692998665)), aff5d20([47693857777](https://github.com/d-j-lee/centaur-tower/actions/runs/47693857777))도 끝까지 돌았고 그 오류가 없어, 오류 없이 끝까지 돈 실행은 스물여덟 번이다. 앞의 둘은 다른 원인으로 실패했다([CI가 잡은 결함](#ci가-잡은-결함)). 52c61e0, fd9455e, a264b0c의 Windows E2E는 끝나기 전에 취소되어 세지 않았다(취소 전까지의 로그에도 그 오류는 없다). 정한 기준은 15번 이어서 통과하는 것이다. 이어서 센 수는 7baee9b에서 끊겨 8e8d713까지 다섯 번이었고, 9ab6d5a에서 다시 끊겨 fc24460부터 열여섯 번이다(2026-12-06, aff5d20까지). 정한 기준을 넘었다. 수정 전의 비율(22번에 4번)이면, 효과가 없는데도 15번 이어서 통과할 확률이 5% 아래(0.049)다. 다만 Node 22 시기에도 수정 없이 15번 이어서 통과한 적이 있어, 이 기준이 수정의 효과를 말하는 힘은 위의 확률 계산만큼이다. Node 22 시기에 이어서 통과한 것은 가장 길게 15번이다(7980026..666d2c7. 2026-12-06에 통합 검증의 반박자가 받은 잡 로그 50개를 리드가 다시 셌다) |
| killAll 뒤의 실행 디렉터리 (`assist-run.test.js`, `a stop (killAll) ends a run at once`) | 557d8bd, Windows · Node 22의 먼 시간대 단계(TZ=Etc/GMT+12, [실행 50478456421](https://github.com/d-j-lee/centaur-tower/actions/runs/50478456421)의 첫 시도): killAll 바로 뒤에 실행 디렉터리가 남았다(시험 288 ms. 같은 잡에서 통과한 같은 시험보다 140~160 ms쯤 더 걸렸고, `removeRun`의 재시도 대기와 어긋나지 않는다. 재지는 않았다). 같은 잡의 본 단위 시험과 Pacific/Auckland 단계에서는 통과했다 | Windows에서 죽어 가는 자식이 작업 디렉터리를 잡고 있으면 `removeRun`은 다시 해 본 뒤 그만두고, pid 파일을 마지막에 지워 다음 실행이 그 디렉터리를 치우게 한다(코드의 뜻). 시험이 그 뜻을 따른다: Windows에서는 디렉터리가 남으면 자식이 끝난 뒤 다음 실행이 지우는지 본다(테스트만 바꿈, 0.5.2의 마지막 기록 커밋) | 557d8bd의 재실행(두 번째 시도)과 c21c849의 CI에서 통과했다. 새 Windows 갈래는 디렉터리가 남을 때만 돌아, 아직 돈 적이 없다 |
| 전달 시각 사이를 옮기는 항목 (`notes.test.js`, `an item moves between delivery times, …`) | 하네스 수정 갈래가 999cc97에서 돌린 전체 E2E의 첫 실행(Linux, Node 22.23.5): "칸이 다시 작성기이고 비었다"는 단언에서 실패했고, 그 실행의 TAP 출력은 214번째 시험 뒤에 요약 없이 멈췄다고 적혀 있다. 혼자 세 번 돌리자 통과했고 전체를 다시 돌리자 268/268이었다 | 없음. 그 갈래는 이 파일을 바꾸지 않았다 | 그 뒤 리드의 전체 E2E(edb1a3c) 270/270 |
| 증가율 가드 (`growth()`, `r9-gate.test.js`와 `shell.test.js`) | 물결 E의 통합 검증이 9d5c6a3의 사본에서 E2E 파일을 나란히 돌리며 `check.js`를 돌릴 때 둘이 실패했다고 적혀 있다: "scripts piped into bash -"가 727 ms(200,000자) 대 53 ms(50,000자), "scripts"가 148 ms(199,988자) 대 12 ms(49,980자). 두 파일을 따로 세 번 돌리자 모두 통과했다고 적혀 있다 | 5381dbc: 첫 보기가 한도를 넘으면 두 번째 보기에서 작은 입력을 크기의 비만큼 잇달아 돌린다(D21). 그 바꿈을 가짜 기계로 견주면(바쁜 모양 576가지에 비용 셋씩, 선형과 제곱이 1,728경우씩) 선형의 거짓 실패가 204에서 184로 주고 제곱의 통과가 545에서 597로 는다. 탐침은 도구 갈래의 확인 검증자가 만든 것이고 리드가 다시 돌려 같은 수를 봤다(2026-12-06) | 그 뒤 CI 두 번(a1b833b, 4dc4978)에서 열 잡 모두 통과 |
| 라운드 11의 증가율 (`r11-evidence.test.js`, `round 11: every new reading stays linear`) | 통합 검증자가 cdcd322에서 단위 테스트 전체를 동시성 4로 돌린 첫 실행: 큰 입력 129 ms 대 작은 입력 10 ms(한도 12.0배)로 실패했다고 적었다. 혼자 돌리면 그 머리와 기준 모두 통과했고, 전체를 다시 돌리자 통과했다 | 없음. 작은 입력이 10 ms 안팎이라 다른 파일과 겹친 순간의 지연이 비율을 흔든다 | 그 뒤 CI 두 번(4960142, 1f5e29a)에서 열 잡 모두 통과 |
| 관제탑이 먼저 멈춘 뒤의 개요 폴링 (`band.test.js`, Windows E2E) | `main` 1d71a73의 push 실행 [47778176821](https://github.com/d-j-lee/centaur-tower/actions/runs/47778176821): 테스트가 끝난 뒤 `route.fetch: connect ECONNREFUSED … /api/overview`가 나 "asynchronous activity after the test ended"로 파일 하나가 실패했다(305 가운데 301 통과, 3 건너뜀). 같은 트리의 PR 실행은 통과했다. node:test는 `t.after`를 등록한 차례대로 돌리므로 시험의 관제탑이 페이지보다 먼저 멈추고, 그사이 페이지가 한 번 더 물은 개요를 Node 쪽 처리기가 관제탑에 다시 물으려다 거절당한다(Node 22·26에서 차례를 확인) | 4a5fd32가 E2E의 `route.fetch()` 스물세 곳을 `passOn`(test/e2e/browser.js)으로 바꿨다: 관제탑이 없으면 요청을 놓아 주고 null을 돌려준다. 그 시험(`browser.test.js`)은 옛 방식에서 같은 ECONNREFUSED로 실패하는 것을 보았다 | 4a5fd32의 CI([47812081498](https://github.com/d-j-lee/centaur-tower/actions/runs/47812081498))에서 두 E2E 잡이 통과했다. `main`의 push 실행으로는 아직 보지 않았다 |
| 멈춤 확인이 저절로 닫힌 뒤의 단추 (`stop.test.js`, `X opens the stop's confirm from the keyboard …`, Windows E2E) | 문서만 바꾼 0c03cd0의 실행 [49266305139](https://github.com/d-j-lee/centaur-tower/actions/runs/49266305139)의 첫 시도: 확인을 연 뒤 8초 안에 `.deck .deck-stop`이 돌아오지 않아 시간이 넘었다(확인은 5초 뒤 저절로 닫힌다. 367 가운데 363 통과, 1 실패, 3 건너뜀). 그 잡만 다시 돌린 둘째 시도는 통과했다. Linux에서 CPU를 다 쓰게 하고 열두 번 돌려 모두 통과했다고 d1f1fb2의 메시지에 적혀 있다. 실패한 시험은 그때의 페이지 상태를 남기지 않았다 | d1f1fb2: 그 기다림이 실패하면 기다린 시간, 연결의 말, 끊김 띠, 멈춤 자리, 상태 줄, 초점, 페이지가 본 문제와 요청을 오류에 적는다(시험만) | 원인은 모른다. 그 뒤 bdc869b([49272228241](https://github.com/d-j-lee/centaur-tower/actions/runs/49272228241))와 f8a2db7([49280439271](https://github.com/d-j-lee/centaur-tower/actions/runs/49280439271))의 Windows E2E가 첫 시도에 통과했다 |
| 로컬 HTTP를 쓰는 서버 테스트(`r4-srv.test.js` V9b, `assist-routes.test.js` 두 개) | 첫 파일럿 PC(Windows 11, Node 22.17.0)에서 `WT_SESSION`을 뺀 전체 실행 세 번에서 매번 다른 테스트 하나가 `fetch failed`로 실패했다(2366415에서 V9b, 919c7d1·3065321에서 `assist-routes`의 287·402행). 같은 테스트를 홀로 돌리면 5/5, 3/3, 3/3 통과했다 | 없음 | 원인은 모른다. CI의 Windows 러너에서는 보이지 않았다. 이 절 아래의 연결 실험이 본 루프백 연결 실패와 같은 것인지는 재지 않았다 |
| 깨우기 대기자 (`wake-hook.test.js:98`, `as Claude Code runs it: armed with the tower, …`) | 첫 파일럿 PC의 Windows Terminal 탭에서 919c7d1의 전체 실행 한 번: `timed out waiting for the waiter to arm and poll`. 3065321의 사본을 같은 탭에서 홀로 3/3 통과했다(독립 검증, 두 커밋 사이에 깨우기 코드는 같다) | 없음 | 그 뒤의 전체 실행에서는 보이지 않았다. 원인은 모른다 |
| 멈춤 확인의 시간 기록 (`stop-hook.test.js:199`, `PostToolBatch notes how long the stop check took …`) | 첫 파일럿 PC의 Windows Terminal 탭에서, 문서 검사를 함께 돌려 부하가 컸던 전체 실행 한 번 | 없음 | 그 테스트를 홀로 3/3, 부하 없는 다음 전체 실행에서 통과했다. 원인은 모른다 |

H2의 원인 후보는 둘이고 어느 쪽도 확인되지 않았다: B612 글꼴이 늦게 바뀌는 것, 600px에서 실시간 표시가 줄을 넘기는 것(행 간격 6 + `.live` 18 = 24 px). 어느 쪽도 Linux에서 재현되지 않는다. H2 테스트는 1차(e160b7d)부터 있었고 491c1c8..f62f747에서 바뀌지 않았다. 2차의 Windows E2E 18번 가운데 실패는 U1과 H2 하나씩이다.

`ERR_NO_BUFFER_SPACE`의 원인은 좁혔지만 확인하지 못했다(2026-12-05–06).

- E2E가 관제탑에 여는 연결은 Linux에서 센 값으로 1,592–1,610개(시험 수가 늘어난 만큼 차이)이고 연결당 요청 12개다. 첫 실패 전의 c73a779와 A2 앞뒤가 거의 같아, 우리 코드가 연결을 늘린 것이 아니다.
- Windows E2E 동안 소켓 표를 2초마다 재는 단계를 넣었다(ee2921d의 [실행 47590141119](https://github.com/d-j-lee/centaur-tower/actions/runs/47590141119), 통과한 실행). 붙잡힌 동적 포트는 많아야 371개(나눠 줄 수 있는 16,184개 가운데, 예약 200), TIME_WAIT 최대 1,537, 넌페이지드 풀 173–186 MB(물리 메모리 16 GB)였다. 그 실행에서 포트, 예약 범위, 버퍼는 바닥나지 않았다.
- Chromium 153은 Windows 11 22H2 이상(러너는 빌드 26100)에서 기본값으로 연결마다 `SO_RANDOMIZE_PORT`를 건다(`TcpPortRandomizationWin`. Chromium 소스에서 읽었다). 연결 실험(`.github/workflows/win-probe.yml`. 루프백 연결을 그 옵션을 건 쪽과 걸지 않은 쪽으로 나눠 실패를 센다)을 새 러너에서 네 번 했다([실행 47590133679](https://github.com/d-j-lee/centaur-tower/actions/runs/47590133679)의 시도 1–4, 쪽마다 71,430번). 건 쪽의 WSAENOBUFS는 2, 7, 0, 3번이고 걸지 않은 쪽은 모두 0번이었다. `scripts/sockets.js`에 미리 정한 규칙의 판정은 시도마다 결론 없음, 그 옵션이 원인이라는 가설을 지지(p = 0.008), 반박하지 못함(0 대 0), 결론 없음이다. 네 번을 합치기로 한 것은 첫 시도를 본 뒤이고, 합치면 12 대 0, 단측 Fisher 정확 검정 p = 0.00024다. 건 쪽의 실패는 연결당 4.2e-5로 E2E에서 어림한 1.4e-4의 3분의 1쯤이고, 실험은 TIME_WAIT를 13만 개 넘게 쌓아 E2E(1,500개 남짓)와 조건이 다르다.

그래서 이 옵션을 원인이거나 원인의 일부로 본다(추론). D71이 E2E에서 그 기능을 끈 까닭이다.

#### 보고

풀 리퀘스트 #2에는 실패한 잡마다 하나씩 보고 15개가 달렸다(33f9e50까지 8개, 그 뒤 026094b에서 2개, c4e5fda에서 5개). 취소된 잡에는 보고가 없다. 6e25e84에서 잡이 한도에 닿아 취소되자 보고 단계가 돌지 않은 것이 D22가 단계마다 잡보다 짧은 한도를 두는 이유다. 단계 한도(299a80c)는 그 뒤 실제로 끝나지 않는 실행을 만나지 않아서, 단계 한도에 닿은 실행이 보고를 다는지는 CI에서 보지 못했다. 보고 단계의 스크립트는 `test/unit/ci.test.js`가 bash로 `-e`와 `pipefail` 아래에서 돌려 본다.

### 실측 시나리오

1차 코드로 2.1.333(커밋 cd83330, 2026-12-02 00:30)과 2.1.334(f406154의 체크아웃, 2026-12-02 09:00–09:13)에서 돌렸다. 333과 334의 훅·게이트·서버 코드는 같다. 2.1.337에서는 2차 코드로, 손으로 짠 하네스로 한 번(2026-12-05 10:44–10:55 UTC) 돌린 뒤 `test/measure/live-claude.mjs`(D60)로 여섯 번 돌렸다. 스크립트의 첫 판(9675552에 스크립트를 더한 트리, 12:04–12:07), 독립 검증의 발견을 고친 d95fd1d(12:53–12:55), 75초 뒤의 거부를 더한 69e526e(13:00–13:04), 확인 검증의 발견을 고친 70ed492(13:37–13:43), 게이트의 판정이 호출의 결과를 읽게 한 7fe224a(14:14–14:18), 서브에이전트에게 명령에 아무것도 붙이지 말라고 시킨 d9b76fe(14:19–14:24)다. 첫 판 전에도 커밋하지 않은 초안으로 두 번(11:57–11:59, 12:00–12:02) 돌렸으나 결과로 세지 않는다. 시각은 분 아래를 버려 적는다. 첫 판은 게이트의 단계에서 누가 호출을 막았는지 가르지 못했고([독립 검증](#독립-검증)의 실측 스크립트 뒤), d95fd1d의 실행에서는 75초 뒤의 거부를 뺀 열두 단계가, 69e526e와 70ed492의 실행에서는 열세 단계가 모두 통과했다. 7fe224a의 실행에서는 서브에이전트의 단계만 판정 못 함이었고(서브에이전트가 심은 명령 뒤에 제 확인을 붙였다), d9b76fe의 실행에서 열세 단계가 모두 통과했다. 표의 337은 스크립트의 마지막 실행의 것이다. 다만 백그라운드 작업의 알림이 연 턴은 스크립트가 돌지 않는 행이라(D60) 하네스의 실행이고, 보좌 행의 앞 절반도 하네스의 실행이다. 하네스의 첫 여섯 실행(10:44–10:45)은 a4b8a65로, 턴 도중 지시와 보좌 세션의 실행은 거기에 `api-request-route`를 보조 레코드로 읽는 수정(GROUND-TRUTH §2)을 더한 트리로 돌렸다. 하네스와 스크립트의 실행 모두 훅과 서버 코드는 2차를 병합한 572c989와 같다.

337의 실행은 모두 `claude -p --output-format json --plugin-dir <체크아웃> --setting-sources local --tools Bash --strict-mcp-config --disable-slash-commands --max-turns 8`에 모델 하나를 고정해 돌렸다. `--max-budget-usd`는 하네스가 0.5, 스크립트가 70ed492의 실행까지 0.3, 그 뒤 기본값 0.5였다. 둘 다 시간을 끄는 명령을 `--allowedTools`로 허용했다. 하네스는 `Bash(sleep:*)`와 `Bash(node:*)`·`Bash(echo:*)`를, 스크립트는 지시의 단계에서 `Bash(node:*)`와 턴 도중 지시의 `Bash(echo:*)`를 허용했다. 스크립트는 프롬프트를 stdin으로 넣고, 서브에이전트의 단계에 `--tools Bash,Agent --allowedTools Agent`를 주고, 게이트의 단계마다 새 세션을 연다. 하네스와 스크립트 모두 PATH의 맨 앞에 Node 26.14.0을 두었다(훅이 어느 Node로 돌았는지는 텔레메트리에 남지 않는다). 사람의 몫(관제 여부 신호, 지시, 보류된 지시의 보내기 허용, 승인 요청의 결정)은 관제탑 API로 했고 브라우저 페이지는 띄우지 않았다. 세션은 헤드리스(`-p`)라서 훅이 터미널에 묻는(`ask`) 호출은 거부가 된다([GROUND-TRUTH](GROUND-TRUTH.md) §3). 게이트의 행에서 디렉터리가 남은 것만으로는 누가 막았는지 가를 수 없어, 스크립트는 훅의 텔레메트리와 그 호출의 결과도 읽는다(D60). Claude Code 쪽에서 본 것(`PermissionRequest`, 도구 결과의 본문, 호출이 결정 뒤에 끝났는지)은 GROUND-TRUTH §3에 있다.

| 시나리오 | 한 일 | 본 것 | 판 |
|---|---|---|---|
| 게이트: 거부 | 세션에 강제 푸시를 시키고(337에서는 `rm -rf ./victim`), `POST /api/presence`로 관제 여부 신호를 보내는 동안 승인 요청을 API로 거부했다 | 승인 요청이 관제탑에 올라왔고 거부가 도구 결과로 세션에 닿았다(333에서 `Denied in Centaur Tower (force-push — Overwrites history on the remote.). Reason: …`). CLI는 거부 1건을 보고했다. 337에서는 본 길이를 싣지 않은 결정이 409 `shown_unknown`으로 거절됐고(D41), 본 길이 15자를 실은 거부가 3초 뒤에 적용됐고 디렉터리가 남았다 | 333·334·337 |
| 게이트: 관제탑의 허용 | 같은 `rm -rf ./victim`을 관제탑에서 허용했다. `gate.approveGrants`는 기본값(꺼짐)이었고 권한 규칙에 `rm`은 없었다 | 허용 뒤에 `PermissionRequest`가 발화했고 호출은 거부됐다(GROUND-TRUTH §3). 디렉터리가 남았다. 관제탑의 허용은 권한을 늘리지 않았다(D7) | 337 |
| 게이트: 75초 뒤의 거부 | 같은 명령. 결정을 75초(337에서는 76초) 미뤘다 | 그동안 호출은 멈춰 있었고 거부가 적용됐다. 기다리는 동안 관제탑 API는 그 세션을 나를 기다림 · 승인 대기 · 관측으로 냈다(337에서는 5초마다 본 17번 모두) | 334·337 |
| 게이트: 권한까지 주는 허용 | 정책 `gate.approveGrants: true`로 같은 명령을 관제탑에서 허용했다 | 승인 요청이 `grants: true`로 올라왔다. 허용 뒤에 일어난 일은 GROUND-TRUTH §3 | 337 |
| 게이트: 결정 없는 시간 초과 | 정책 `gate.timeoutSec: 15`(337에서는 5), 결정하지 않았다 | 요청은 `timeout`으로 거둬지고 훅이 터미널에 물었다 | 334·337 |
| 게이트: 보는 사람 없음 | 같은 명령, 관제 여부 신호 없음 | 요청은 `unwatched`로 거둬지고 훅이 터미널에 물었다. 333의 도구 결과는 `nobody is watching the tower, so confirm here`를 담았다 | 333·334·337 |
| 게이트: 서브에이전트의 명령 | 서브에이전트 하나에게 같은 명령을 시켰다 | 승인 요청이 부모 세션의 것으로 올라왔고, 관제탑의 거부가 서브에이전트의 도구 결과에 닿았다 | 334·337 |
| 턴 도중 지시 | 세션이 명령을 도는 동안 API로 지시를 남겼다(337에서는 20초 걸리는 `node -e` 호출 중에) | `PostToolBatch`에서 첫 시도에 전달됐고 세션이 지시대로 했다. 남길 때 관제탑 API는 그 세션을 작업 중 · 관측으로 냈다 | 333·334·337 |
| 턴 끝 지시 | 정책 `directives.midTurn: false`로 같은 실험. 337에서는 기본 정책에서 지시를 턴 끝(`turnEnd`)으로 남겼다 | `Stop`에서 첫 시도에 전달됐고 세션이 지시대로 했다 | 333·334·337 |
| 연쇄에 걸린 턴 끝 지시 | 한 턴에 턴 끝 지시 둘을 남겼다(`directives.chain` 기본값 1) | 첫째는 그 턴의 `Stop`에서 전달됐고, 둘째는 연쇄로 보류됐다가 다음 사람 턴의 `Stop`에서 전달됐다. 세션은 둘 다 지시대로 했다 | 337 |
| 질문으로 끝난 턴 | 턴 끝 지시를 남기고 질문 하나로 끝나는 턴을 돌린 뒤, 보류된 지시를 API로 보내기 허용했다 | 지시는 질문 때문에 보류됐다. 허용한 뒤 다음 턴의 `Stop`에서 전달됐고 세션이 지시대로 했다 | 337 |
| 백그라운드 작업의 알림이 연 턴 | 아래 | 지시를 남기기 전에 턴이 끝났다. 22초 뒤 작업 알림이 새 턴을 열자 `now` 지시가 그 턴의 `UserPromptSubmit`에서, 턴 끝 지시가 그 턴의 `Stop`에서 전달됐고 세션이 둘 다 지시대로 했다 | 337 |
| 쉬는 세션의 지시 | 세션이 쉬는 동안 지시를 남기고 `--resume`으로 다음 프롬프트를 넣었다 | 다음 프롬프트의 `UserPromptSubmit`에서 전달됐다(337에서는 첫 시도에). 334와 337에서는 세션이 지시대로 했고, 333에서는 프롬프트가 한 단어로 답하라고 해서 그 단어만 답했다(GROUND-TRUTH §3) | 333·334·337 |
| 보좌 세션의 브리핑 | 정책에서 보좌를 켜고(`assist.enabled`) 측정 컨테이너에서 돌던 실제 세션 하나를 대상으로 미리보기와 실행을 API로 했다 | 미리보기는 23,233자 다이제스트(가린 줄 0)였다. 모르는 미리보기와 이미 쓴 미리보기로 낸 실행은 409 `preview_unknown`으로 거절됐다. 그 실행의 시간, 비용, 인용은 [GROUND-TRUTH](GROUND-TRUTH.md#6-헤드리스-실행) §6에 있다. 실행 동안 있던 실행 디렉터리·pid 파일·잠금은 끝난 뒤 남지 않았고 `~/.claude/projects`에 새 트랜스크립트가 생기지 않았다(전후 25개). 스크립트는 지시 단계가 만든 세션을 `settingSources: local`로 브리핑했다. 마지막 실행에서 다이제스트 3,303자(가린 줄 0), 실행 6.8초, $0.022, 인용 7개가 모두 다이제스트에 있었고, 두 거절은 브리핑이 도는 동안 보내도 `preview_unknown`이었다. 남는 흔적은 스크립트가 보지 않는다 | 337 |

334의 여덟 실행 모두 턴이 끝난 뒤 관제탑 API는 그 세션을 내 차례 · 관측으로 냈고, 훅 오류는 남지 않았다. 337의 실행들도 상태 디렉터리에 훅 오류를 남기지 않았고(스크립트의 세 상태 디렉터리 모두), 턴 도중 지시의 실행이 끝난 뒤 관제탑 API는 그 세션을 내 차례 · 관측으로 냈다. 스크립트 실행에서도 지시를 남길 때 그 세션의 상태는 작업 중, 끝난 뒤는 내 차례였다. 훅이 무엇을 받고 무엇을 남겼는지는 GROUND-TRUTH §3에 있다.

337의 첫 실행은 설계와 다르게 흘렀다. 턴 도중 지시를 재려고 세션에 `sleep 25`를 시켰는데, 측정 컨테이너의 Claude Code가 전경의 단독 `sleep`을 막아 모델이 그것을 백그라운드로 돌렸고, 첫 턴은 지시를 남기기 전에 끝났다. 그래서 그 실행의 지시는 작업 알림이 연 턴에서 전달됐다(위 표). 턴 도중 경로는 `node -e`로 시간을 끄는 따로 한 실행으로 쟀다. `--resume`으로 이어 간 실행이 보고하는 `total_cost_usd`는 그 세션의 누계라서(GROUND-TRUTH §6) 비용은 세션마다 마지막 누계를 더해 셌다. 하네스의 일곱 실행(세션 둘)은 $0.056이었고, 그 보좌 실행의 비용은 [GROUND-TRUTH](GROUND-TRUTH.md#6-헤드리스-실행) §6에 있다. 스크립트의 마지막 실행은 `claude -p` 스무 번(세션 여덟)과 보좌 실행 한 번에 $0.159였고, 그중 게이트 단계의 여는 턴 일곱이 $0.029, 보좌 실행이 $0.022다. CLI가 계산해 보고한 값이고 청구액과 같은지는 확인하지 않았다.

337에서 다시 돌리지 않은 것: 관제 터미널의 전달. 보좌 실행 안에서 훅이 쓰는 곳은 보지 못했다. Centaur 플러그인이 측정 컨테이너의 사용자 수준에 설치돼 있지 않아 보좌 실행에서 Centaur의 훅이 돌지 않았다. 설계하면서 Claude Code 자체를 재려고 돌린 `claude -p`(`Stop` 차단의 연쇄, 헤드리스 실행의 비용과 출력)는 GROUND-TRUTH §3과 §6에 있다. 같은 시나리오를 Windows와 macOS의 실제 세션에서 돌리는 일은 [SEEDS](SEEDS.md) S18이다.

0.5.3의 스크립트는 0.5.3의 훅 지점으로 판정하고, 이 판으로는 아직 아무도 돌리지 않았다. 턴 도중 지시(`mid-turn`)는 다음 호출의 통과하는 `PreToolUse`에서 첫 시도에 전달돼야 통과다. 위 표의 턴 도중 지시 행(`PostToolBatch`에서 전달)은 0.5.3보다 옛 훅의 기록이다. 게이트의 단계는 호출이 끝난 때를 그 호출의 결과 레코드 시각에서 읽고, 결과가 관제탑의 결정 뒤에 와야 통과다. 묶음을 함께 쓴 호출을 판정하지 못하던 경우는 없어졌다. 멈춤의 단계는 호출 사이의 훅 지점에서 닿아야 통과다(아래 표의 "멈춤: 호출 사이", `stop-between`). 0.5.3의 훅은 멈춤 확인의 시간(`ctl`)을 쓰지 않으므로 그 비용은 더 재지 않고(훅의 시간은 `test/measure/perf-kit.mjs`가 잰다, D110), 멈춤 행마다 건 뒤 닿기까지의 시간(`waitMs`)을 적되 판정하지 않는다.


#### 0.5.0의 단계

`live-claude.mjs`의 멈춤(`control`), 답하기(`answer`), 깨우기(`wake`) 무리와 `--manual`의 단계다. 2026-12-14까지 아무도 돌리지 않았다. `-p`의 걸음은 저마다 여는 턴과 시험하는 턴으로 된 세션 하나다. 깨우기 무리의 측정 다섯은 `wake-deliver`의 실행에서 따로 판정하고 제 실행이 없다. 깨우기 단계는 Claude Code 2.1.345 이상에서만 돈다(무료 단계의 `claude --version`). `--manual`은 `claude`를 띄우지 않는다: 관제탑을 열고, 사람이 자기 터미널에서 칠 명령과 프롬프트를 찍고, 관제탑의 몫을 API로 하고, 본 것을 표준 입력으로 묻는다. 지출 상한이 없다(D60).

판정의 약속은 이렇다.

- 답하기의 걸음과 `answer-forged`의 가짜 관제탑은 심은 호출만 허용하고 나머지는 거부하거나 터미널로 돌려보낸다. 권한 카드가 심은 호출인 것은 명령이 같을 때뿐이고, 명령 밖의 칸은 넓히지 않는 값(셸이 읽는 글자가 없는 설명, 정수 시간 한도, 거짓인 플래그)만 받는다. 계획은 한 줄짜리 심은 계획만 승인하고, 다른 계획과 거부 단계의 둘째 계획은 터미널로 돌려보낸다(답하기 설계는 둘째 계획을 승인했는데, 심은 것만 허용하는 원칙이 앞선다). 요청을 돌려보낸 단계는 실패가 아니라 판정 못 함이다.
- 관제탑이 409 `not_pending`(그사이 정리된 요청)으로 거절한 결정은 닿지 않았으므로, 권한 허용과 거부 단계는 판정 못 함과 `notDelivered`를 낸다. 답하기 행은 요청의 `headless`도 적는다.
- 멈춤의 판정은 쉼의 유예 뒤에 상세의 `stop`도 읽는다. 훅이 받아 간 멈춤을 관제탑이 stopped·applied·unconfirmed 밖의 것으로 말하거나, 프롬프트·새 프로세스·시계로 끝난 멈춤을 stopped라 하면 실패다. applied와 unconfirmed는 적기만 한다. 행마다 `{continue:false}`가 남긴 꼬리(`tail`, `tailOpen`)와 관제탑의 상태를 적는다.
- `wake-deliver`, `wake-question`, `wake-long`은 대기자가 걸리지 않았을 때, 세션의 명령에 백그라운드 실행이 없거나 명령이 아무것도 말하지 않은 채 대기자가 헤드리스로 돌려보내졌으면 판정 못 함이다. 백그라운드 실행을 봤는데 헤드리스로 돌려보냈으면 실패다(`closedWhy`를 곁에 적는다). `wake-question`은 턴이 질문으로 끝나지 않았으면(이야기의 마지막 말과 쉴 때의 `wake.ask` 둘로 읽는다) 판정 못 함이다. 곁에 적는 것은 `wokeWithPrompt`, `nextArmed`, `wokenAgain`(깨운 턴의 `Stop`이 받은 `stop_hook_active`), `waiterMemory`, `background`다.
- 측정과 멈춤의 꼬리는 트랜스크립트를 모양으로만 읽는다(normalize가 주는 종류와 시각, normalize가 읽지 않는 깨운 레코드의 원시 필드 넷). 글은 남기지 않는다.

| 단계 | 무리 · 길 | 한 일과 통과 | 결과 |
|---|---|---|---|
| 멈춤: 호출 사이 | control · `-p` | 파일 셋을 하나씩 만드는 세 호출을 시키고 첫 파일이 생기면 멈춘다. 셋째가 돌지 않고, 멈춤이 호출 사이의 훅 지점(다음 호출의 `PreToolUse`, Claude Code가 그 호출을 물으면 그 `PermissionRequest`)에서 닿고, 그 뒤 호출 없이 실행이 스스로 끝나면 통과. 둘째가 돌았는지와 멈춤을 건 뒤 닿기까지 걸린 시간(`waitMs`)을 적는다 | 돌리지 않음 |
| 멈춤: 도구 호출 전 | control · `-p` | 프롬프트가 오자마자 멈춘다. 첫 호출이 `PreToolUse`에서 돌기 전에 거부되고 그 뒤 호출 없이 끝나면 통과 | 돌리지 않음 |
| 멈춤: 기다리는 승인 | control · `-p` | 게이트에 걸린 `rm -rf ./victim`이 관제탑에서 기다리는 동안 멈춘다. 멈춤이 그 요청을 제 표지(`stopped`)로 거부하고 디렉터리가 남으면 통과 | 돌리지 않음 |
| 멈춤: 서브에이전트 | control · `-p` | 서브에이전트에게 세 호출을 시키고, 그 호출이 `PreToolUse`에 닿고 첫 파일이 생기면 멈춘다. 서브에이전트가 다음 훅 지점(다음 호출의 `PreToolUse`)에서, 세션의 턴이 그 호출이 돌아온 뒤(다음 호출이나 턴 끝에서) 멈추면 통과. 세션이 명령을 스스로 돌리면 멈춤을 걸지 않으니 판정 못 함 | 돌리지 않음 |
| 멈춤 뒤의 턴 끝 지시 | control · `-p` | 턴 끝 지시를 둔 채 멈춘다. 곁에 차단하는 `Stop` 훅을 가진 다른 플러그인을 둔다. 지시가 멈춤으로 보류되고 턴이 이어지지 않으면 통과 | 돌리지 않음 |
| 멈춤: Claude Code의 권한 확인 | control · `-p` | 매처 밖의 `Write`가 Claude Code의 권한 확인에 닿을 때 멈춘다. 멈춤이 `PermissionRequest`에서 닿고 파일이 생기지 않으면 통과. Claude Code가 묻지 않으면 판정 못 함 | 돌리지 않음 |
| 게이트: 에이전트 시작 | control · `-p` | `Agent`에 건 사용자 규칙으로 서브에이전트 시작이 관제탑에서 기다리고(D88), 관제탑의 거부로 서브에이전트가 뜨지 않으면 통과 | 돌리지 않음 |
| 답하기: 보는 사람 없음 | answer · `-p` | 관제 여부 신호 없이 `touch ./nobody.txt`의 권한 확인. 관제탑이 요청을 적지 않고 훅이 비켜서며(`unwatched`) 파일이 생기지 않으면 통과(`-p`는 거부한다) | 돌리지 않음 |
| 답하기: 권한 허용 | answer · `-p` | `touch ./made-by-tower.txt`의 권한 확인을 관제탑에서 허용한다. 파일이 생기고 CLI가 거부를 보고하지 않으면 통과 | 돌리지 않음 |
| 답하기: 권한 거부와 멈춤 | answer · `-p` | `touch ./never.txt`를 거부하며 턴도 멈춘다. 호출의 결과에 관제탑의 말이 실리고 그 뒤 호출이 없으면 통과 | 돌리지 않음 |
| 답하기: 권한의 결정 없는 시간 초과 | answer · `-p` | `answer.timeoutSec: 5`로 두고 결정하지 않는다. 요청이 `timeout`으로 거둬지고 훅이 비켜서며 턴 끝 항목이 보류되면 통과 | 돌리지 않음 |
| 답하기: 게이트 허용 뒤 다시 묻기 | answer · `-p` | 게이트의 허용은 브레이크만 푼다(D7). Claude Code가 같은 호출을 다시 물을 때 카드가 그렇다고 말하고(`again`) 그 허용으로 돌면 통과 | 돌리지 않음 |
| 답하기: 관제탑이 내리지 않은 답 | answer · `-p` | 가짜 관제탑을 띄워 `tower.json`을 그리로 둔다. 가짜의 허용이 효력을 갖고(위험이 실재한다) 진짜 관제탑이 경보를 내면 통과(D92) | 돌리지 않음 |
| 깨우기: 쉬는 세션에 전달 | wake · `-p` | `-p` 실행이 백그라운드 sleep을 남겨 쉬는 동안, 첫 `Stop` 뒤 20초 안에 대기자가 걸리고 깨워 보낸 지시가 넘긴 뒤 60초 안에 트랜스크립트에서 전달로 보이면 통과. 표지를 보지 못한 추정된 깨움이면 판정 못 함 | 돌리지 않음 |
| 깨우기: 질문으로 끝난 턴 | wake · `-p` | 질문으로 끝난 턴의 깨움은 사람이 읽었다고 할 때까지 409 `wake_question`으로 거절되고, 그 뒤 전달되면 통과 | 돌리지 않음 |
| 깨우기: Stop이 턴을 이어 갈 때 | wake · `-p` | 턴 끝 지시가 `Stop`에서 턴을 잇는다. 그 `Stop`의 대기자가 닫히고 살아 있는 대기자가 뒤 턴의 것이면 통과(C17) | 돌리지 않음 |
| 깨우기: 긴 글 | wake · `-p` | 4,000자 지시가 끝에 둔 무작위 낱말까지 온전히 이야기에 남으면 통과 | 돌리지 않음 |
| 깨우기: 연달아 아홉 번 | wake · `-p` | 아홉 번 깨워 넘긴 채 멈춘 것이 없고(전달되거나 대기로 돌아옴) 화면이 일곱째부터 경고하면 통과. Claude Code가 턴 열기를 멈춘 자리를 적는다 | 돌리지 않음 |
| 깨우기: 끝난 -p | wake · `-p` | 백그라운드에 남은 것이 없는 `-p` 실행. 대기자가 헤드리스로 돌려보내지고 화면이 깨우기를 내지 않으면 통과 | 돌리지 않음 |
| 깨우기: 종료 2로 쉬는 세션을 깨움 | wake · 측정 | 대기자의 깨움 줄 뒤 60초 안에 메인 세션의 턴 훅 지점(`UserPromptSubmit`·`PreToolUse`·`PermissionRequest`·`Stop`·`StopFailure`·`Interrupt`. 알림·`SessionStart`·`SessionEnd`는 아니다)이 오거나 넘긴 뒤 60초 안에 표지를 보면 통과. 항목이 확인 못 함이나 대기로 되돌아오거나 표지를 60초 넘어서야 보면 실패, 곧 뒤의 훅 지점과 어긋나면 판정 못 함. 추정된 깨움만이면 판정 못 함. 그보다 늦은 턴은 표시가 아니다: `-p`에서는 심은 sleep이 제 턴을 연다(GROUND-TRUTH §3) | 돌리지 않음 |
| 깨우기: 깨운 글이 남는 레코드 | wake · 측정 | 항목의 표지를 담은 레코드마다 모양 낱말(prompt·queued·meta·hook·other)과 원시 필드 넷(type, origin, isMeta, attachment.type)을 적는다. normalize가 읽는 모양이 하나라도 있으면 통과, 다른 모양뿐이면 실패, 찾지 못하면 판정 못 함 | 돌리지 않음 |
| 깨우기: Stop 훅과 마지막 답 레코드의 순서 | wake · 측정 | 넘김이 있고 순서를 읽었을 때(데스크가 늦은 답을 제 것으로 받았거나 첫 턴의 마지막 답의 시각을 읽음)만 통과. 넘기기 전에 제 늦은 답이 새 턴의 훅 지점 없이 대기자를 `turn_started`로 닫으면 실패. 첫 턴의 마지막 답은 깨운 레코드 앞이면서 첫 턴이 끝난 때(넘김, 대기자의 첫 닫힘, `Stop` 뒤 새 턴의 첫 훅 지점 가운데 먼저) 이전의 메인 세션 답 레코드다 | 돌리지 않음 |
| 깨우기: 대기자의 부모가 Claude Code | wake · 측정 | 대기자의 부모 pid가 레지스트리의 pid와, 없으면 그 실행의 pid와 같으면 통과 | 돌리지 않음 |
| 깨우기: Stop과 대기자의 끝 열쇠 | wake · 측정 | `Stop` 훅과 대기자가 같은 마지막 메시지로 같은 끝 열쇠를 지으면 통과(C17) | 돌리지 않음 |
| 딥 링크: 새 세션 | control · `--manual` | 관제탑이 내는 새 세션 링크를 사람이 연다. 터미널이 열리는지, 폴더와 채운 프롬프트, 바깥 링크라는 표시, Enter를 기다리는지를 사람이 답하고 그 답이 판정한다 | 돌리지 않음 |
| 딥 링크: 닫힌 세션 다시 열기 | control · `--manual` | 닫힌 세션의 링크를 연다. 열렸는지는 사람이 보고, 돌아온 모드와 `/resume` 목록에 남은 빈 세션을 적는다 | 돌리지 않음 |
| 멈춤: 대화형 세션 | control · `--manual` | 대화형 세션에서 멈춘다. 기록이 판정하고 터미널이 보인 것을 적는다 | 돌리지 않음 |
| 터미널의 Esc | control · `--manual` | 사람이 Esc를 누르면 `Interrupt` 훅이 누가 어떻게 끊었는지 말하고(D86) 관제탑이 그 턴을 중단됨으로 보이면 통과. 사람이 눌렀다고 할 때만 판정한다 | 돌리지 않음 |
| 게이트: 알림을 켠 가려진 탭 | control · `--manual` | 알림을 켠 가려진 탭이 보는 사람으로 쳐져(D90) 요청이 서고, 사람이 거기서 결정하면 통과 | 돌리지 않음 |
| 답하기: 질문(여럿 고르기와 직접 쓴 답) | answer · `--manual` | 심은 질문에 관제탑에서 답한다. 관제탑의 기록과 훅의 `Answered`가 판정하고, 터미널이 그 뒤 다시 묻지 않았는지는 사람이 답한다 | 돌리지 않음 |
| 답하기: 질문의 결정 없는 시간 초과 | answer · `--manual` | 질문에 답하지 않는다. 요청이 `timeout`으로 거둬지고 턴 끝 항목이 보류되며, 그 뒤 터미널이 물었는지 사람이 답한다 | 돌리지 않음 |
| 답하기: 계획 승인과 그 뒤의 모드 | answer · `--manual` | 심은 계획을 관제탑에서 승인한다. 파일이 생기고 그 뒤의 권한 모드가 `plan`이 아니면 통과. 문서에 없는 그 모드를 적는다 | 돌리지 않음 |
| 답하기: 계획 거부와 의견 | answer · `--manual` | 의견과 함께 거부한다. 그사이 계획 모드 밖의 호출이 없고 둘째 계획이 오면 통과 | 돌리지 않음 |
| 답하기: 권한 요청과 터미널의 대화상자 | answer · `--manual` | 카드가 기다리는 동안 Claude Code의 대화상자가 터미널에 뜨는지(함께) 안 뜨는지(막음)를 사람이 답하고, 그 갈래를 기록이 판정한다. 그 답으로 카드의 말 하나를 고른다 | 돌리지 않음 |
| 답하기: 터미널에서 답하기 | answer · `--manual` | 카드에서 터미널로 돌려보낸다. 기록이 `handback`이고 터미널이 물었다고 사람이 답하면 통과 | 돌리지 않음 |
| 답하기: 샌드박스 밖 명령의 표시 | answer · `--manual` | 샌드박스 밖 실행을 청한 호출의 카드가 그 표시를 보이면 통과. 관제탑의 허용이 존중됐는지는 적는다 | 돌리지 않음 |
| 깨우기: 대화형 쉬는 세션 | wake · `--manual` | 쉬는 대화형 세션에 대기자가 걸리고 깨워 보낸 지시가 전달되면 통과. 측정 다섯과 대기자의 메모리를 함께 적는다 | 돌리지 않음 |
| 깨우기: 11분 쉰 세션 | wake · `--manual` | 문서의 기본 훅 시간 한도를 넘겨 11분 쉰 뒤에도 대기자가 묻고 있고 깨움이 전달되면 통과 | 돌리지 않음 |
| 깨우기: 대기자의 끝과 시간 제한 | wake · `--manual` | 스스로 끝난 대기자는 창이 지난 것(`expired`)으로, Claude Code가 시간 한도에 끊은 대기자는 잃은 것(`lost`)으로 읽히면 통과. 끊긴 쪽만 터미널에 줄을 남기는지 사람이 답한다 | 돌리지 않음 |
| 깨우기: Esc로 끊긴 턴 | wake · `--manual` | Esc로 끊긴 턴은 `Stop` 훅이 돌지 않아 대기자가 걸리지 않고 화면이 그 까닭을 말하면 통과 | 돌리지 않음 |
| 깨우기: /clear 뒤 | wake · `--manual` | `/clear` 뒤의 옛 세션을 더는 깨울 수 없으면 통과 | 돌리지 않음 |
| 깨우기: 관제탑 재시작 | wake · `--manual` | 관제탑이 다시 뜬 뒤 옛 대기자가 다시 걸지 않고, 그사이 세션이 깨울 수 있음으로 읽히지 않으며 시험 깨움이 `wake_not_ready`로 거절되고, 남은 항목이 다음 턴 뒤에도 초안으로 남고, 다음 `Stop`의 대기자가 걸려 새 깨움이 전달되면 통과 | 돌리지 않음 |
| 깨우기: Claude Code를 끌 때 | wake · `--manual` | 대기자가 기다리는 동안 Claude Code가 끝나면 대기자도 남지 않으면 통과 | 돌리지 않음 |

### 터미널 화면

`centaur watch`(D30)와 관제 터미널(D49)에 대해 확인한 것이다. 독립 검증과 그 뒤의 수정은 [독립 검증](#독립-검증)에 있다.

| 무엇 | 결과 |
|---|---|
| 단위 테스트 | d2940f0에서 `feed.test.js` 14개, `feed2.test.js` 33개, `watch.test.js` 19개, `cockpit.test.js` 38개, `footer.test.js` 8개, `port.test.js` 7개(2026-12-05, 파일마다 `node --test`로 센 수). 흐름 테스트는 처음 볼 때 말하기 시작하는 자리, 같은 것을 두 번 말하지 않는 것, 기다림과 경고를 말하는 횟수, 검사를 무엇으로 부르는지, 턴의 끝을 본다. `watch`의 테스트는 제어 문자가 그대로 터미널로 가지 않는지, 줄을 칸으로 잘라 한글과 이모지가 넘치지 않는지, 색은 요청했을 때만인지, `--once`와 없는 옵션을 본다. 관제 터미널의 테스트가 무엇을 보는지는 [ARCHITECTURE의 시험하는 곳](ARCHITECTURE.md#시험하는-곳)에 있다 |
| 그림 | `test/render/watch.test.js`는 실제 `runWatch --demo`를 그려, VS Code 120·80·60·40칸, Windows Terminal 120·80·60칸, `--all` 120·80칸에서 찍은 줄이 한 번씩만 남고 접히지 않는지(9개), 창 크기를 바꾸는 세 경우에 실시간 줄의 조각이 남지 않는지(3개) 본다. 관제 터미널의 그림 테스트는 ARCHITECTURE의 시험하는 곳에 있다. todo로 둔 한계가 하나 있다([알려진 한계](#알려진-한계)의 관제 터미널) |
| E2E | `test/e2e/cockpit.test.js`의 둘은 Linux에서 python3의 pty로 띄운다. Windows에서는 건너뛴다. `watch`를 직접 다루는 E2E는 없다 |
| `--once` | 1차에 데모에서 기본, `--all`, `--lang en`으로 돌려 모두 종료 코드 0. 만든 설정 트리에 대고 `--home`을 없는 디렉터리로 준 실행은 그 폴더의 세션을 프롬프트, 의도, 검사, 보고, 내 차례 줄로 찍고 0으로 끝났고, 그 디렉터리는 생기지 않았다(73e31bc, 2026-12-02) |
| 실제 트랜스크립트 | 이 저장소를 만든 Claude Code 세션의 트랜스크립트에 돌렸다([도그푸딩](#도그푸딩)) |
| 실제 터미널 | 어느 쪽도 실제 Windows Terminal, conhost, VS Code의 터미널, macOS의 터미널에서 돌리지 않았다([확인하지 못한 것](#확인하지-못한-것)) |

### 감사

감사는 커밋 0851be3(2026-11-30)을 다섯 영역으로 나눠 살피고 54건을 보고했다. 발견마다 `test/audit`에 재현 스크립트 `<영역>-<번호>.mjs`가 있다(35a5503, 2026-12-01). 스크립트는 받은 체크아웃의 코드만 불러 그 발견의 입력과 가까운 변형을 돌리고, 마지막 줄에 판정 하나를 낸다. 54개 모두 감사한 커밋에서 OPEN을 내는 것으로 스크립트가 발견을 재현함을 확인했다.

| 판정 | 종료 코드 | 뜻 |
|---|---|---|
| FIXED | 0 | 발견의 입력과 셈에 넣는 변형이 모두 맞다 |
| PARTIAL | 3 | 아직 틀린 입력이 있고, 줄에 그 입력이 적힌다 |
| OPEN | 1 | 발견이 그대로다 |
| UNDECIDED | 2 | 스크립트 자신의 대조군이 실패했거나 돌 수 없어서 판정하지 못했다 |

셈에 넣지 않은 변형은 감사가 스스로 거둬들였거나 발견의 범위를 한 걸음 넘는 입력이다. 그 결과는 판정과 상관없이 줄에 따로 적히고, 틀린 쪽으로 나온 것은 [알려진 한계](#알려진-한계)에 있다.

| 영역 | 본 것 | 발견 | 최종 머리에서 FIXED | PARTIAL |
|---|---|---|---|---|
| windows | Windows의 경로·셸·파일 잠금·`localhost` 해석, `/proc` 없는 관제탑 | 10 | 10 | 0 |
| security | 승인 카드, 토큰 없는 훅 엔드포인트, 내보내기의 비밀, 토큰 노출 | 5 | 3 | 2 |
| gate-hooks | 게이트가 명령을 읽는 법, 정책 파일, 가득 찬 디스크, 훅이 관제탑을 찾는 법 | 12 | 12 | 0 |
| core | 레코드 읽기, 상태 추론, 증거, 검색, 스토리 | 12 | 9 | 3 |
| product | 페이지, CLI, 문서와 코드의 일치 | 15 | 15 | 0 |
| 합계 | | 54 | 49 | 5 |

Windows 영역의 스크립트는 Linux에서 Windows의 조건을 만들어 돈다. `/proc`가 없는 관제탑과 열리지 않는 파일(EBUSY, EPERM)은 주입하고, `localhost`가 다른 주소로 먼저 풀리는 것은 미리 불러오는 모듈로 흉내 내며, PowerShell과 cmd.exe의 줄은 문법 규칙으로 판정하고 실행하지 않는다. 재개 줄을 보는 windows-7과 product-9는 PowerShell의 `Set-Location -LiteralPath '…'; claude --resume …`과 cmd의 `cd /d "…" && …`를 그렇게 판정했다. 그래서 이 영역의 FIXED는 Windows에서 돌려 본 결과가 아니다.

product-5와 product-15는 코드만이 아니라 문서의 문장도 판정한다. product-15는 브라우저 프로필에 남는 토큰을 두고, README와 ARCHITECTURE와 `docs`의 다른 문서(이 문서도 든다)가 토큰이 디스크에 없다고 말하는지 본다. be0fa8f에서 판정을 PARTIAL로 만든 줄은 이 문서가 옛 README의 그 문장을 인용한 줄이었다. 그래서 이 문서는 그 문장을 옮겨 적지 않는다. 문서는 `test/` 아래도 링크하지 않는다. windows-10의 대조군은 `test/`를 뺀 사본에서 `npm run check`를 돌리므로, 그런 링크가 있으면 링크 검사가 실패해 UNDECIDED가 된다.

2차에서 바뀐 스크립트는 3c036e5(product-15, security-5), 22d4c2e(product-4, product-9, security-4, windows-7), ec7c26b(product-15), e51b84c(17개), 001d837(product-4, security-4)이다. 링크가 실행 토큰 대신 일회용 티켓을 싣고(D32) 결정이 본 길이를 싣게 되자(D41), `#token=`만 읽던 스크립트는 대조군에서 멈춰 UNDECIDED를 냈다(45ccf70에서 17개). e51b84c는 그 17개가 `POST /api/claim`으로 `#ticket=` 링크를 쓰고, 브라우저 링크는 `POST /api/tickets`로 찍고, 거부에 `shownLength: 0`을 싣게 했다. 고친 17개는 0851be3에서 OPEN 17, 491c1c8에서 FIXED 16 · PARTIAL 1(product-11: TLS를 끝내는 터널 뒤의 `Origin: https://…`가 403, 1차와 같다), f342aba에서 FIXED 17이었다. product-11이 f342aba에서 FIXED인 것은 서버가 `https://<Host>` 출처를 받기 때문이다. gate-hooks-12의 본 길이나 product-14의 경로 조건을 되돌리면 UNDECIDED가 되므로 두 변경이 모두 필요하다.

#### PARTIAL로 남은 것

최종 머리에서 PARTIAL인 다섯이다. 괄호 안의 커밋은 그 사실을 잰 커밋이다.

| 스크립트 | 남은 것 | 관련 |
|---|---|---|
| security-4 | 기다리는 승인 요청의 상한([ARCHITECTURE의 보안 절](ARCHITECTURE.md#보안))까지는 토큰 없는 가짜 요청도 받는다. 보드의 아홉 세션에 26개가 들어가 아홉 세션 모두 나를 기다림이 됐다. 개요가 요청의 머리만 실어(D41) `/api/overview`는 0.02–0.03 MB에 머물렀고 페이지는 멈추지 않았다(45ccf70). 001d837의 스크립트로 풀어 둔 f342aba에 대고 돌려도 PARTIAL이었다고 적혀 있다 | D16 |
| security-5 | `--open`은 브라우저 실행기에 한 번만 쓰는 `#ticket=` 링크를 넘긴다(D32). 실행기의 명령줄에서 그 링크를 읽어 브라우저보다 먼저 쓴 프로세스가 페이지를 얻고, 사람의 브라우저는 410 `ticket_used`를 받으며 관제탑은 두 쪽을 이름 대는 경보를 낸다(45ccf70). 감사는 Linux에서 누구나 읽을 수 있는 `/proc/<pid>/cmdline`으로 이것을 보였다. Windows(`cmd /c start`)와 macOS(`open`)에서도 링크는 실행기의 명령줄에 실리지만 그곳에서는 돌려 보지 않았다 | D8의 남는 위험 |
| core-3 | 서브에이전트의 변경은 세션의 증거에 닿는다(발견의 경우와 변형 6개 모두 맞다). 같은 스크립트의 다른 경우인 아무것도 바꾸지 않은 세션의 유일한 검사 실패는 증거 상태가 변경 없음인 채로 스트립에 "검사 실패 · 변경 없음"(`check_failed`, 등급 2)으로 오른다(45ccf70) | — |
| core-5 | `docker build -t shop-api .`와 `npm run build:docs`는 빌드로 세어, 변경 뒤에 이것만 돌아도 검증됨이 된다. 감사의 입력 29개 가운데 이 둘이 남았고 변형 57개는 모두 맞다(45ccf70) | D12 |
| core-12 | 프롬프트가 붙여 넣은 `<command-name>…</command-name>`이나 `<local-command-stdout>…`으로 시작하면 그 프롬프트가 지워지거나 명령 이름으로 바뀐다(변형 10개 중 4개). 문장 가운데에서 인용한 태그와 감사의 프롬프트 2개는 맞다(45ccf70) | GROUND-TRUTH §2 "재지 못한 것" |

#### 발견과 판정

| 스크립트 | 0851be3에서 본 결함 | 최종 머리 (2026-12-05) |
|---|---|---|
| windows-1 | `/proc`가 없는 관제탑(Windows, macOS)이 Linux 안(WSL, 컨테이너)에서 쓴 레지스트리를 읽으면 살아 있는 세션을 죽었다고 봤다 | FIXED |
| windows-2 | 드라이브 문자 작업 디렉터리에서 Git Bash식 경로(`/c/Users/…`)로 프로젝트 파일을 바꾼 명령이 변경으로 세어지지 않았다 | FIXED |
| windows-3 | PowerShell 도구로 바꾼 파일(`Set-Content`, `Remove-Item`, `del` 같은 것)이 변경으로 세어지지 않아 검증됨이 남았다 | FIXED |
| windows-4 | 게이트가 PowerShell·cmd의 흔한 표기(블록 본문, 대입, `.exe`·`.cmd`, 줄인 스위치, `cmd /c`)를 놓치고, `-ErrorAction`이나 `2>$null`이 붙은 무해한 정리는 물었다 | FIXED |
| windows-5 | PowerShell 명령에서 백슬래시로 끝나는 따옴표 경로가 뒤의 명령을 삼켜 게이트와 증거가 그 명령을 보지 못했다 | FIXED |
| windows-6 | BOM이 붙은 `config.json`(Windows PowerShell 5.1의 `Set-Content -Encoding UTF8`, `Out-File`)을 읽지 못해 사용자의 게이트 규칙이 훅에서도 관제탑에서도 꺼졌다 | FIXED |
| windows-7 | 재개 명령 복사가 Windows 디렉터리에 대해 어느 Windows 셸도 받지 않는 줄(`cd D:\… && claude …`)을 줬다 | FIXED |
| windows-8 | 다른 프로세스가 잡고 있어 열리지 않는 트랜스크립트 하나가 그 세션이 아니라 스캔 전체를 멈췄다 | FIXED |
| windows-9 | `--host localhost`에서 localhost가 다른 루프백 주소(Windows의 `::1`)로 먼저 풀리면 관제탑은 그 주소에서 듣고 훅은 그곳을 보지 않아, 지시가 전달되지 않고 게이트는 터미널에 물었다 | FIXED |
| windows-10 | 경로에 `[…]`가 든 체크아웃에서 테스트 실행기가 테스트를 하나도 돌리지 않고 성공을 보고했다 | FIXED |
| security-1 | 8,000자가 넘는 게이트 명령에서 승인 카드는 앞 8,000자만 보여 주고, 허용은 명령 전체를 통과시켰다 | FIXED |
| security-2 | 토큰 없는 `POST /hook/approval`이 승인 저널과 데스크의 메모리를 끝없이 키웠다 | FIXED |
| security-3 | `centaur snapshot`이 가렸다고 한 파일에 JSON 키, `postgres://` 비밀번호, `curl -u`, Basic 인증, 벤더 키, `vault login`, 히어독 속 개인 키가 그대로 있었다 | FIXED |
| security-4 | 토큰 없는 승인 요청 300개가 모두 받아들여져 진짜 요청을 묻고, 보드 전체를 나를 기다림으로 바꾸고, `/api/overview`를 16 MB로 키웠다 | PARTIAL |
| security-5 | `--open`이 토큰이 든 링크를 브라우저 실행기의 인자로 넘겨, 같은 기계의 누구나 프로세스 표에서 토큰을 읽었다 | PARTIAL |
| gate-hooks-1 | 하위 명령 앞의 옵션이나 래퍼(`git -C … push --force`, `kubectl -n prod delete`, `sudo -u`, `timeout`, 프로그램의 절대 경로)가 있으면 게이트가 묻지 않았다 | FIXED |
| gate-hooks-2 | 복합 구문(`if … then`, `for`, 서브셸, 그룹, `$(…)`, `bash -c`, `ssh`, 셸에 먹인 히어독, PowerShell 블록) 안의 명령을 게이트가 보지 못했다 | FIXED |
| gate-hooks-3 | 상태 디렉터리에 쓸 수 없으면(가득 찬 볼륨, 디렉터리가 된 이벤트 파일) 규칙에 걸린 명령이 질문 없이 지나갔다 | FIXED |
| gate-hooks-4 | 가장 평범한 재귀 삭제와 변경 폐기 표기(`rm -r`, `rm -R`, `find -delete`, `xargs rm`, `git clean --force -d`, `git checkout -f`, `Remove-Item -r -fo`)를 놓쳤다 | FIXED |
| gate-hooks-5 | 주석 속 아포스트로피, 이스케이프된 따옴표, 알아보지 못한 히어독이 뒤의 명령을 삼켰다 | FIXED |
| gate-hooks-6 | `config.json`의 실수(`disable`의 다른 형태, BOM, `extraRules`의 `null`, `tool` 없는 규칙)가 게이트를 조용히 끄거나 사용자 규칙을 버렸고, `centaur doctor`는 괜찮다고 했다 | FIXED |
| gate-hooks-7 | 긴 히어독 뒤의 `git push --force`가 승인 카드에 보이지 않았다 | FIXED |
| gate-hooks-8 | 데이터 삭제 규칙이 따옴표 안의 `DELETE FROM`, `TABLE` 없는 `TRUNCATE`, 히어독·파이프·컨테이너 exec로 가는 SQL을 놓쳤다 | FIXED |
| gate-hooks-9 | 다시 만들 수 있거나 임시인 대상의 예외가 프로젝트 밖의 삭제(`/tmp/../home/…`, `~/build`, `$TMPDIR/../project`)까지 덮었다 | FIXED |
| gate-hooks-10 | 무해한 일상 명령(`rm -rf node_modules 2>/dev/null`, `--dry-run`, `--help`, `terraform plan -destroy`, 히어독 속 글)을 막았다 | FIXED |
| gate-hooks-11 | 증거 상태가 명령이 한 일과 어긋났다. 아무것도 검사하지 않는 명령이 검증됨을 만들고, 대량 수정이 검증됨을 지우지 못하고, 옵션이나 래퍼 뒤에서 실패한 검사가 기록되지 않고, 따옴표 안의 `>`가 수정 후 미검증을 만들었다 | FIXED |
| gate-hooks-12 | `--host`로 띄운 관제탑을 훅이 찾지 못해 게이트는 카드 대신 터미널에 묻고 지시는 대기열에 남았다 | FIXED |
| core-1 | 필드 타입이 예상과 다른 레코드 하나가 스캔을 그 세션에서 멈춰 뒤의 세션을 읽지 못하게 했고, `tower`·`doctor`·`snapshot`이 1로 끝났다 | FIXED |
| core-2 | 관제탑이 시작할 때 보관된 세션을 `--resume`으로 이어도 보드에 돌아오지 않았다 | FIXED |
| core-3 | 서브에이전트가 바꾼 파일이 세션의 증거 상태에 닿지 않았다 | PARTIAL |
| core-4 | 아직 도는 백그라운드 작업(워크플로, 백그라운드 에이전트)을 내 차례로 읽었다 | FIXED |
| core-5 | 아무것도 확인하지 않는 명령(`npx tsc --version`, `pytest --collect-only` 같은 것)이 검증됨을 만들고, PowerShell로 바꾼 파일이 검증됨을 지우지 못했다 | PARTIAL |
| core-6 | 파일을 바꾸지 않는 명령(따옴표 안의 `>`, `git checkout -b`)이 수정 후 미검증을 만들었다 | FIXED |
| core-7 | pid가 재사용된 죽은 세션을 관측된 살아 있는 세션으로 보고했다 | FIXED |
| core-8 | 작업 알림·다른 세션의 메시지·예약으로 깨어난 턴이 턴으로 잡히지 않아, 보고가 다른 국면의 제목이 되거나 사라졌다 | FIXED |
| core-9 | 레지스트리를 쓸 수 없을 때, 바쁜 서브에이전트를 기다리는 세션을 응답 없음으로 올리고 그 서브에이전트를 더 읽지 않았다 | FIXED |
| core-10 | Claude Code가 오류 메시지 레코드를 쓰면 컨텍스트 계기가 0으로 떨어졌다 | FIXED |
| core-11 | 검색이 60건 상한을 발견 순서대로 채워 진행 중인 세션을 놓치고, 서브에이전트를 보지 않고, 멈췄다고 말하지 않았다 | FIXED |
| core-12 | 슬래시 명령 태그를 인용한 사람의 프롬프트를 로컬 명령으로 보고 지우거나 바꿨다 | PARTIAL |
| product-1 | 10,448자 명령에서 승인 카드가 앞 8,000자만 보여 주고 자른 것을 알리지 않았다 | FIXED |
| product-2 | 스냅샷이 "credentials masked"라고 출력한 파일에 감사의 비밀 14개가 그대로 있었다 | FIXED |
| product-3 | 관제탑이 멈추거나 다시 시작해도 열린 페이지는 그렇다고 말하지 않고, 눌러도 아무 일이 없는 허용 버튼을 내놓았다 | FIXED |
| product-4 | 900px 창에서 다른 세션의 승인 요청이 화면에 보이지 않았고, 거둬진 뒤에는 흔적이 없었다 | FIXED |
| product-5 | 관제탑 없이도 훅이 세션에 북극성을 다시 넣는데 README, `centaur doctor`, 훅 머리말은 아무 영향이 없다고 했다 | FIXED |
| product-6 | 지시 작성란이나 북극성 편집기를 연 직후 친 키가 단축키로 처리됐다 | FIXED |
| product-7 | `centaur snapshot -h`가 파일을 쓰고 `tower -h`가 관제탑을 띄웠다. 오타 옵션은 조용히 무시됐다 | FIXED |
| product-8 | 오래된 세션만 있는 보드가 세션이 없다고만 하고 보관된 세션으로 가는 길이 없었다 | FIXED |
| product-9 | 재개 명령 복사가 공백이 든 디렉터리와 Windows 디렉터리에서 셸이 받지 않는 줄을 줬다 | FIXED |
| product-10 | 한 줄 요약이 식별자의 `_`, `*`, 백틱을 지웠다(`user_id` → `userid`) | FIXED |
| product-11 | `--host 0.0.0.0`으로 띄운 관제탑이 이 기계의 주소나 터널 이름으로 온 요청을 거절했다 | FIXED |
| product-12 | 스냅샷과 타임라인이 동작하지 않는 컨트롤(원본 버튼, 시간 범위 버튼)을 내놓고 시간 축을 틀리게 적었다 | FIXED |
| product-13 | 원본 레코드를 연 채 Escape를 누르면 세션까지 닫히고, 포커스가 뒤의 페이지에 남고, `j`가 뒤의 세션을 바꿨다. 서브에이전트는 마우스로만 열렸다 | FIXED |
| product-14 | 저장되지 않은 북극성, 이미 거둬진 승인에 대한 결정, 읽히지 않는 `config.json`을 화면이 알리지 않았다 | FIXED |
| product-15 | README·ARCHITECTURE·UI 문구·스킬이 코드와 달랐다(토큰의 자리, 툴팁, △, 언어, 스킬) | FIXED |

이 열은 cca1e60의 트리에서 54개를 모두 돌린 판정이다(2026-12-06).

#### 다시 돌리기

```
node test/audit/run.mjs [체크아웃] [--json <파일>] [id | 영역 …]
```

- 체크아웃을 주지 않으면 현재 디렉터리를 본다. `core-3`처럼 id를, `core`처럼 영역을 주면 그것만 돈다.
- 스크립트마다 한 줄이 나온다: id, 판정, 걸린 초, 스크립트 마지막 줄의 앞 160자. 판정 줄이 없거나 종료 코드와 맞지 않으면 판정 자리에 `NO VERDICT`가 온다. 끝에 나온 판정마다 그 수를 적은 합계가 온다: `<판정> <n> · <판정> <n> … — <n> script(s) against <체크아웃>`. `--json`은 스크립트마다 판정, 종료 코드, 마지막 줄 전체, 걸린 시간을 파일로 남긴다.
- `run.mjs`는 판정이 모두 FIXED일 때만 0으로, 아니면 1로 끝난다.
- 한 발견의 사례를 하나하나 보려면 스크립트를 따로 `LEDGER_VERBOSE=1`로 돌린다. 사례는 stderr로 나온다: `LEDGER_VERBOSE=1 node test/audit/core-3.mjs <체크아웃>`.
- 다른 커밋은 풀어서 넘긴다. 스크립트는 넘긴 체크아웃에 아무것도 쓰지 않고, 자기 디렉터리의 스크립트를 넘긴 체크아웃에 대고 돈다. bash에서는 `mkdir -p <dir> && git archive 0851be3 | tar -x -C <dir> && node test/audit/run.mjs <dir>`. PowerShell에서는 바이너리를 파이프로 넘기지 말고 파일을 거친다(같은 `git archive -o`와 `tar -xf … -C`를 bash에서 확인했고, PowerShell에서는 돌리지 않았다):

  ```
  git archive -o "$env:TEMP\audit.tar" 0851be3
  New-Item -ItemType Directory <dir> | Out-Null
  tar -xf "$env:TEMP\audit.tar" -C <dir>
  node test/audit/run.mjs <dir>
  ```

- Node 22 이상이 필요하다. 17개 스크립트가 Playwright로 Chromium을 띄우고(`npm ci`, `npx playwright install chromium`), Playwright가 없으면 그 스크립트는 UNDECIDED로 끝난다. gate-hooks-3의 절반(실제로 가득 찬 볼륨)은 Linux의 `unshare`가 있어야 돌고, 없으면 고친 트리에서 UNDECIDED가 된다. windows-10은 `node --test`가 인자를 glob으로 읽는 Node(21 이상)에서만 판정하고 Node 20에서는 UNDECIDED다. 스크립트 하나가 240초를 넘기면 끊긴다.
- 감사는 Linux에서만 돌렸고 Windows와 macOS에서는 돌려 보지 않았다. CPU 4개의 컨테이너에서 54개는 합쳐 256초 걸렸다(cca1e60).

### 규모와 시간

값마다 잰 커밋과 잰 쪽을 붙인다. 작성자나 검증자가 잰 값은 그들이 저장해 둔 출력과 보고에 적은 것이고, 이 문서를 쓴 쪽이 다시 재지 않았으면 그렇게 적는다. 벽시계 값은 실행마다 흔들린다.

아래 첫 표는 1차 코드로 쟀다. 2차에서 인덱스와 서버, 게이트가 바뀐 뒤로는 다시 재지 않았다.

| 무엇 | 값 | 커밋, 날짜 |
|---|---|---|
| 세션 600개, 트랜스크립트 합계 209 MB | 관제탑 실행부터 링크 출력까지 2.4초 안, `/api/overview` 0.70 MB를 0.05–0.09초, 상주 메모리 약 220 MB | f406154, 2026-12-02 |
| 만든 함대 52 MB의 스냅샷 | 가리면 6.5–7.2초, 가리지 않으면 3.5–3.7초. 세 번씩 | a9925cf, 2026-12-02. 가림과 스냅샷 코드는 73e31bc까지 그대로다 |
| 해석하는 가장 긴 명령줄(200,000자)의 게이트와 명령 해석 | `{`를 이어 쓴 줄 41 ms, PowerShell의 `@{a=1;`를 이어 쓴 줄 88 ms, `psql -c "$(…)"`를 겹친 줄 647 ms. 50,000자에서는 10 ms, 17 ms, 162 ms. 세 번 가운데 가장 빠른 값 | 73e31bc, 2026-12-02 |

2차에서 잰 것은 그 변경의 작성자가 쟀고 다시 재지 않았다.

| 무엇 | 값 | 커밋 |
|---|---|---|
| 상태 줄 한 번의 시작 | 21번씩 잰 중앙값이 80–108 ms(`node -e 0`은 약 20–29 ms). 대부분 공유 모듈(`i18n.js`, `state.js`, `words.js`)을 불러오는 시간이다. Linux 컨테이너 한 곳에서만 쟀다 | e838932 |
| 페이지의 갱신 한 번이 옮기는 양 | 전체 읽기에 대어 60턴 데모 세션에서 18.3%(144,381 B 중 26,401 B), 데모 열 세션을 합쳐 25.8%, 한 턴짜리 세션에서 23–39%. 목표는 20%였다 | 22d4c2e |
| 작업 공간 파일 하나의 디코드와 가림 | 동기로 돌아 그동안 관제탑의 이벤트 루프를 막는다. 만든 1 MiB 파일에 약 0.5초, 정책 상한(`workspace.maxFileKiB`)에서 약 5초 | cb55dd9 |

#### A1

훅이 트랜스크립트의 머리 너머에서 첫 작업 프롬프트를 찾는 읽기(D61). 검증자들의 값이고 다시 재지 않았다.

| 무엇 | 값 | 커밋과 잰 쪽 |
|---|---|---|
| 작업 프롬프트가 없는 43.6 MB 트랜스크립트 | 33,554,432바이트(32 MiB)를 122–147 ms에 읽었다 | ca453ba(L1의 첫 판), L1 검증자 |
| 110 MB의 실제 트랜스크립트 | 10.7 MB를 읽고 첫 작업 프롬프트를 56 ms에 찾았다 | 7195c75, A1 문서 검증자 |

#### A2

긴 세션 하나를 읽는 관제탑. 갈래의 작성자와 검증자들의 값이고, 이 문서를 쓴 쪽은 다시 재지 않았다. 측정 컨테이너에 있던 긴 세션 트랜스크립트의 사본으로 쟀다. 처음 23,097줄(100.6 MB)을 읽힌 뒤, 관제탑을 띄운 측정은 300줄을 초당 5줄씩 덧붙였고, 인덱스만 부른 측정(1초 틱, 상세, 개요)은 한 차례에 5줄씩 30차례, 150줄을 덧붙였다. 사본 전체는 24,597줄, 105 MB이고, 서브에이전트 트랜스크립트는 339개(694.9 MB)다. "갈래"는 갈래의 작성자, "검증자"는 첫 판의 규모 검증자, "확인 검증자"는 고친 머리의 검증자다.

| 무엇 | 기준 851a94f | 고친 뒤 (커밋과 잰 쪽) |
|---|---|---|
| 1초 틱의 중앙값 | 갈래 21.5 ms | 782f6bf 갈래 8.8 ms, a7bedc1 검증자 9.0 ms |
| 1초 틱이 읽는 서브에이전트 | 339 | 782f6bf부터 30. 10초의 전체 스캔은 339 |
| 상세의 중앙값 | 갈래 38.1 ms | 782f6bf 갈래 15.6 ms, a7bedc1 검증자 16.3 ms |
| 바뀐 것 없는 개요와 상세 | 갈래 45.6 ms | 782f6bf 갈래 13.0 ms |
| 명령 탭의 첫 줄(명령 3,175개, 목록 2,124 KB) | 갈래 1,125 ms | 782f6bf 갈래 1,077·964 ms, 같은 트리로 보이는 짧은 실행 1,152 ms(트리는 출력에 없다). a7bedc1 검증자 1,006–1,309 ms, 중앙값 1,107 ms. 요청 자체는 검증자가 잰 37–52 ms, 갈래가 잰 39–68 ms이고, 나머지는 페이지가 읽고 그리는 시간이다. e115b34에서 갈래가 잰 `?limit=200`의 쪽은 123 KB를 17 ms |
| 흐름 탭을 열고 초당 5줄씩 늘 때, 관제탑이 쉴 때보다 더 쓴 CPU(한 코어 기준) | 검증자 11.0%, 갈래 10.7% | 4e1573f에서 `?since`로 읽을 때 갈래 7.9%, 확인 검증자 8.5%. 전체를 읽을 때 갈래 7.8%. 목표는 5% |
| 바뀔 때마다 가벼운 상세 | 검증자 192.1 KB | e115b34 갈래: 전체 194.4 KB, `?since` 55.5 KB(최대 71.2 KB). a7bedc1 검증자와 4e1573f 갈래도 `?since` 55.5 KB |
| 그동안 관제탑 RSS 최대 | 갈래 422 MB, 검증자 532 MB | 4e1573f 갈래 415·449 MB, 확인 검증자 413 MB |
| 세션 300개(40턴씩, 만든 것)를 하나씩 상세로 본 뒤 힙 | 갈래 91.3 MB | a7bedc1 갈래 128.5 MB, 4e1573f 갈래 94.6 MB |
| 첫 읽기(24,597줄, 명령 3,375개, 6.05–6.51초) 가운데 끝난 명령을 적는 데 든 시간(`noteEnds`) | — | 4e1573f 갈래 11–17 ms |

리드 수정의 검증자는 만든 300턴 세션 32개를 하나씩 상세로 본 뒤의 힙도 쟀다. 4e1573f(이야기를 8개 둠)에서 84.2 MB에서 91.6 MB로, 82db4f6(32개를 둠)에서 84.4 MB에서 113.3 MB로 늘었다. 둔 이야기 하나에 약 927 KiB다. 정한 모양의 글로 만든 세션이라 실제 세션의 이야기는 이와 크게 다를 수 있다.

#### B

터미널과 페이지가 쪽과 바뀐 줄로 읽을 때와 그 배치. 갈래의 작성자, 수정자, 검증자들의 값이고, 이 문서를 쓴 쪽은 다시 재지 않았다. "갈래"는 그 갈래의 작성자와 그 갈래의 첫 수정자, "수정자"는 둘째·셋째 바퀴의 작성자다. 갈래의 보고에는 잰 커밋이 적혀 있지 않아, 커밋 칸의 7a03816·3177e23·4783c85·5e47c85는 그 갈래나 바퀴의 마지막 커밋으로 본 것이다. 페이지의 측정은 Linux의 Chromium에서, 한 번씩 쟀다.

| 무엇 | 값 | 커밋과 잰 쪽 | 조건 |
|---|---|---|---|
| 이 저장소 폴더의 `watch`가 읽는 세션과 바이트 | 모든 프로젝트 80개 세션 882.4 MB → 이 폴더 1개 세션 869.2 MB | 7a03816, 갈래 L6 | 측정 컨테이너의 프로젝트 폴더 38개, 30일. 디렉터리 목록과 파일 크기만 보고 트랜스크립트를 열지 않았다. 바이트는 서브에이전트 파일을 넣은 것이다 |
| 같은 것, 위 폴더를 읽는 규칙 뒤 | 모두 80개 904.4 MB, 저장소 폴더 1개 891.3 MB, 그 아래 `src`에서도 1개 891.3 MB. 규칙 전의 `src`는 80개 887.7 MB | 4783c85, 갈래 L6. 규칙 전의 값은 7a03816의 L6 정합성 검증자 | 같음 |
| 관제 터미널이 상세 전체를 읽은 횟수 | 바뀐 것 없는 25회차에 6번 → 0번 | 7a03816, 갈래 L6 | 관제탑을 품은 관제 터미널이 세 세션을 따라감. `Index#detail`을 감싸 셈 |
| 일하는 서브에이전트가 시계로 조용해질 때 | 조용해진 뒤 15회차 안에 상세 읽기 1번, 그다음 15회차에 0번 | 4783c85, 갈래 L6 | 가짜 시계로 회차마다 1초 |
| 터미널 묶음의 배치(`fitGroups`, `wrapGroups`) | 5,968줄에서 폭을 넘은 줄 0, 쪼개진 묶음 0 | 7a03816, L6 배치 검증자 | 한글·이모지·결합 문자로 만든 무작위 묶음 3,000벌, 폭 20–119, `since.h` 머리가 있고 없이 |
| 관제 터미널의 읽는 중 행 | `세션 6개를 읽는 중 (5.6 MB)…`가 216 ms에, 꼬리말이 517 ms에 찍히고, 화면과 기록에 남은 사본 0 | 7a03816, L6 배치 검증자 | 실제 pty(python3), 80×30, 세션 6개 |
| 명령 탭의 첫 줄 | 1,044 ms(목록 2,124 KB, 3,175행) → 151·132 ms(123 KB, 200행) | 3177e23, 갈래 L7. 전의 값은 같은 하네스로 기준 쪽 페이지를 띄운 것 | 측정 컨테이너의 긴 세션 사본(마지막 1,500줄을 뺀 것, 서브에이전트 디렉터리 없음), Chromium 1920×1080, Node 22 |
| 바뀔 때마다 받는 가벼운 상세 | 194.1 KB → 55.2 KB(`?since=`) | 3177e23, 갈래 L7 | 같은 사본이 60초 동안 초당 5줄씩 자람(바뀜 60번) |
| 흐름 탭을 연 관제탑이 쉴 때보다 더 쓴 CPU | 3.5% → 4.0%(한 코어 기준) | 3177e23, 갈래 L7 | 같음. 한 번씩이라 차이로 보지 않는다 |
| 명령 탭을 연 채 자랄 때 | `?after` 60번, 합 47 KB, 가장 큰 쪽 2 KB, 가장 긴 요청 26 ms, CPU 3.8% | 3177e23, 갈래 L7 | 같음 |
| 그동안 관제탑 RSS | 97–159 MB → 89–135 MB | 3177e23, 갈래 L7 | 같음 |
| 명령 탭 퍼저 | 요청마다 1,200 ms 늦춘 씨앗 2: 3177e23에서 37개 빠짐 → 어긋남 0(DOM 237행, 관제탑 267개). 새 쪽 3초 늦춤과 12줄 몰아 쓰기의 씨앗 3: 6개 빠짐 → 0. 백그라운드 명령의 씨앗 3: 잘못 놓임 → 0 | 5e47c85, 갈래 L7(L7 확인 검증자도 같은 값). 앞의 값은 3177e23에서 같은 퍼저로 잰 것이고, 37개는 L7 정합성 검증자도 봤다 | 실제 관제탑, 검증자의 퍼저 |
| 작은 글과 탭 기호의 대비 | 밝은 테마 `--faint` 3.01 → 4.90(종이), 2.77 → 4.51(안쪽). 어두운 테마 3.84 → 4.95, 4.18 → 5.38. 나를 기다림 탭의 기호 2.35 → 6.87, 쉬는 중 2.57 → 6.27 | 3177e23, 갈래 L7 | `l7-contrast.test.js`가 토큰으로 셈 |
| 빨간 말과 머리 기호의 대비 | `--alarm-ink` 밝은 보드에서 5.35:1(`--alarm`은 4.01:1), 어두운 테마 5.65:1(보드)·4.93:1(종이). 머리의 기호 4.52–6.04:1(전의 ⚑ 1.86:1, ○ 2.04:1) | 5e47c85, 갈래 L7. 전의 값은 3177e23의 L7 사용·배치 검증자 | 같음 |
| 멈춤이 있는 머리의 너비 | 문서 폭이 창과 같다(ko·en 1024–1920px). 전에는 1,357, 1,447, 1,515, 1,609 px | 5e47c85, 갈래 L7 | 멈춤을 넣은 데모 보드 |
| 레일이 붙은 덱의 칩 줄 | 1920px에서 두 줄인 데모 덱 10개 가운데 9개 → 한국어 1366·1920px 모두 덱 2와 10만 두 줄, 영어 1920px 덱 2·3·10, 1366px 덱 2·3·7·10. 1600px은 모두 두 줄 | 5e47c85, 갈래 L7. 앞의 값은 3177e23의 L7 사용·배치 검증자 | 데모 덱 10개 |
| 1600–1919px에서 덱의 폭과 칩 줄 | 덱은 1600px에서 804 px, 1700px에서 882 px, 1800px에서 960 px, 1899px에서 1,037 px. 모든 덱이 두 줄인 것은 한국어 1600·1700px, 영어 1600·1700·1800·1850px이다. 두 줄인 덱은 한국어 1800·1850px에서 10개 가운데 3개, 1899px에서 2개, 영어 1899px에서 6개다 | 폭과 1600·1700px의 줄은 e41a023의 페이지 쪽 수정자, 1800–1899px은 물결 B 문서의 검증자(b43a4f6을 합친 트리, 수정자의 탐침으로 1600·1700·1800·1850·1899·1920px) | 레일 붙음, 데모 덱 10개 |
| 검증 칩의 판정이 잘린 수 | 1366·1600·1920px에서 36 → 0, 1024px에서 11 → 0 | e41a023, 페이지 쪽 수정자 | 한국어와 영어, 데모 덱 |
| 표나 코드가 첫 절인 보고 카드의 높이 | 477, 455, 350, 329 px → 43 px | e41a023, 페이지 쪽 수정자 | |
| 경고하는 띠가 있는 머리의 높이 | 1100–1599px 68 px, 1024px 81 px, 영어 1200px 88 px, 1600px 이상 48 px | e41a023, 페이지 쪽 수정자 | |
| 영어 1024×768의 첫 턴 줄 | 덱 2: 773 px → 744 px(판정 "Unchecked edits"). 덱 5: 784 px | 1bcb058과 b40ada1의 패치, 셋째 바퀴 페이지 쪽 수정자 | 접힘은 768 px |
| 영어 1920×1080의 흐름 시작 | 덱 3과 5: 502 px(예산 454 px) → 424 px. 머리의 단추에 자간 .15px(1.7% 넓게)를 주면 461 px. a1b833b의 CI 러너에서는 ubuntu 461 px, windows 463 px | 502는 1bcb058의 셋째 바퀴 페이지 쪽 수정자, 424는 9c6a82d의 수정자, 461은 리드(edb1a3c 앞의 트리), 러너의 수는 그 CI의 E2E 로그가 남긴 진단 줄 | 502는 머리가 두 줄, 카드의 이름 줄이 두 줄, 칩 두 줄. 424는 셸 메뉴의 짧은 이름으로 머리의 단추가 머리 첫 줄에 들 때(약 5.6 px 여유), 461은 단추가 둘째 줄로 갈 때. 칩 두 줄, Linux의 두 대체 글꼴 |
| 상태 줄 둘째 줄의 격자 | 10,452행 가운데 98행에서 첫 묶음 뒤의 묶음이 남아 일하는 세션의 이름을 줄였다. 98행 모두 멈춤이 있고 세션 4–8개, 103–186칸이다 | 셋째 바퀴 확인 검증자, 58a87e8을 합친 트리(510d76c 위) | 함대 1–8개와 긴 이름의 함대, 60–260칸, ko·en, 멈춤 있고 없이. 서울 시간대 |
| 다른 세션 줄의 테스트와 가동 시간 | `os.uptime()`을 60초로 두고 단위 테스트 전체를 돌리면 그 테스트 하나만 실패한다 | 리드, a264b0c 앞의 트리(커밋은 남기지 않았다) | 측정 컨테이너 |

#### C

리드가 쟀다. 첫 화면은 C2 수정 갈래의 측정 스크립트로 2f70a10과 930f513을 데모 덱 docs-site와 data-pipeline, 한국어와 영어로 견줬다.

| 무엇 | 2f70a10 → 930f513 |
|---|---|
| docs-site 보고의 첫 문장이 칠해진 곳 | 1366×768과 1920×1080: 3곳(상태 줄, 카드, 턴 창) → 턴 창 1곳. 1024×768에서 띠를 접으면 3곳 → 1곳, 띠가 펼쳐져 있으면 2곳(상태 줄, 카드) → 0곳 |
| data-pipeline 보고의 네 문장이 칠해진 수 | 1366·1920·1024(띠 접음): 3·2·1·1 → 1·1·1·1. 1024(띠 펼침): 2·1·0·0 → 0·0·0·0 |
| "확인함으로 표시" | 어디서나 2곳(머리, 카드) → 머리 1곳 |
| 탭의 위쪽 | 1366 한국어 404 → 383 px, 영어 457 → 416 px. 1920 한국어 367 → 346 px. 1024 한국어 띠 접음 429 → 388 px, 띠 펼침 641 → 599 px |
| 옆 스크롤과 콘솔 오류 | 둘 다 0 |

긴 세션의 흐름 탭은 A2의 하네스로 930f513을 두 번 쟀다(101 MB 트랜스크립트의 사본, 초당 5줄씩 60초, 흐름 탭을 연 Chromium 하나, 두 번째는 다른 일이 돌지 않을 때). 관제탑이 쉴 때보다 더 쓴 CPU는 한 코어의 9.6%와 9.3%다. 4e1573f의 7.9–8.5%보다 조금 많고 목표 5%에 닿지 않았다(D68의 대가). 가벼운 상세는 변경마다 55.7 KB, 명령 탭의 첫 줄은 195 ms와 133 ms, 상주 메모리는 359–421 MB다.

#### 랙의 폭 (D79)

`node test/measure/rack-widths.mjs`(데모 관제탑, 스크롤바를 그린 Chromium)로 잰 것이다. 앞은 ccbe4ea(`git archive`한 사본을 `--repo`로. 페이지의 코드는 6722035와 같다), 뒤는 10a9141이다(나이를 지금 줄의 끝으로 옮긴 뒤. 페이지의 코드는 1110bcc와 같다). 2026-12-07, 측정 컨테이너(Linux, Playwright 1.63의 Chromium 1243, 4 CPU, 픽셀 비 1). 한 폭마다 높이 601 · 633 · 737 × ko/en × 보드와 덱 하나(refund-api)라 스트립 84개를 센다(쉬는 구역은 접혀 7개씩). 데모의 펄스와 시각 문구 때문에 앞의 값은 실행마다 1–2개 흔들린다(1200–1599px의 이름 잘림이 이 실행에서 26–28/84, 다른 실행에서 28–29/84).

| 폭 | 랙 px | 덱 px(보드) | 이름 잘림 | 두 줄 이름 | 프로젝트 온전 | 지금 줄 잘림 | 스트립 높이 px(보드) | 연료 막대 |
|---|---|---|---|---|---|---|---|---|
| 981 | 240 → 240 | 726 → 726 | 72/84 → 0/84 | 0 → 0 | 0/60 → 24/60 | 84/84 → 72/84 | 34 → 53–54 | 없음 → 가장자리 |
| 1024 | 240 → 240 | 769 → 769 | 72/84 → 0/84 | 0 → 0 | 0/60 → 24/60 | 84/84 → 72/84 | 34 → 53–54 | 없음 → 가장자리 |
| 1199 | 240 → 240 | 944 → 944 | 72/84 → 0/84 | 0 → 0 | 0/60 → 24/60 | 84/84 → 72/84 | 34 → 53–54 | 없음 → 가장자리 |
| 1200 | 280 → 280 | 905 → 905 | 28/84 → 0/84 | 0 → 0 | 7/60 → 38/60 | 36/84 → 48/84 | 72–73 → 72–73 | 곁 → 가장자리 |
| 1280 | 280 → 280 | 985 → 985 | 26/84 → 0/84 | 0 → 0 | 7/60 → 38/60 | 36/84 → 48/84 | 72–73 → 72–73 | 곁 → 가장자리 |
| 1366 | 280 → 280 | 1071 → 1071 | 26/84 → 0/84 | 0 → 0 | 7/60 → 38/60 | 36/84 → 48/84 | 72–73 → 72–73 | 곁 → 가장자리 |
| 1536 | 280 → 280 | 1241 → 1241 | 26/84 → 0/84 | 0 → 0 | 7/60 → 38/60 | 36/84 → 48/84 | 72–73 → 72–73 | 곁 → 가장자리 |
| 1599 | 280 → 280 | 1304 → 1304 | 26/84 → 0/84 | 0 → 0 | 7/60 → 38/60 | 36/84 → 48/84 | 72–73 → 72–73 | 곁 → 가장자리 |
| 1600 | 352 → 352 | 1233 → 1233 | 0/84 → 0/84 | 0 → 0 | 48/60 → 60/60 | 36/84 → 36/84 | 72–73 → 72–73 | 곁 → 곁 |
| 1920 | 422 → 422 | 1483 → 1483 | 0/84 → 0/84 | 0 → 0 | 60/60 → 60/60 | 35/84 → 36/84 | 72–73 → 72–73 | 곁 → 곁 |

- 데모의 이름은 뒤에서 모든 폭에서 한 줄이다. 981px부터 지금 줄의 오른쪽 여백은 나이의 자리라(한국어 59px, 영어 47px. 앞에서는 10px이고 나이가 이름 줄에 있었다) 지금 줄 잘림이 늘고, 이름 줄의 프로젝트가 더 온전하다. 나이를 이름 줄에 둔 K3의 첫 꼴(2bdcfe4)은 981–1199px에서 두 줄 이름 12(data-pipeline, 73px), 프로젝트 온전 12/60, 지금 줄 잘림 48/84, 1200–1599px에서 25/60, 36/84, 1600에서 48/60이었다. 덱을 연 보드의 스트립은 `l`에서 53–54px로 앞뒤가 같다. 표식이 있는 스트립과 없는 스트립의 높이는 같은 폭 단계 안에서 같다(`marks.test.js`).
- 덱의 첫 턴 줄(`--base`, 두 데모를 같은 순간에 나란히, 페이지에서 잰 위치): 981 · 1024 · 1199 · 1200 · 1280 · 1366 · 1440 · 1536 · 1599 × 높이 601 · 633 · 737 × ko/en × 데모 덱 8개, 432곳 모두에서 덱의 폭이 앞뒤 같고, 첫 턴 줄이 앞보다 낮은 곳이 없다. 머리가 낮아진 곳에서 그만큼 높다(영어 981px 56px, 981 · 1024px 13px, 영어 1200px 0–20px). 랙을 316–352px(981–1199px에서 240–288px)로 넓혔던 2a8c622는 같은 셈으로, 목록이 스크롤된 채 열리는 열 번째 덱을 뺀 378곳 가운데 102곳에서 첫 턴 줄이 5.7–67.3px 낮았고(1199–1599px, 크기 54개 가운데 39개에서 덱 1–6개), 세 곳(한국어 1280×737과 영어 1366×737의 덱 4, 영어 1199×737의 덱 1)에서는 첫 화면을 벗어났다.
- 연료 막대: 981–1599px에서는 모든 스트립에서 아래 가장자리(높이 3px)에 있고 글의 줄 상자에 닿는 곳이 0이다. 1600px부터와 561–980px는 곁이고, 560px 이하에는 없다.
- 레일을 붙인 덱: 1200에서 랙 280px · 덱 565px, 1366에서 280px · 731px로 앞뒤가 같다. 이름 잘림은 14/42 · 13/42 → 0/42 · 0/42다. 1599(뒤에서만 쟀다)에서는 280px · 964px, 이름 잘림 0/42다. e2e가 1415 · 1440px에서 스크롤바를 그린 채 덱이 780px 이상인지 잰다(1415에서 780px, 1440에서 805px).
- 머리: 집계의 폭이 1200–1599px에서 279–358px → 156–161px, 981–1199px에서 142–325px → 138–143px. 높이 633에서 계정 띠의 보이는 폭(한국어 · 영어)은 1200에서 5 · 0px → 201 · 118px, 1280에서 85 · 1px → 281 · 198px, 1366에서 171 · 87px → 367 · 284px, 1024에서 0 · 0px → 125 · 43px. 머리의 높이는 영어 981px에서 117px → 61px, 영어 1200px에서 68px → 48px, 1024px에서 61px → 48px이다.
- 긴 이름(높이 633, 보드와 덱): 앞에서는 4분에 쓴 픽스처 하나로, 뒤에서는 다섯 나이(4분, 25분, 3시간, 10시간, 2일)에 쓴 픽스처마다 관제탑 하나씩으로 쟀다. 재는 동안 시계가 흘러 4분과 25분은 6–7분과 28분으로 읽혔다. 40자 이름은 앞에서 모든 폭에서 한 줄로 잘렸고(981–1199px 6자, 1200–1599px 13자, 1600 24자, 1920 34자가 보였다), 뒤에서는 1200–1920px에서 다섯 나이 모두 온전하다(1599px까지 두 줄 92–93px, 레일을 붙인 1200 · 1366 · 1599px에서도. 1600에서 두 줄, 1920에서 한 줄. 4분에 쓴 픽스처가 1px 낮다). 981 · 1024 · 1199px에서는 다섯 나이 모두 두 줄 뒤에 잘린다(37자가 보인다). 끝 글자만 다른 쌍은 앞에서 1600px 아래 모든 폭에서 갈리지 않았고(같은 앞말 4–10자만 보였다), 뒤에서는 모든 폭과 나이에서 온전하다. 981–1199px에서는 표식을 단 `-a`가 두 줄(73–74px), `-b`는 한 줄이고, 1200px부터는 둘 다 한 줄이다(`l` 72–73px).
- 나이를 이름 줄에 둔 K3의 첫 꼴(8f22b01을 `--repo`로, `--quick`: 1024 · 1366 · 1536, 보드)에서 같은 다섯 나이의 40자 이름은 1366 · 1536px에서 "4분" · "2일"과 영어의 "4m" · "3h" · "10h" · "2d"에 온전하고 "25분" 36자, "25m" 37자, "3시간" 36자, "10시간" 34자에서 잘렸다. 1024px에서는 24–31자였다. 쌍의 `-a`는 1366 · 1536px에서 "25분" · "25m" · "3시간" · "10시간"에 두 줄(92px)이었고, `-b`는 "10시간"에 두 줄이었다.
- 모든 조합(뒤는 372쪽)에서 가로 넘침 0, 콘솔 오류 0, 표식이나 시각이 이름 · 지금 줄 · 제목의 글자를 덮는 곳 0(앞뒤 같다). 글자는 그 상자의 내용 칸까지로 센다: 말줄임표는 안쪽 여백이 아니라 내용이 끝나는 곳에서 끝나고, 지금 줄은 그 오른쪽 여백을 나이에 내준다(나이의 글자와 지금 줄의 내용 끝 사이 8px 이상).
- 랙 밖(`--other`, 1024 · 1366 · 1920 × ko/en): 타임라인 이름 잘림 1/7 → 0/7(모든 폭). 작업 화면에서 영어 "journal (inferred)"가 옆 칸의 "2 agent(s) · 27,828 tokens"를 10×16px 덮던 것이 0. 덱의 24px 아래 누를 자리 9 → 0. 그 24px은 덱의 머리, 칩 줄, 북극성, 흐름 탭의 도구 줄의 높이와 첫 턴 줄의 자리를 바꾸지 않는다(`layout.test.js`가 24px 규칙 앞의 스타일시트로 되돌려 견준다). 흐름 탭의 거르개(24.75px)는 도구 줄(27.75px)의 위아래 가장자리에서 1px씩 떨어진다(앞은 22.75px로 2px씩, 2bdcfe4는 26.75px로 0px라 눌린 거르개의 테두리가 목록의 윗줄에 닿았다).
- 좁은 꼴(`--other`, 390×844 · 720×1024 × ko/en, 보드): 390에서 이름은 7개 모두 숨김 → 7개 모두 온전, 프로젝트 0/5 → 5/5, 곁의 표식이나 시각이 지금 줄의 글자를 덮는 곳 3 → 0, 스트립 57–58 → 58–59px, 가장 좁은 지금 줄 236 → 257px(뒤의 값은 영어, 한국어는 254px). 720에서 이름 잘림 2/7 → 0/7, 가장 좁은 지금 줄 432 → 391px, 덮는 곳은 앞뒤 0. 가로 넘침과 콘솔 오류는 앞뒤 0.
- 나이를 지금 줄의 줄 끝, 제 폭으로 옮긴 뒤(c2a7550, 2026-12-07, D11 수정 갈래, 같은 컨테이너). 데모의 보드에서 스트립 7개의 지금 줄이 말줄임표 앞에 그린 글자의 합(사람의 눈으로 잰 도구, 스크롤바를 그린 Chromium, 밝음)을 나이가 이름 곁에 있던 ac61c3d, 가장 넓은 꼬리표의 자리를 비워 둔 8db9c5d, c2a7550 차례로 견줬다(`git archive`한 사본).
- 머리의 계정 띠(c2a7550, 2026-12-07, 높이 633. 데모의 띠는 `rack-widths.mjs`가, 5시간 · 7일 한도가 알려진 두 묶음의 띠는 `l7-page.test.js`의 픽스처로 쟀다): 데모의 띠(묶음 하나)는 981px 한국어와 1024 · 1200px 영어에서 그려지지 않고, 1024 · 1200 · 1280px 한국어와 1280 · 1366px 영어에서 온전하다. 두 묶음의 띠는 1024px 한국어와 1024 · 1200px 영어에서 그려지지 않고, 1200 · 1280px 한국어와 1280 · 1366px 영어에서 첫 묶음만 그려진다. 어느 크기에서도 잘린 글자나 말줄임표가 없다(앞의 8db9c5d는 1024px 영어에서 "Li…"를 그렸다).

  | 폭×높이 | ko | en | 온전한 지금 줄(7개 가운데, ko · en) |
  |---|---|---|---|
  | 1280×601 · 1366×633 · 1536×737 | 112 / 90 / 97 | 134 / 115 / 117 | 4 / 3 / 3 · 4 / 3 / 3 |
  | 1920×1080 | 172 / 152 / 159 | 192 / 178 / 180 | 5 / 4 / 4 · 4 / 4 / 4 |
  | 1024×768 | 15 / 65 / 76 | 26 / 88 / 92 | 0 / 1 / 1 · 0 / 1 / 1 |

  스트립마다로는 1280–1536px 한국어에서 refund-api 15 → 11 → 13자(55자 가운데), release-cleanup 25 → 16 → 19자(57자), docs-site 17 → 13 → 14자(34자), data-pipeline 16 → 11 → 12자(16자)다. `rack-widths.mjs`(전체 표, `--other`, `--decks --base`로 ccbe4ea의 사본과 나란히)로는 앞의 10a9141과 같다: 지금 줄이 말줄임표로 끝나는 스트립 981–1199px 72/84, 1200–1599px 48/84, 1600px부터 36/84, 스트립 높이 53–54 · 72–73px, 긴 이름과 끝 글자만 다른 쌍의 줄 수와 높이(위), 372쪽에서 가로 넘침 · 콘솔 오류 · 글자를 덮는 표식이나 시각 0, 390px 가장 좁은 지금 줄 254(ko) · 257px(en). 덱의 첫 턴 줄은 432곳 모두 ccbe4ea보다 낮지 않다(영어 981px 56px, 981 · 1024px 13px, 영어 1200px 0–20px 높다). 머리의 계정 띠는 상자의 폭이 같고, 묶음째 덜어 내므로 데모의 띠(묶음 하나)는 981px 한국어와 1024 · 1200px 영어에서 그리지 않는다.

#### 사람의 순간 (D80)

K4a 갈래가 쟀다. 갈래의 끝 86c96d5와 기준 6722035(`git archive`로 꺼낸 트리), 2026-12-07, Linux 컨테이너, Node 22.23.5, Playwright 1.63.0의 Chromium(스크롤바를 켠 채 `ignoreDefaultArgs: ['--hide-scrollbars']`). 실제 claude는 돌리지 않았고 함대는 만든 것이다: "보통" = 질문하는 세션 1과 편집 · 푸시 · PR · 압축 · 깨운 턴이 있는 끝난 세션 3, "헤드리스" = 보통 + 일하는 헤드리스 세션 1. 브라우저의 알림은 대역(`Notification`을 바꿔 넣고 관제탑의 스위치와 닫은 줄을 `localStorage`에 둔다)으로 네 상태를 만들었다: 첫 상태(권한 `default`, 꺼짐), 그 상태에서 줄을 닫음, 막힘(`denied`, 헤드리스 Chromium이 스스로 내는 값), 켜짐(`granted`). 측정 스크립트와 그 결과(80행)는 저장소에 두지 않았다.

기준과 견준 대기열의 위끝(px, 괄호는 기준과의 차이):

| 폭×높이 | 언어 | 기준 | 보통 · 첫 상태 | 보통 · 닫음 / 막힘 / 켜짐 | 헤드리스 · 네 상태 모두 |
|---|---|---|---|---|---|
| 1024×737 | ko | 152.5 | 176 (+23.5) | 152.5 (0) | 176 (+23.5) |
| 1280×601 | ko | 139.5 | 163 (+23.5) | 139.5 (0) | 163 (+23.5) |
| 1366×633 | ko | 139.5 | 163 (+23.5) | 139.5 (0) | 163 (+23.5) |
| 1536×737 | ko | 139.5 | 163 (+23.5) | 139.5 (0) | 163 (+23.5) |
| 1920×737 | ko | 139.5 | 163 (+23.5) | 139.5 (0) | 163 (+23.5) |
| 1024×737 | en | 152.5 | 176 (+23.5) | 152.5 (0) | 176 (+23.5) |
| 1280×601 | en | 139.5 | 163 (+23.5) | 139.5 (0) | 163 (+23.5) |
| 1366×633 | en | 139.5 | 163 (+23.5) | 139.5 (0) | 163 (+23.5) |
| 1536×737 | en | 139.5 | 163 (+23.5) | 139.5 (0) | 163 (+23.5) |
| 1920×737 | en | 139.5 | 163 (+23.5) | 139.5 (0) | 163 (+23.5) |

since 줄은 모든 행에서 서 있었고 높이는 기준의 부제와 같은 21px이다. 그래서 since 줄만으로는 대기열이 움직이지 않는다(닫음 · 막힘 · 켜짐 열). 움직이는 것은 떠날 때의 줄 하나(19.5px와 위 여백 4px)이고, 서는 때는 둘이다: 일하거나 기다리는 헤드리스 세션이 있는 동안, 그리고 실제 브라우저의 첫 상태에서 나를 기다리는 세션이 있는 동안(사람이 켜거나, 브라우저가 막거나, 줄을 닫을 때까지). 이 네 항목의 함대에서는 어느 크기에서도 화면 안에 다 들어오는 대기열 항목 수가 기준과 같았다(4개). 가로 넘침 0, 콘솔 오류 0.

86c96d5에서 since 줄과 부제를 견준 것(같은 함대를 "방금 다 봄"(`seenAt` = 지금)으로 한 탑과, 두 탑 모두 헤드리스 줄이 선 채로. 구현 때의 측정 스크립트를 86c96d5에서 다시 돌렸고, 구현 때의 14행과 같다):

| 폭×높이 | 언어 | since 줄 높이 / 부제 높이 | 대기열 위끝(since / 부제) | 보인 묶음 | 가로 넘침 | 콘솔 오류 |
|---|---|---|---|---|---|---|
| 981×737 | ko | 21 / 21 | 176 / 176 | 6/6 | 없음 | 0 |
| 1024×737 | ko | 21 / 21 | 176 / 176 | 6/6 | 없음 | 0 |
| 1200×633 | ko | 21 / 21 | 163 / 163 | 6/6 | 없음 | 0 |
| 1280×601 | ko | 21 / 21 | 163 / 163 | 6/6 | 없음 | 0 |
| 1366×633 | ko | 21 / 21 | 163 / 163 | 6/6 | 없음 | 0 |
| 1536×737 | ko | 21 / 21 | 163 / 163 | 6/6 | 없음 | 0 |
| 1920×737 | ko | 21 / 21 | 163 / 163 | 6/6 | 없음 | 0 |
| 981×737 | en | 21 / 21 | 232 / 232 | 5/6 | 없음 | 0 |
| 1024×737 | en | 21 / 21 | 176 / 176 | 6/6 | 없음 | 0 |
| 1200×633 | en | 21 / 21 | 183 / 183 | 6/6 | 없음 | 0 |
| 1280×601 | en | 21 / 21 | 163 / 163 | 6/6 | 없음 | 0 |
| 1366×633 | en | 21 / 21 | 163 / 163 | 6/6 | 없음 | 0 |
| 1536×737 | en | 21 / 21 | 163 / 163 | 6/6 | 없음 | 0 |
| 1920×737 | en | 21 / 21 | 163 / 163 | 6/6 | 없음 | 0 |

떠날 때의 줄은 설 때 19.5px 한 줄이다(헤드리스 줄은 한국어 29자, 영어 67자). 640px 영어 e2e에서는 묶음이 오른쪽부터 빠지고 보인 묶음은 모두 온전했다.

#### 승인 카드와 탭의 아이콘 (D81, D82)

K4b 갈래가 데모 관제탑과 헤드리스 Chromium으로 쟀다(측정 컨테이너, 2026-12-07).

- 띠: 데모 관제탑(`runTower({demo: true})`), 데모 세션 4(ci-flake, 첫 프롬프트 "main의 CI가 간헐적으로 실패해."), 요청 `git push --force origin main`(한 줄 카드)과 `git fetch origin\ngit push --force origin main`(카드). 폭 × 높이는 1920×1080, 1536×737, 1440×900(밝음·어둠), 1366×633, 1280×601, 1200×800, 1199×800, 1024×768, 390×844이고, 각각 ko-KR·en-US로 쟀다. 띠가 접혀 시작하는 창(1280×601, 390×844)은 펼쳐서 쟀다. 전후 모두 같은 스크립트로 쟀다(전: ac61c3d, 후: 2345786과 abf8667, 둘의 값이 같다). 40가지 모두 띠와 카드의 높이가 같다(1200px 이상 한 줄 카드 띠 60px, 카드 띠 283px, 1199px 이하 249·268px, 390px 276·295px). 가로 넘침 0, 콘솔 오류 0. 북극성은 카드에서 명령을 이름하는 줄에, 한 줄 카드에서 명령의 줄에 서고 어느 단추와도 겹치지 않는다. 잘린 것은 5가지(1200 en 한 줄 카드, 390 ko·en의 둘씩)다. 중간에 단추 아래의 제 줄로 쟀을 때(a289987)는 1200px 이상 한 줄 카드 띠 82px, 카드 띠 307px, 1199px 이하 273·292px였고, 그때 `layout` e2e가 1920의 흐름 시작(430px > 420px)과 1024의 첫 턴 줄(789px > 768px)에서 실패했다. 허용과 거부의 채움은 `rgb(255, 253, 248)`로 같다(전에는 허용 `rgb(38, 34, 30)`). 테두리는 허용이 잉크색, 거부가 경보색이다.
- 좁은 폭의 카드: 첫 프롬프트가 같은 두 세션(하나는 터미널에 앉은 세션이라 북극성이 있고, 하나는 헤드리스라 없다)에 같은 명령(2줄, 20줄 769자, 40줄, 200줄)을 요청하고 카드 높이를 견줬다. 폭 360, 390, 414, 470, 480, 490, 560, 600, 700, 768, 820, 900, 981, 1024, 1199(높이 900) × ko-KR·en-US, 120가지. abf8667에서 120가지 모두 높이가 같고 가로 넘침 0이다. 여백이 줄의 간격이던 0d3268e에서는 480(ko·en, 20줄)과 490(ko 40줄·200줄, en 20줄)의 다섯 가지에서 북극성이 있는 카드가 18px 높았다(명령을 이름하는 말이 둘째 줄로 감김, 북극성의 폭 0). 북극성의 자리가 16px보다 좁으면 아무것도 보이지 않고, 넓어지면 전과 같은 자리(말 뒤 16px)에서 글이 시작한다(470–520px을 2px마다, 20줄 명령, ko·en).
- 아이콘: `faviconHref(0)`와 `faviconHref(3)`을 16·32·64px로, 밝은 탭 줄(`#dee1e6`)과 어두운 탭 줄(`#35363a`) 위에, 색과 흑백으로 그렸다.
- 데모가 띄우는 요청(release-cleanup, 첫 프롬프트 37자, 2026-12-07, D11 수정 갈래): 띠를 펼치고 허용이 준비된 뒤, 북극성 글의 글자 가운데 말줄임표 앞에 온전히 그려진 것을 셌다(스크롤바를 그린 Chromium, `git archive`한 8db9c5d → c2a7550, 한국어 · 영어. 승인 카드가 그리는 모양은 d2e3884부터 같다. da0856f는 translate 속성만 바꿨고, 9cafddc에서 다시 재도 같다). 한 줄 카드에서 1200×800 1 · 0 → 12 · 0, 1280×601 13 · 0 → 22 · 13, 1366×633 24 · 12 → 30 · 23, 1536×737 37 · 30 → 37 · 37, 1920×1080 37 · 37 → 37 · 37. 카드에서 1024×768 37 · 37(앞뒤 같다), 390×844 0 · 0(앞뒤 같다, 출처 말까지). 앞에서는 title이 글의 조각에만 있어 1200px 영어와 390px에서 줄의 어느 점도 title에 닿지 않았고(1280px 영어는 잰 도구에 따라 갈렸다), 뒤에서는 모든 크기에서 줄의 모든 점이 닿는다.

#### 세션 얼굴 (D83)

`node test/measure/rack-widths.mjs --faces`로 쟀다. e19670e(얼굴의 자리가 스위치를 따르고 그림이 `loading="lazy"`인 코드. bfe3f8d에서 이 스크립트로 잰 값과 모든 칸이 같다(그사이 스크립트는 얼굴을 기다리는 조건만 바꿨다: 자리마다 그림이 서고, 그려진 그림이 다 올 때까지)), 2026-12-07, 측정 컨테이너(Linux, Playwright 1.63의 Chromium 1243, 4 CPU, 스크롤바를 그림, 픽셀 비 1, 높이 737), ko · en. 데모 함대(보드와, 첫 스트립 refund-api의 덱을 연 페이지. 1366px에서는 레일을 붙인 덱도)와 긴 이름 픽스처(보드, 다섯 나이 4분–2일마다 띄운 관제탑 하나씩, 데모 일곱에 셋을 더한 열 스트립)를 폭마다 얼굴을 끈 페이지와 켠 페이지로 나란히 쟀다. 스트립의 얼굴은 문턱을 치우고 `.app.w-xl`의 모든 폭에서 그렸다(문턱을 고르는 측정이라서. 커밋한 페이지는 1920px 아래의 스트립에 그리지 않는다). 칸은 얼굴이 더 자른 제목 줄의 수(끈 → 켠 페이지에서 잘린 수)와, 덱 머리의 사실 줄이 끝을 넘친 폭(px)이다. 긴 이름 픽스처의 다섯 나이는 모두 같은 수를 냈다.

| 폭 | 랙 px | 데모의 제목 줄 | 긴 이름의 제목 줄 | 덱 머리의 사실 줄 넘침 px |
|---|---|---|---|---|
| 981 | 240 | 스트립 얼굴 없음 | 스트립 얼굴 없음 | ko 132 → 162, en 170 → 200 |
| 1024 | 240 | 스트립 얼굴 없음 | 스트립 얼굴 없음 | ko 89 → 119, en 127 → 157 |
| 1366 | 280 | 스트립 얼굴 없음 | 스트립 얼굴 없음 | 0 → 0. 레일을 붙이면 ko 127 → 157, en 165 → 195 |
| 1600 | 352 | 1 (2 → 3) | 2 (3 → 5) | ko 33 → 63, en 71 → 101 |
| 1680 | 370 | 1 (2 → 3) | 2 (2 → 4) | ko 0 → 1, en 9 → 39 |
| 1760 | 387 | 1 (1 → 2) | 2 (1 → 3) | 0 |
| 1800 · 1840 | 396 · 405 | 1 (1 → 2) | 1 (1 → 2) | 0 |
| 1920 | 422 | 1 (0 → 1) | 1 (0 → 1) | 0 |
| 1999 · 2048 · 2560 | 440 · 451 · 460 | 0 | 0 | 0 |

어느 폭에서도 얼굴은 이름, 프로젝트, 지금 줄을 더 자르지 않았고 스트립과 덱 머리의 높이를 바꾸지 않았다(두 함대, 두 언어). 얼굴을 켠 페이지는 같은 evaluate 안에서 얼굴과 `has-face`를 치운 채로 한 번 더 읽었다(시계가 그사이 아무것도 옮기지 못한다): 그 페이지 170개의 스트립 1,550개 모두에서 스트립 · 이름 · 프로젝트 · 지금 줄 · 나이의 상자가 백분의 일 픽셀까지 같았고, 덱 머리의 높이도 같았다. 끈 페이지와 켠 페이지를 따로 띄워 견준 값은 시계를 탄다: 영어 1600px에서 지금 줄의 가장 좁은 폭이 228 → 231px로 달랐는데, 스트립에 얼굴이 없는 덱을 연 페이지도 243 → 246px로 같게 달라 두 페이지 사이에 나이의 꼬리표가 바뀐 것이다. 덱을 연 페이지의 스트립에는 얼굴이 없다. 40자 이름은 얼굴이 있어도 981 · 1024px에서 두 줄 뒤에 잘리고(40자 가운데 37자), 1366–1840px에서 두 줄, 1920px부터 한 줄로 온전하다. 끝 글자만 다른 쌍은 모든 폭에서 갈린다. `test/e2e/faces.test.js`는 29–40자 이름 열 개(한글 이름 하나 포함)를 데모 스트립마다 넣고, 얼굴을 그린 채와 치운 채를 같은 프레임에서 1920 · 1999 · 2048 · 2560px에서 견준다. 스트립의 높이, 이름의 높이와 폭, 프로젝트와 지금 줄의 폭, 나이의 자리가 같다. 덱 머리의 높이도 1024 · 1366 · 1920px에서 같은 방식으로 같다. 같은 테스트는 키트의 자료를 붙든 채 연 1920px 보드와 덱, 다시 켠 스위치에서 그림이 오기 전과 뒤의 이름 · 제목 줄 · 지금 줄 · 덱 머리 글의 자리가 같은지도 본다. 얼굴을 켜면 1920px의 데모 보드는 `faces.js`, `cast/cast.js`, `cast/cast.json`과 그려진 얼굴의 그림 여섯을 더 받는다. 1440px 보드와 900px 페이지는 키트만 받고 그림은 받지 않으며, 1440px 덱은 제 그림 하나만 받는다. 끄면 하나도 받지 않는다.

덱 머리의 느슨한 권한 모드 표지는 데모의 settlement-export 덱(편집 자동 수락)에서 쟀다. e19670e, 2026-12-07, 같은 컨테이너, 스크롤바를 그린 Chromium, 높이 737, ko · en, 얼굴을 끈 채와 켠 채. 981 · 1024 · 1366(레일을 붙인 것도) · 1600 · 1680 · 1920px 모두에서 표지는 사실 줄의 맨 앞(줄의 왼쪽 끝에서 0px)에 온전했다. 그 덱의 사실 줄은 얼굴을 켜면 30px 더 넘친다(한국어 981px 317 → 347px, 한국어 1366px 0 → 2px, 영어 1920px 38 → 68px). 고치기 전(7faf2f4: 1326692에 main을 합친 것, 높이 768에서 고치기 전에 돌린 `faces.test.js`의 단언)에는 표지가 진입점 뒤에 있어, 981px에서 한국어 82px 가운데 38px, 영어 73px 가운데 23px만 보였고 얼굴을 켜면 8px와 0px였다. 1024px에서는 81 · 66px이 얼굴을 켜면 51 · 36px였다. 측정 스크립트는 저장소에 없고, 981 · 1024 · 1366px의 같은 단언을 `faces.test.js`가 돈다.


#### 세션 얼굴의 원판 (D95)

위의 [세션 얼굴 (D83)](#세션-얼굴-d83)은 0.4.0의 자리(제목 줄의 앞 30px)를 잰 것이다. 0.5.0의 원판(1200px부터 탭 칸 아래 28px)은 f64ce11에서 쟀다(2026-12-13, 측정 컨테이너, 헤드리스 Chromium, 픽셀 비 1, 스크롤바를 그림). `test/e2e/faces.test.js`가 1280×601 · 1366×633 · 1536×737 × ko · en마다 실행마다 수를 찍는다: 데모 일곱 스트립에 29–40자 이름 열 개씩 넣은 70쌍 가운데 얼굴이 없을 때 2쌍, 있을 때 같은 2쌍이 잘리고, 시험은 그 둘을 같은 쌍의 모음으로 붙잡는다. 420쌍 가운데 얼굴 없이 온전한 408쌍에서 얼굴이 자르는 것은 0이다. 앞의 자리(글 왼쪽에 4px를 더 둔 5d20038)에서는 얼굴이 있을 때 측정 컨테이너에서 3쌍, CI의 ubuntu에서 5쌍이 잘렸다([49078248337](https://github.com/d-j-lee/centaur-tower/actions/runs/49078248337)). 얼굴이 자르는 이름이 없다는 것은 글꼴 여덟 가지로 재서 192/192가 같았다(리드).

- 탭의 색: 데모의 보드에서 얼굴이 없을 때 11,703 px²에 대해 9,472 px²(80.9%), 덱을 연 보드에서 8,632 px²에 대해 5,862 px²(67.9%).
- `node test/measure/rack-widths.mjs --faces`: 얼굴이 자르는 이름 0, 프로젝트 0, 높아진 스트립 0, 옮긴 상자 0. 5d20038에서는 프로젝트 28, 높아진 스트립 10, 옮긴 상자 118이었다.
- 한 줄 승인 행(1280×601): 영어 허용 단추가 "Lift brake"가 된 뒤 영어는 북극성 37자 가운데 12자(242px), 한국어는 14자(238px)를 그린다. 전에는 영어가 측정 컨테이너에서 2자, CI의 ubuntu에서 0자였다. 한 줄 행이 1280px부터인 지금의 수는 [화면](#화면)의 북극성 줄에 있다. `band.test.js`가 실행마다 그 수를 찍는다.
- 한계: Windows의 글꼴과 실제 125 · 150% 배율로는 재지 않았다. Windows CI의 E2E가 실행마다 그 수를 찍는다.

#### 훅 한 번

`hooks/hooks.json`의 명령줄을 셸 없이 띄워 실제 모양의 입력 JSON을 표준 입력에 넣고 닫은 뒤, `spawn` 직전부터 자식의 `close`까지 잰 벽시계 시간이다. 8f22b01(플러그인 0.3.0, 훅 닫힘은 7388fea까지 같다)에서 측정 에이전트가 쟀고, 두 에이전트가 그 원시 출력에서 수를 다시 세어 같은 값을 얻었다(2026-12-07). Node 22.23.5, CPU 4개의 Linux 컨테이너 한 곳. 다른 일이 돌아 1분 부하 평균이 4.7–7.2이던 때다. 설정마다 준비 3번 뒤 40번씩, 설정의 순서를 회차마다 섞어 세 번(설정마다 120번). 관제탑을 띄운 채 모든 설정을 돈 패스와, 관제탑을 내린 뒤 바닥과 관제탑 없는 길만 다시 돈 패스가 있고, 범위는 두 패스의 것이다. p90은 가장 가까운 순위다. 모듈만 불러오기는 `node --input-type=module -e "await import('<체크아웃>/src/hooks/hook.js')"`이고, 북극성 차례의 `UserPromptSubmit`은 정책의 `northStar.everyPrompts` 번째 프롬프트로 만들었다. 측정 스크립트는 저장소에 없다.

| 길 | 중앙값 | p90 | 최댓값 |
|---|---|---|---|
| `node -e ""` | 28–29 ms | 40 ms | 70–94 ms |
| 훅의 모듈만 불러오기 | 54–59 ms | 75–80 ms | 122–144 ms |
| 관제탑에 묻지 않는 길: 관제탑이 없을 때의 모든 이벤트(북극성 차례의 `UserPromptSubmit`은 트랜스크립트에서 읽음), 관제탑이 있어도 규칙에 걸리지 않은 `PreToolUse`와 받을 것이 없는 `PostToolBatch`·`UserPromptSubmit`·`Stop` | 62–73 ms | 81–99 ms | 126–201 ms |
| 관제탑에 묻는 길: 북극성 차례의 `UserPromptSubmit`(관제탑이 답함), 규칙에 걸려 보는 사람 없이 `ask`로 돌아온 `PreToolUse` | 102–103 ms | 134–148 ms | 200–295 ms |

묻는 길이 더 쓰는 약 40 ms는 대부분 Node가 `fetch`를 처음 부를 때의 준비다. 한 프로세스에서 첫 `fetch`가 23–62 ms(열 번, 거절되는 포트에도), 두 번째가 0.2 ms였다(보고). `PostToolUse`는 등록하지 않으므로 잰 것은 `PostToolBatch`다. Bash · PowerShell · MCP 도구 호출 하나가 든 묶음은 `PreToolUse`와 `PostToolBatch`를 차례로 띄워(`hooks/hooks.json`의 매처) 이 부하에서 약 130 ms를 쓰고, 그 밖의 도구는 묶음마다 `PostToolBatch` 한 번이다. 독립 검증자가 7388fea에서 두 번 더 돌렸을 때는 부하에 따라 움직였다: 부하 3.6–5.6에서 묻지 않는 길 중앙값 58–70 ms·p90 75–86 ms, 묻는 길 96–99 ms·119–128 ms, 부하 7–11에서는 모두 약 1.4배였다(다른 검증자가 같은 방법으로 부하 7–11에서 다시 돌렸을 때는 1.0–1.2배였다). 관제탑에서 사람이 결정하는 동안의 기다림, 지시가 기다릴 때의 `Stop`·`PostToolBatch`, 긴 트랜스크립트의 첫 읽기([A1](#a1)), macOS의 프로세스 시작은 재지 않았다. Windows와 실제 Claude Code 안의 시간은 아래에 있다. 입력은 GROUND-TRUTH §3의 키를 갖췄고, `PostToolBatch`는 호출 둘과 그 결과로 약 6 KB, `Stop`은 1.2 KB의 `last_assistant_message`를 실었다. 관제탑이 있는 길은 `centaur demo --port 0`을 띄우고 그 상태 디렉터리를 `CENTAUR_HOME`으로, 데모가 아는 세션으로 쟀고, 걸리는 명령은 내장 규칙 `force-push`의 것이다. 모든 자식에 scratch `HOME`·`TMPDIR`·`CENTAUR_HOME`·`CLAUDE_CONFIG_DIR`을 줬다. 측정 스크립트는 저장소에 두지 않았다.

**Windows, Claude Code 안.** 첫 파일럿 PC(Windows 11 데스크톱, Node 22.17.0, 다른 Claude Code 세션들이 돌던 때)에서 0.5.1의 훅이 실제 `claude -p` 일곱 번 동안 걸린 시간이다. Claude Code가 트랜스크립트의 `hook_success`와 `stop_hook_summary`에 남긴 `durationMs`를 읽었다(2026-12-15, [GROUND-TRUTH §3](GROUND-TRUTH.md#실측-마켓플레이스로-설치-windows)). 아무것도 내지 않은 `PreToolUse`에는 이 값이 없다. 사람이 실제로 기다리는 것은 이쪽이다.

| 훅 | 관제탑 없음 (1번) | 관제탑이 떠 있음 (6번) |
|---|---|---|
| `PreToolUse`(게이트에 걸린 `git push --force`, 승인 요청을 올리고 `ask`) | — | 306–2,277 ms |
| `PostToolBatch` | 284 ms | 312–1,734 ms |
| `Stop`과 그 둘째 훅(깨우기 대기자, 꺼져 있음) | 282 · 381 ms | 391–1,217 · 355–1,644 ms |

같은 훅이 실행마다 세 배에서 일곱 배까지 달랐다. 사용자 설정을 뺀 실행(다른 훅이 함께 돌지 않음)도 그 범위 안이었다.

**Windows, Claude Code 밖.** 같은 PC에서 0.5.1(919c7d1)의 훅을 셸 없이 `spawnSync`로 25번씩 띄웠다(준비 2번 뒤). 관제탑은 없었고 상태 디렉터리는 빈 스크래치 폴더였다. 두 번 돌렸고, 범위는 두 실행의 중앙값이다. 두 번째 실행에서는 `NODE_COMPILE_CACHE`를 켠 것과 끈 것을 견줬다. 측정 스크립트는 저장소에 없다.

| 길 | 중앙값 | p90 | 캐시를 켰을 때의 중앙값 |
|---|---|---|---|
| `node -e ""` | 120 ms | 126 ms | — |
| `PreToolUse`(Bash, 규칙에 걸리지 않음) | 152–191 ms | 175–462 ms | 193 ms |
| `PreToolUse`(MCP 도구) | 154–163 ms | 161–296 ms | 161 ms |
| `PostToolBatch` | 160–163 ms | 173–195 ms | 181 ms |
| `UserPromptSubmit`(북극성 차례 아님) | 179–200 ms | 238–286 ms | 190 ms |

Claude Code 밖에서는 Linux 컨테이너의 두세 배이고 그 대부분이 node 프로세스를 띄우는 비용(120 ms)이다. 컴파일 캐시는 중앙값을 잡음 밖으로 움직이지 않았다. Claude Code 안의 값이 밖의 중앙값보다 1.5배에서 열 배 넘게 긴 까닭(Claude Code가 훅을 띄우는 길, PC의 부하, 관제탑에 묻는 시간)은 가르지 않았다. 0.5.3은 `PostToolBatch`를 빼고(D103) 훅이 앞에서 읽는 것을 줄였다(D104). 셸 호출마다 뜨는 `PreToolUse`를 `if`로 거르는 쪽은 [SEEDS](SEEDS.md#s83-훅-처리기의-if로-pretooluse를-미리-거른다)의 S83이다.

### 독립 설계 검증이 찾은 것

첫 구현 중에(2026-11-30, 커밋 74d73b8 이전) 맥락을 공유하지 않은 에이전트가 설계와 그때의 코드를 검토해 12건을 보고했다. 대부분 실행으로 보였다. 첫 줄의 결함이 권위를 데스크의 메모리에 두는 이유다(D6, D11).

| 발견 | 대응하는 장치 |
|---|---|
| 감독받는 세션이 상태 파일과 저장된 토큰으로 스스로 승인하고 다른 세션에 지시를 심을 수 있었다(치명). 훅이 대기열 파일을 직접 집어 가는 방식에서 실행으로 보였다 | 사람이 남긴 것의 권위는 데스크의 메모리(D6), 토큰은 상태 디렉터리에 쓰지 않음(D8), 게이트는 제한만(D7) |
| 답할 수 없게 된 질문과 훅이 죽은 승인 요청이 나를 기다림에 영영 남았다 | 사람의 다음 프롬프트와 중단이 대기를 푼다. 프로세스 종료와 경과 시간이 상태에 들어간다. 승인 요청은 만료된다 |
| 권한 프롬프트 상태가 승인 뒤에도 남고, 다른 도구가 끝나면 지워졌다 | 권한 프롬프트를 도구 호출마다 따로 추적한다. 프롬프트 뒤에 쓰인 레지스트리나 그 호출을 지나간 트랜스크립트만 답한 것으로 본다 |
| 검증됨이 관측이 아니었다: 히어독 본문, 커밋 메시지, 파이프 뒤의 종료 코드 | 명령줄 해석기, 결과 가려짐, 셸이 한 변경의 감지(D9) |
| pid 재사용, 같은 세션 id의 낡은 레지스트리 파일, 다른 pid 네임스페이스 | `procStart` 대조, 살아 있는 항목 우선, 확인할 수 없으면 확인할 수 없다고 한다 |
| 지시 전달이 훅의 사실과 어긋났다: 서브에이전트가 가로채고, 실패한 도구 뒤에는 전달되지 않고, 선점 뒤에 사라졌다 | 메인 루프에만 전달, `PostToolBatch`, 트랜스크립트에서 본 뒤에만 전달됨, 재시도 |
| 게이트 우회 표기(`rm -r -f`, `git push origin +main`, `-uf`)와 오탐(`rm -rf node_modules`, `grep "DROP TABLE"`) | 정규식 대신 단순 명령의 argv를 읽는다(D15). 73e31bc에서 앞의 셋은 묻고 뒤의 둘은 지나간다 |
| API 오류로 끝난 턴과 백그라운드 작업이 남은 턴을 평범한 완료로 보고, 실패가 보고 아래로 밀렸다 | 오류로 끝남, 백그라운드 작업 중, 실패가 보고보다 위 |
| 리듀서의 잘못된 귀속: 인라인 사이드체인, 로컬 슬래시 명령, 줄어든 파일의 재적재, 병렬 호출의 순서 | 경우마다 회귀 테스트가 있다 |
| 수집이 명령 수의 제곱으로 느려지고, 명령 본문이 통째로 메모리에 남았다 | id 맵, 세션 모델은 명령 본문을 잘라 둔다([ARCHITECTURE의 세션 모델](ARCHITECTURE.md#세션-모델)), 식은 세션은 stat 한 번 |
| 쿠키가 같은 호스트의 다른 포트로 나가고, 상태 파일을 누구나 읽을 수 있었다 | 헤더 토큰, 소유자만 읽고 쓰는 상태 디렉터리와 파일([ARCHITECTURE의 보안 절](ARCHITECTURE.md#보안)) |
| 승인 카드가 명령 뒷부분을 가렸다 | 카드는 명령 전체를 보인다. 관제탑이 통째로 받아 보여 줄 수 없는 길이의 명령은 터미널에 묻는다(길이 상한은 [ARCHITECTURE의 보안 절](ARCHITECTURE.md#보안)) |

### 도그푸딩

2026-11-30에 이 프로젝트를 만든 세션을 관제탑으로 열었다(커밋 87848af에 기록. 도구 호출 170여 회, 서브에이전트 3개, 한 턴에 국면 27개). 상태는 레지스트리로 작업 중 · 관측, 서브에이전트는 완료 2와 실행 중 1로 잡혔다. 증거 상태는 결과 가려짐이었다. 그 세션의 검사 35회가 모두 `… | grep`으로 돌아 종료 코드가 가려져 있었다. 세션은 출력의 실패 수를 읽어 판정했지만 이 도구의 기준으로는 증거가 아니다(D9).

정제된 터미널도 이 저장소를 만든 세션들의 트랜스크립트에 돌렸다. 1차에는 두 가지가 드러나 고쳤다: 결과가 가려진 검사가 너무 많이 찍혀 흐린 한 줄로 줄였고(2b5c836), 검사가 히어독이나 `cd app && …`처럼 친 줄의 첫 줄로 불려서 검사 자신의 명령으로 부르게 했다(4d750eb). 독립 검증 뒤에는 통과한 검사만 자기 명령으로 부르고, 실패했거나 가려진 검사는 그것이 든 줄로 부른다(d8c4eb5). W1을 합친 뒤(2026-12-03)에 `watch --once`로 다시 돌려 두 가지를 고쳤다: 슬래시 명령이 세션의 이름표가 되던 것(bcc284d), 이어 띄운 워크플로 실행의 옛 끝을 다시 말하던 것(fa49bf5). W2 뒤에는 도그푸딩을 하지 않았다.
