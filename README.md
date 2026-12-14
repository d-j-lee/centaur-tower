# Centaur Tower

Claude Code 세션 여러 개를, 또는 서브에이전트와 워크플로와 백그라운드 작업으로 퍼지는 몇 시간짜리 세션 하나를 사람 한 명이 놓치지 않고 이끌게 하는 로컬 관제탑과 플러그인.

[![CI](https://github.com/d-j-lee/centaur-tower/actions/workflows/ci.yml/badge.svg)](https://github.com/d-j-lee/centaur-tower/actions/workflows/ci.yml)
![Node 22 이상](https://img.shields.io/badge/node-%E2%89%A5%2022-3c873a)
![런타임 의존성 0](https://img.shields.io/badge/runtime%20deps-0-555)
![MIT](https://img.shields.io/badge/license-MIT-555)

[이런 때 쓴다](#이런-때-쓴다) · [시작하기](#시작하기) · [팀에 퍼뜨리기](#팀에-퍼뜨리기) · [막히면](#막히면) · [실제 화면](#실제-화면으로-보는-하루) · [사용 설명서](docs/GUIDE.md) · [이 판을 믿어도 되나](docs/VERIFICATION.md#이-판을-믿어도-되나) · [In English](#in-english)

![관제탑의 브리핑 화면. 1 맨 위에 승인을 기다리는 명령, 2 왼쪽에 네 구역으로 쌓인 세션, 3 마지막으로 본 뒤 바뀐 것, 4 급한 순서로 늘어놓은 처리 목록](docs/img/tour-briefing.png)

| | 그림에서 | 사람이 읽는 것 |
|---|---|---|
| **1** | 승인 띠 | 되돌리기 어려운 명령이 실행 전에 멈춰 사람을 기다린다. 명령 전체, 걸린 규칙, 그 세션의 북극성(무엇을 위해 있는지), 같은 무게의 허용과 거부 |
| **2** | 랙 | 세션 하나가 스트립 한 장이다. ⚑ 나를 기다림 · ● 작업 중 · ◆ 내 차례 · ○ 쉬는 중의 네 구역에 쌓이고, 저마다 가장 급한 신호 하나만 앞에 둔다 |
| **3** | 마지막으로 본 뒤 | 자리를 비운 사이 함대에 일어난 일(바뀐 파일, 자동 턴, 압축, 푸시와 PR)을 센다 |
| **4** | 처리 목록 | 처리할 일을 급한 순서로 늘어놓는다. 위에서부터 처리하면 된다 |

가짜 함대로 띄운 데모 화면이다(`centaur demo`). 승인 카드에 하루 가까이 남은 것은 데모가 그렇게 넣기 때문이고, 실제 게이트의 기다림은 [정책](docs/GUIDE.md#정책)의 `gate.timeoutSec`(기본 2분, 길어도 9분)이다.

## 이런 때 쓴다

Claude Code로 일하는 사람이면 직군과 상관없이 쓴다. Claude Code에서 대화 하나와 그 작업을 **세션**이라 부른다.

- 세션을 여러 개 띄워 두고, 어느 것이 나를 기다리는지 놓친다.
- 한 세션이 **서브에이전트**(세션이 일을 나눠 맡기는 하위 에이전트)와 워크플로와 백그라운드 작업으로 몇 시간씩 퍼져, 지금 어디까지 왔는지 따라가기 어렵다.
- 강제 푸시, 재귀 삭제, PR 병합, 패키지 공개 같은 명령은 실행 전에 사람이 보고 싶다.
- 길을 잘못 든 턴을, 그 세션의 터미널을 찾아가지 않고 멈추고 싶다.
- 자리를 비웠다 돌아와, 그사이 무엇이 바뀌었고 무엇부터 볼지 알고 싶다.

하지 않는 것도 있다. 관제탑은 세션이 도는 그 PC에서 그 PC의 기록을 읽는다. 다른 사람의 PC나 claude.ai의 클라우드 세션을 원격으로 보지 않고, Claude Code를 감싸거나 고치지 않는다(관제탑이 `claude`를 직접 띄우는 것은 사람이 켜고 부른 [보좌 세션](#처음부터-켜져-있는-것과-꺼져-있는-것)의 `claude -p` 한 번뿐이다. 켜 둔 터미널 열기 링크는 사람이 고르면 Claude Code의 딥 링크 처리기가 새 터미널에 `claude`를 연다). Claude Code가 없어도 [데모](#설치와-첫-실행)로 먼저 볼 수 있다.

## 시작하기

데모까지는 Node.js만 있으면 된다. 내 세션을 보려면 이 PC에서 Claude Code를 쓰고 있어야 하고, 세션에 개입하려면(북극성, 지시, 승인, 멈춤) 플러그인을 넣는다. **플러그인**은 Claude Code에 설치하는 꾸러미이고, 그 안의 **훅**(Claude Code가 정해진 때마다 부르는 명령)이 세션과 관제탑을 잇는다. 명령은 Windows의 PowerShell에서도 macOS · Linux의 셸에서도 같은 글자로 친다.

### 설치와 첫 실행

| 단계 | 명령 | 확인 |
|---|---|---|
| 0. Node.js | `node --version` | `v22` 이상. 없거나 낮으면 Windows는 `winget install OpenJS.NodeJS.LTS`, 아니면 [nodejs.org](https://nodejs.org)의 LTS 설치 파일. 설치한 뒤 터미널을 새로 연다 |
| 1. 받기 | 둘 중 하나. **ZIP**: 이 저장소 페이지의 Code → Download ZIP, 또는 Releases의 v0.5.0에 붙은 Source code (zip)을 받아 푼다. 터미널은 `bin`, `docs`, `README.md`가 바로 보이는 폴더에서 연다(Windows 탐색기에서는 그 폴더의 주소 표시줄에 `powershell`). 압축 풀기가 같은 이름의 폴더를 한 겹 더 만들었으면 그 안이다. **git**: `git clone https://github.com/d-j-lee/centaur-tower.git` 뒤 `cd centaur-tower` | `node bin/centaur.js --help`가 명령 목록을 찍는다 |
| 2. 데모 | `node bin/centaur.js demo --open` | 브라우저에 이 README 맨 위와 같은 화면이 뜬다. 터미널에서 Ctrl-C로 끈다 |
| 3. 내 세션 | `node bin/centaur.js tower --open` | 이 PC의 Claude Code 세션들이 랙에 선다. 개입하는 동안 이 창은 켜 둔다 |
| 4. 플러그인 | 다른 터미널에서 아래 두 줄 | 새로 연 Claude Code 세션에 프롬프트를 하나 보내면, 페이지에서 그 세션의 덱(세션 하나를 펼친 화면) 머리 줄에 "훅 연결됨"이 붙고 5단계의 Hooks 줄이 ok가 된다 |
| 5. 점검 | `node bin/centaur.js doctor --integrations` | 줄마다 ok · warn · FAIL · info와 채우는 법. FAIL이 하나라도 있으면 1로 끝난다 |

```
claude plugin marketplace add d-j-lee/centaur-tower
claude plugin install centaur@centaur-tower
```

- **ZIP과 git.** 관제탑은 런타임 의존성이 없어 ZIP을 풀기만 하면 돈다. git도 npm 설치도 필요 없다. ZIP으로 받는 길은 Linux에서 `git archive`로 만든 ZIP으로만 돌려 봤고, GitHub에서 받은 ZIP으로는 재지 않았다([마지막 결과](docs/VERIFICATION.md#마지막-결과)). 받은 폴더의 관제탑과 Claude Code가 받아 둔 플러그인은 같은 판이어야 한다. 다르면 점검의 Hook version 줄이 알린다.
- **데모**는 내 관제탑과 같은 7373 포트를 쓰므로 켜 둔 채로는 3단계가 뜨지 않는다(`--port`로 바꿀 수 있다).
- **링크.** `--open` 없이 띄우면 터미널에 한 번만 쓰이는 링크가 10분짜리로 찍힌다. 브라우저가 열리지 않거나 브라우저가 다른 기계에 있으면(WSL, SSH, 컨테이너) `--open` 없이 띄우고 그 링크를 연다. 새 링크는 관제탑을 띄운 터미널에서 `t`와 Enter, 이어 5초 안에 화면이 말한 페이지 링크의 숫자와 Enter다. 숫자는 그때마다 바뀐다([관제탑을 띄우면](docs/GUIDE.md#관제탑을-띄우면)).

  ```
  t
    confirm type 7 for a page link, or 6 for a terminal ticket, then Enter — within 5 seconds; anything else cancels
  7
    open    http://127.0.0.1:7373/#ticket=…   one use · until 11:21:20
  ```

- **플러그인.** **마켓플레이스**는 Claude Code가 플러그인을 받아 오는 목록이고, 여기서는 이 GitHub 저장소다. 북극성, 지시, 승인 게이트, 멈춤은 훅이 있어야 하고, 훅은 설치한 뒤에 여는 세션에서 돈다(열려 있던 세션에서는 `/reload-plugins`). Download ZIP이나 `git clone`으로 받았으면 위의 두 줄 그대로 치고, Releases의 ZIP으로 받았으면 플러그인도 그 판(`v0.5.0`)에 고정해 넣는다. 고정하는 줄은 GUIDE의 [플러그인](docs/GUIDE.md#플러그인-세션에-개입하려면) 표에 있다. 이 마켓플레이스 설치 길은 우리가 돌려 보지 않았다([이 판을 믿어도 되나](docs/VERIFICATION.md#이-판을-믿어도-되나)). 설치가 안 되면 [막히면](#막히면)의 표를 본다.
- **점검.** 플러그인을 넣기 전에는 Hooks 줄이 warn이다. Claude Code 줄은 세션이 남긴 판을 읽어 이 플러그인이 기대하는 판(2.1.335 이상, 깨우기는 2.1.345 이상)과 견준다. `claude`를 띄우지는 않는다.
- **말.** 명령줄의 안내(`--help`, 관제탑을 띄울 때의 글, `doctor`의 줄)는 영어로 나온다. 페이지와 `watch` · `cockpit` · 상태 줄은 한국어가 기본이다.
- **어느 폴더에서나.** 받은 폴더에서 `npm i -g .`를 치면(npm은 Node.js와 함께 온다) `node bin/centaur.js` 대신 어느 폴더에서나 `centaur`로 친다. 그 설치는 받은 폴더를 가리키는 링크다.

### 이 PC에 남는 것

| 띄우거나 넣은 것 | 남기는 것 | 끄거나 지우기 |
|---|---|---|
| 데모 | 임시 디렉터리 하나. 끝날 때 지운다. `~/.claude`와 `~/.centaur`는 건드리지 않는다 | Ctrl-C |
| 관제탑 | `~/.claude`는 읽기만 한다. 상태 디렉터리(`~/.centaur`)에 관제탑의 주소, 한눈 파일, 데스크의 저널을 쓴다. 저널에는 사람이 쓴 지시 · 북극성 · 메모와 승인 요청의 명령이 글 그대로 남는다. 기본으로 `127.0.0.1:7373`에서만 듣는다 | Ctrl-C. 상태 디렉터리는 손으로 지운다 |
| 플러그인 | 설치한 뒤 여는 모든 세션에서 훅이 돈다. 관제탑이 꺼져 있어도 북극성(세션의 첫 요청)을 다시 넣고, Windows Terminal에서는 탭에 진행 표시를 낸다. 관제탑이 떠 있으면 내장 규칙 열 가지에 걸린 명령이 실행 전에 멈춘다. 보는 사람이 없으면 터미널이 묻고, 헤드리스 세션(`claude -p`)이면 거부가 된다([승인 게이트](docs/GUIDE.md#승인-게이트)). 훅의 기록은 상태 디렉터리에 쓰고, 프롬프트와 명령은 길이와 해시만 남긴다 | GUIDE의 [플러그인](docs/GUIDE.md#플러그인-세션에-개입하려면) 표 |
| 상태 줄 | `--setup`은 설정 파일을 고치지 않는다. `statusline`은 돌 때마다(`--setup` 포함) 상태 디렉터리가 있으면 거기에 Node의 컴파일 캐시(`compile-cache`)를 둔다. 넣은 뒤에는 Claude Code가 상태 줄에 준 값(컨텍스트, 비용 같은 것)도 상태 디렉터리에 둔다 | 넣은 `statusLine` 항목을 뺀다 |
| `npm i -g .` | 받은 폴더를 가리키는 링크 | [지우기](docs/GUIDE.md#지우기) |

하나하나 지우는 법은 GUIDE의 [지우기](docs/GUIDE.md#지우기)에 모여 있다.

### 갱신

- **관제탑.** ZIP이면 관제탑을 끄고 옛 폴더를 지운 뒤 같은 자리에 새로 푼다. Releases의 ZIP은 폴더 이름에 판이 붙어 있으니, 같은 자리로 하려면 새 폴더를 옛 폴더의 이름으로 바꾼다. 다른 자리에 풀었으면 그 폴더에서 `npm i -g .`를 다시 치고, `statusline --setup`이 찍는 조각을 다시 넣는다. 둘 다 받은 폴더의 경로를 쥐고 있다. 체크아웃이면 `git pull`이다.
- **플러그인.** 갱신하는 두 줄은 GUIDE의 [플러그인](docs/GUIDE.md#플러그인-세션에-개입하려면) 표에 있다. Releases의 판에 고정해 넣었으면 그 두 줄로는 고정한 판에 머문다. 마켓플레이스 등록을 지우고 새 태그로 다시 더한 뒤 다시 설치한다(같은 곳). 열려 있는 세션은 갱신 전의 훅으로 돌므로 그 세션에서 `/reload-plugins`를 치거나 새 세션을 연다.
- 관제탑과 플러그인의 판이 어긋나면 `doctor`의 Hook version 줄이 알린다.

### 다음에 해 볼 것

| 해 볼 것 | 명령 | 무엇이 되나 |
|---|---|---|
| 곁의 터미널 | Claude Code 터미널 옆 창에서 그 프로젝트 폴더로 가서 `node <받은 폴더>/bin/centaur.js watch`. 지시와 결정까지는 `watch` 대신 `cockpit --here` | 그 폴더의 세션을 따라간다. `watch`는 읽기만 한다([정제된 터미널](docs/GUIDE.md#정제된-터미널-centaur-watch), [관제 터미널](docs/GUIDE.md#관제-터미널-centaur-cockpit)) |
| 상태 줄 | `node bin/centaur.js statusline --setup` | Claude Code의 상태 줄에 넣을 설정 조각과 넣을 파일을 찍는다. 설정 파일은 고치지 않는다. 조각에는 받은 폴더의 경로가 들어가므로 폴더를 옮기면 다시 찍는다([상태 줄](docs/GUIDE.md#상태-줄)) |
| 꺼진 기능 | 정책 파일에 한 줄, 또는 페이지 머리글의 "보기" | 관제탑에서 답하기, 쉬는 세션 깨우기, 터미널 열기 링크([처음부터 켜져 있는 것과 꺼져 있는 것](#처음부터-켜져-있는-것과-꺼져-있는-것)) |

`cockpit`은 떠 있는 관제탑이 없으면 스스로 띄우고, 있으면 붙을 티켓을 묻는다. 티켓은 관제탑 터미널의 `t`나 페이지 머리글의 연결 창에서 만든다.

### 어디서 띄우나

관제탑은 세션의 기록(`~/.claude`)이 있는 곳에서, 훅이 찾아오는 상태 디렉터리(`~/.centaur`)와 같은 곳에서 띄운다.

| 세션이 도는 곳 | 관제탑을 띄울 곳 | 보는 법 |
|---|---|---|
| 이 PC의 터미널 (Windows, macOS, Linux) | 같은 PC | 브라우저, 그리고 Claude Code 곁의 터미널 창 |
| WSL 안 | WSL 안. 그 `~/.claude`를 읽어야 한다 | WSL의 터미널과 브라우저. WSL에서는 아무것도 돌려 보지 않았다 |
| 다른 기계나 컨테이너 (SSH, Docker) | 세션이 도는 그 기계 안 | 포트를 전달해 내 브라우저로, 또는 그 기계의 터미널에서 `watch` · `cockpit` ([아래](#환경마다-다른-것)) |
| claude.ai의 클라우드 세션 | 띄울 수 없다 | 플러그인을 claude.ai 계정에 더한 뒤(클라우드 세션은 저장소 설정의 마켓플레이스를 더하지 않는다) 새 세션에서 `glance` · `snapshot` 스킬. 이 길은 돌려 보지 않았다([어디에 보이나](docs/GUIDE.md#어디에-보이나)) |

### 환경마다 다른 것

<details>
<summary><b>Windows</b>: PowerShell, Windows Terminal</summary>

- 설정 디렉터리는 `%USERPROFILE%\.claude`, 상태 디렉터리는 `%USERPROFILE%\.centaur`다.
- 관제탑을 `--home`으로 다른 상태 디렉터리에 띄우면, Claude Code를 띄우는 셸에도 같은 경로를 준다: `$env:CENTAUR_HOME = 'D:\centaur-state'`. 이 줄은 그 PowerShell 창에서만 간다. 늘 쓰려면 사용자 환경 변수로 둔다: `setx CENTAUR_HOME D:\centaur-state`(그 뒤에 새로 연 터미널부터), 또는 Windows 설정의 환경 변수 창.
- 플러그인의 훅은 `node`와 스크립트 경로로 부른다. Claude Code의 문서는 이 모양이 Windows에서도 된다고 한다(`node.exe`가 실제 실행 파일이라서).
- 플러그인을 설치하면 Windows Terminal의 탭이 작업 중에 돌고, 나를 부르면 노란 표시가 된다. VS Code의 터미널에서는 내지 않는다([탭 진행 표시](docs/GUIDE.md#탭-진행-표시)).
- Windows에서 돌려 본 것은 CI 러너의 검사, 터미널 그림, E2E뿐이다. 실제 Windows 데스크톱의 Claude Code, PowerShell 사용자 셸, Windows Terminal, `winget` 설치, 터미널 열기 링크는 돌리지 않았다([플랫폼](docs/VERIFICATION.md#플랫폼)).

</details>

<details>
<summary><b>macOS · Linux · WSL</b></summary>

- 설정 디렉터리는 `~/.claude`, 상태 디렉터리는 `~/.centaur`다. 다른 상태 디렉터리를 쓰면 `export CENTAUR_HOME=/path/to/state`를 Claude Code를 띄우는 셸에도 준다.
- WSL 안에서 Claude Code를 돌리면 관제탑도 WSL 안에서 띄운다. 훅이 WSL의 상태 디렉터리로 관제탑을 찾기 때문이다.
- macOS와 WSL에서는 아무것도 돌려 보지 않았다. CI는 Ubuntu와 Windows 러너뿐이다.

</details>

<details>
<summary><b>다른 기계 · 컨테이너</b>: SSH, Docker, 원격 개발</summary>

- 관제탑은 세션이 도는 그 기계에서 `--open` 없이 띄운다. 브라우저가 있는 기계에서 `ssh -L 7373:127.0.0.1:7373 <그 기계>`로 포트를 전달하고, 찍힌 링크를 그대로 연다. 관제탑은 루프백에만 열린 채로 개입까지 된다. 이렇게 볼 때는 보기의 "같은 컴퓨터" 스위치를 켜지 않는다(터미널 열기 링크는 누른 컴퓨터에서 열린다).
- Docker의 `-p`처럼 네트워크 주소로 들어오는 전달, 프록시가 붙인 이름, 브라우저가 닿지 않을 때의 스냅샷은 아래 GUIDE의 절이 다룬다. 루프백 밖에서 들으면 그 포트에 닿고 링크를 가진 누구나 세션을 조종할 수 있다.
- 실제 원격 브라우저와 터널로는 돌려 보지 않았다. 같은 기계에서 그 요청을 흉내 내 봤을 뿐이다([규모와 기록](docs/VERIFICATION.md#규모와-기록)).
- 자세한 것은 [브라우저가 다른 기계에 있을 때](docs/GUIDE.md#브라우저가-다른-기계에-있을-때-클라우드-컨테이너)에 있다.

</details>

### Claude Code에게 맡기려면

Claude Code 세션에 이 글을 붙이면 같은 길을 대신 밟는다. 되돌리기 어려운 곳은 사람에게 묻고, 눈으로 보는 확인은 사람에게 남기게 했다.

```
d-j-lee/centaur-tower 저장소의 README "시작하기"를 따라 이 PC에 Centaur Tower를 설치해 줘.
- 어디에 받을지, ZIP으로 받을지 git으로 받을지 먼저 나에게 물어.
  Releases의 ZIP으로 받으면 4단계의 플러그인도 그 판에 고정해(고정하는 줄은 docs/GUIDE.md의 플러그인 표).
- 0단계에서 Node.js가 없거나 22보다 낮으면 설치하기 전에 나에게 물어.
- 단계마다 "확인" 칸의 결과가 나왔는지 보고, 아니면 "막히면" 표대로 고쳐.
- 데모와 관제탑처럼 끝나지 않는 명령은 백그라운드로 띄워 확인한 뒤 꺼.
- 브라우저와 새 세션에서 보는 확인(2·3·4단계)은 나에게 맡겨.
  너는 `node bin/centaur.js watch --demo --once`와 `node bin/centaur.js cockpit --demo --frame`이 화면을 찍는지로 대신 확인해.
- 플러그인 설치(4단계)와 Claude Code 설정 파일(settings.json) 수정은 하기 전에 나에게 물어.
- `node bin/centaur.js doctor --integrations`가 FAIL 없이 끝나면 그 출력을 보여 주고 멈춰.
```

## 팀에 퍼뜨리기

동료들이 같은 저장소에서 받아 쓰게 하는 길이다. 관제탑은 각자 자기 PC에서 [시작하기](#시작하기)의 1–3단계로 받아 띄우고, 플러그인은 아래 방법으로 나눈다. 팀이 함께 쓰는 저장소가 없으면 각자 4단계로 넣는다. 이 절의 명령과 설정은 문서에 적힌 대로이고, 우리가 돌려 본 것은 아니다. 마켓플레이스 원천, 갱신, 관리 설정의 Claude Code 쪽 사실과 그 근거는 [GROUND-TRUTH §3](docs/GROUND-TRUTH.md#3-훅)에 있고, 저장소 설정의 동작은 Claude Code 문서(plugins/org, plugins/install)를 따랐다. 돌려 본 범위는 [이 판을 믿어도 되나](docs/VERIFICATION.md#이-판을-믿어도-되나)에 있다.

### 사내 GitHub로 옮길 때

공개 GitHub에 닿지 않거나 사내에서 고친 판을 쓰려면 저장소를 사내 GitHub(Enterprise 포함)로 포크하거나 미러한다. 관제탑은 거기서 ZIP이나 `git clone`으로 받고, 플러그인은 그 저장소를 마켓플레이스로 더한다.

```
claude plugin marketplace add <org>/centaur-tower
claude plugin marketplace add https://<사내 호스트>/<org>/centaur-tower.git
```

- 첫 줄은 github.com의 포크다. GitHub Enterprise Server면 둘째 줄처럼 git 주소 전체를 쓴다.
- github.com의 저장소는 GitHub Enterprise Server로 포크할 수 없다. 거기에 빈 저장소를 만든 뒤 이 저장소를 통째로 올린다. GitHub 문서의 저장소 복제 방법이고, 우리가 돌려 보지는 않았다.

  ```
  git clone --bare https://github.com/d-j-lee/centaur-tower.git
  cd centaur-tower.git
  git push --mirror https://<사내 호스트>/<org>/centaur-tower.git
  ```

- 비공개 저장소는 각자의 PC에 이미 있는 git 자격으로 받는다. HTTPS면 자격 도우미(`gh auth login`, `gh auth setup-git`), SSH면 암호 없는 키와 `known_hosts`를 먼저 갖춘다.
- 고친 판을 내보내기 전에는 `claude plugin validate <폴더>`가 매니페스트와 스킬 · 에이전트 파일의 앞머리를 검사한다. 내보낼 때는 `package.json`과 `.claude-plugin/plugin.json`의 `version`을 함께 올린다. 그래야 동료의 갱신이 새 사본을 받는다([플러그인 갱신](docs/GROUND-TRUTH.md#플러그인-갱신)).

### 팀 저장소에서 권하기

팀이 함께 쓰는 저장소의 `.claude/settings.json`에 이것을 넣는다. github.com이 아니면 `source`를 `{ "source": "git", "url": "https://<사내 호스트>/<org>/centaur-tower.git" }`로 쓴다. 모양은 문서의 예에서 가져왔다.

```json
{
  "extraKnownMarketplaces": {
    "centaur-tower": { "source": { "source": "github", "repo": "<org>/centaur-tower" } }
  },
  "enabledPlugins": { "centaur@centaur-tower": true }
}
```

- 그 폴더를 믿는다고 한 사람에게 마켓플레이스가 등록된다. 믿지 않은 폴더에서는 말없이 무시된다.
- `enabledPlugins`는 이 저장소에서 플러그인을 켜 두기만 하고 받아 오지는 않는다. 각자 그 저장소의 클론마다 `claude plugin install centaur@centaur-tower --scope project`를 한 번 친다.
- 이 설치도 같은 항목을 그 저장소의 `.claude/settings.json`에 적는다. 문서는 그 파일을 커밋하는 파일로 적는다. 위처럼 이미 커밋해 두었으면 같은 항목이고, 파일이 실제로 다시 쓰이는지는 돌려 보지 않았다.
- 동료의 사본이 저절로 갱신되게 하려면 마켓플레이스 항목에 `"autoUpdate": true`를 더한다(`"centaur-tower": { "source": { … }, "autoUpdate": true }`, [플러그인 갱신](docs/GROUND-TRUTH.md#플러그인-갱신)). 손으로 갱신하는 줄은 GUIDE의 [플러그인](docs/GUIDE.md#플러그인-세션에-개입하려면) 표에 있다.

### 관리 설정

회사 전체에서 마켓플레이스를 허용하거나 막는 일(`strictKnownMarketplaces`, `blockedMarketplaces`)은 IT 담당자가 관리 설정으로 한다([GROUND-TRUTH §3](docs/GROUND-TRUTH.md#3-훅)). 플러그인을 켜 두게 하는 일(`enabledPlugins`)을 비롯한 그 밖의 키는 [Claude Code 문서](https://code.claude.com/docs)의 조직용 플러그인 절에 있다.

## 처음부터 켜져 있는 것과 꺼져 있는 것

넓게 닿는 기능은 꺼진 채로 온다. 꺼 둔 까닭은 아래 표의 끝 칸에 있다.

이 판(0.5.0)의 훅은 실제 Claude Code에서 돌려 보지 않았다. 켜져 있는 멈춤도 꺼져 있는 답하기 · 깨우기, 그리고 터미널 열기 링크와 함께 실제 Claude Code에서 한 번도 돌지 않았다. 켜져 있는 북극성 · 지시 · 승인 게이트도 이 판의 훅으로는 재지 않았고, 마지막 실측은 0.3.0 전의 코드로 지시와 게이트를 본 것이다([이 판을 믿어도 되나](docs/VERIFICATION.md#이-판을-믿어도-되나)).

켜고 끄는 것은 상태 디렉터리의 정책 파일 `config.json`(Windows `%USERPROFILE%\.centaur\config.json`, 그 밖 `~/.centaur/config.json`)이다. 처음에는 없으니 만들고, 바꿀 키만 적는다. Windows PowerShell에서 `notepad $env:USERPROFILE\.centaur\config.json`을 치면 메모장이 새 파일을 만들지 묻는다(폴더는 관제탑을 한 번 띄운 뒤에 생긴다). 표의 `answer.questions`는 파일에서 `answer` 안의 `questions`다(아래 예). 훅이 다음에 돌 때부터 따른다. 키마다의 뜻과 범위는 GUIDE의 [정책](docs/GUIDE.md#정책)에 있다.

| 기능 | 처음 | 키 | 무엇이 되나 | 꺼 둔 까닭 |
|---|---|---|---|---|
| 보기 | 켜짐 | — | 구역과 신호, 흐름, 검증, 마지막으로 본 뒤. 플러그인 없이 된다 | — |
| 북극성 일깨움 | 켜짐 | `northStar.*` | 5번째 프롬프트마다, 압축과 재개 뒤에 세션의 목표를 다시 넣는다. 관제탑이 꺼져 있으면 첫 요청으로 한다 | — |
| 지시 전달 | 켜짐 | `directives.*` | 남긴 지시를 다음 훅 지점에 넣는다. 턴 끝 지시는 사람의 프롬프트 한 번 뒤 하나까지 이어 간다 | — |
| 승인 게이트 | 켜짐 | `gate.*` | 되돌리기 어려운 명령(내장 규칙 열 가지)이 실행 전에 멈춘다. 허용은 브레이크만 풀고 권한을 주지 않는다(`gate.approveGrants: false`). 아무도 관제탑을 보고 있지 않으면 터미널에서 묻는다(`gate.whenUnwatched: "ask"`) | — |
| 멈춤 | 켜짐 | — | 덱의 "■ 이 턴 멈추기"(키 `X`, 관제 터미널에서도 `X`)가 다음 훅 지점에서 턴을 끝낸다([멈추기](docs/GUIDE.md#멈추기)) | — |
| 세션 얼굴 | 켜짐 | 머리글의 "보기" | 세션마다 그 일의 갈래 얼굴. 끈 것은 그 브라우저에만 남는다 | — |
| 관제탑에서 답하기 | 꺼짐 | `answer.questions`, `answer.plans`, `answer.permissions` | 켠 종류만 관제탑의 띠에 와서 거기서 답한다: 질문(`AskUserQuestion`), 계획 승인(`ExitPlanMode`), Claude Code 자신의 권한 확인(그 호출 한 번만). 보는 사람이 없거나 2분(`answer.timeoutSec`) 안에 답이 없으면 터미널이 묻는다. MCP 도구의 권한 확인과 대부분의 지우기 명령은 Claude Code가 사람에게 남기는 확인일 수 있어 관제탑에 올리지 않고 터미널에서만 묻는다. 지우기는 지우기만 든 줄이 작업 폴더 안의 상대 경로를 지울 때만 관제탑에 온다([관제탑에서 답하기](docs/GUIDE.md#관제탑에서-답하기)) | 관제탑의 답이 세션에 그대로 쓰이고, 가짜 관제탑의 답도 그렇다([보안](#보안)). 실제 Claude Code에서 재지 않았다 |
| 쉬는 세션 깨우기 | 꺼짐 | `wake.enabled` | 턴을 끝내고 쉬는 세션에 지시 칸의 "깨워서 보내기"로 지시를 바로 전한다. Claude Code 2.1.345 이상, 턴이 끝난 뒤 60분(`wake.windowMinutes`), 한 번에 8세션(`wake.maxSessions`)까지. 그동안 쉬는 세션마다 node 프로세스 하나가 관제탑을 기다린다([쉬는 세션 깨우기](docs/GUIDE.md#쉬는-세션-깨우기)) | 실제 Claude Code에서 재지 않았다. 가짜 관제탑도 쉬는 세션에 턴을 열 수 있다 |
| 터미널 열기 링크 | 꺼짐 | 머리글 "보기"의 "이 브라우저는 관제탑과 같은 컴퓨터에 있음" (`terminal.launch`는 `"auto"`) | 닫힌 세션 곁에 "터미널에서 다시 열기", 풀의 초안 곁에 "새 터미널에서 시작"이 선다. Claude Code의 딥 링크가 새 터미널을 열고 글을 채우며, Enter는 사람이 누른다. 스위치는 브라우저마다 따로다. `terminal.launch: "off"`면 어디에도 서지 않는다([터미널 열기](docs/GUIDE.md#터미널-열기)) | 링크는 누른 컴퓨터에서 열리는데, 그곳이 관제탑의 컴퓨터인지는 보는 사람만 안다 |
| 보좌 세션 | 꺼짐 | `assist.enabled` | 사람이 부를 때 가린 요약을 도구 없는 `claude -p`에 한 번 보내 의견을 받는다. 한 번에 0.5달러까지다(`assist.maxUsdPerRun`, [보좌 세션](docs/GUIDE.md#보좌-세션)) | 돈이 들고, 가린 요약이 이 PC를 떠나 Claude Code가 쓰는 계정과 API로 간다 |
| 가려진 탭도 보는 사람 | 꺼짐 | `gate.waitForNotified` | 알림을 켠 가려진 관제탑 탭이 있으면 승인 요청과 켠 답 요청이 터미널로 가지 않고 관제탑에서 기다린다 | 사람이 실제로 없으면 걸린 세션이 기다림(기본 2분)만큼 멈췄다가 터미널로 간다 |
| 루프백 밖에서 | 꺼짐 | `workspace.remote`, `assist.remote` | 관제탑이 루프백 밖에서 들을 때도 세션이 쓴 파일을 보여 주고 보좌 세션을 부른다 | 그 포트에 닿고 링크를 가진 다른 기계에 세션이 쓴 파일과 돈이 드는 실행이 열린다 |

예를 들어 질문에 관제탑에서 답하고 쉬는 세션을 깨우려면 정책 파일이 이렇다.

```json
{ "answer": { "questions": true }, "wake": { "enabled": true } }
```

틀린 값은 기본값이나 가장 가까운 쓸 수 있는 값으로 읽고, 모르는 키는 아무도 읽지 않는다. 둘 다 `doctor`와 관제탑이 알린다. 답하기와 깨우기가 넓히는 것은 [보안](#보안)에 있다.

## 막히면

| 증상 | 까닭 | 할 일 |
|---|---|---|
| `node`가 없다고 하거나 `doctor`의 Node.js 줄이 FAIL이다 | Node.js가 없거나 22보다 낮다 | 0단계대로 설치하고 터미널을 새로 연다 |
| `node bin/centaur.js`가 `Error: Cannot find module`과 그 경로를 찍고 끝난다 | 터미널이 받은 폴더가 아닌 곳에 있다. 압축 풀기가 같은 이름의 폴더를 한 겹 더 만들었을 수 있다 | `bin`, `docs`, `README.md`가 바로 보이는 폴더로 `cd`한 뒤 다시 친다 |
| PowerShell에서 `npm`을 치면 `npm.ps1` 파일을 로드할 수 없다고 한다 | PowerShell의 실행 정책이 스크립트를 막는다 | `npm` 대신 `npm.cmd`로 친다(`npm.cmd i -g .`). Windows 데스크톱에서 돌려 보지는 않았다 |
| `claude` 명령이 없다 | Claude Code가 이 PC에 없거나 `PATH`에 없다 | Claude Code를 먼저 설치한다. 관제탑과 데모는 `claude` 없이도 뜨지만 내 세션과 플러그인에는 필요하다. `doctor --integrations`의 claude command 줄이 찾은 곳을 말한다 |
| 회사 네트워크에서 `git clone`이나 마켓플레이스 등록이 막힌다 | 프록시나 방화벽이 GitHub의 git 접속을 막는다 | 관제탑은 브라우저로 ZIP을 받는다. 플러그인은 아래 줄, 또는 [사내 GitHub로 옮길 때](#사내-github로-옮길-때) |
| 플러그인 설치가 안 된다 | 마켓플레이스에 닿지 않거나 설치가 실패했다 | `claude --plugin-dir <받은 폴더>`로 시험한다(경로에 빈칸이 있으면 따옴표로 감싼다). 이 깃발은 그것으로 띄운 세션에만 들므로 띄울 때마다 준다. 받은 폴더를 마켓플레이스로 더할 수도 있다: `claude plugin marketplace add <받은 폴더>` 다음 `claude plugin install centaur@centaur-tower`(문서, 돌려 보지 않았다). [플러그인](docs/GUIDE.md#플러그인-세션에-개입하려면) |
| 랙이 비어 있다 | 관제탑이 다른 설정 디렉터리를 읽는다, 또는 이 PC에서 Claude Code를 아직 쓰지 않았다 | `doctor`가 읽는 디렉터리를 말한다. `--root`나 `CLAUDE_CONFIG_DIR`로 맞춘다 |
| 관제탑이 뜨지 않는다 | 데모나 다른 관제탑이 포트나 상태 디렉터리를 쓰고 있다 | 그것을 Ctrl-C로 끄거나 `--port`로 바꾼다. 한 상태 디렉터리에는 관제탑이 하나만 뜬다 |
| 페이지가 잠겼다, 링크가 열리지 않는다 | 링크는 한 번만 열린다(찍힌 링크는 10분, `--open`이 넘긴 것은 30초까지). 관제탑을 다시 띄우면 토큰도 바뀐다 | 관제탑 터미널에서 `t`와 Enter, 이어 5초 안에 화면이 말한 페이지 링크의 숫자와 Enter([예](#설치와-첫-실행)) |
| 덱이 "Centaur 훅 신호가 아직 관측되지 않았습니다"라고 한다 | 그 세션에 훅이 없다(설치 전에 연 세션), 또는 훅이 다른 상태 디렉터리를 쓴다 | 새 세션을 열거나 `/reload-plugins`, 그리고 `CENTAUR_HOME`을 관제탑과 맞춘다 |
| 지시가 대기 중에서 움직이지 않는다 | 턴을 끝내고 쉬는 세션에는 훅이 돌지 않는다 | 다음 프롬프트와 함께 간다. 덱이 재개 명령을 보여 준다. 깨우기를 켜면 "깨워서 보내기"로 바로 보낸다 |
| 지시 칸이 "깨우기 꺼짐"이나 "깨울 수 없음"이라고 한다 | 깨우기가 꺼져 있다. 켜져 있으면 Claude Code가 2.1.345보다 낮거나 판을 알 수 없거나, 그 쉼에 대기자가 없다(대기자는 턴이 끝날 때 관제탑에 한 번 건다) | 꺼져 있으면 `wake.enabled`를 켠다. "깨울 수 없음"에 마우스를 올리면 까닭이 보인다. 켠 뒤에는 관제탑이 떠 있는 동안 끝난 다음 턴부터 깨울 수 있다. 깨우기를 켜면 `doctor`에 Wake 줄이 생긴다 |
| 터미널 열기 링크가 보이지 않는다 | 보기의 "같은 컴퓨터" 스위치가 꺼져 있다, `terminal.launch`가 `"off"`다, 브라우저가 관제탑과 다른 컴퓨터로 보인다, 또는 세션이 아직 열려 있다 | 스위치를 켠다. 켠 뒤에도 링크 대신 "터미널에서 열 수 없음"이 서면 마우스를 올려 까닭을 본다(처리기가 없으면 대화형 `claude`에서 프롬프트를 한 번 보낸다) |
| 덱이 "멈춤이 세션에 닿지 않습니다"라고 한다 | 그 세션의 훅이 관제탑에 묻지 않고 있다 | 그 세션의 터미널에서 Esc로 멈춘다 |
| 승인 요청이나 켜 둔 질문이 관제탑이 아니라 터미널에서 물었다 | 요청이 올 때 아무도 관제탑을 보고 있지 않았다. 질문과 계획은 관제탑 페이지를 보고 있을 때만 온다 | 설계대로다. 관제탑 탭을 화면에 두거나, 연 지 2분이 지난 `cockpit`이면 키를 한 번 친다 |
| `doctor`의 Hook version 줄이 경고한다 | 세션이 이 관제탑과 다른 판의 훅으로 시작했다 | 판이 낮은 쪽을 올린다([갱신](#갱신)). 그다음 새 세션을 연다 |

## 무엇을 해 주나

| 보기 | 이끌기 | 멈추기 |
|---|---|---|
| 세션마다 네 구역 가운데 하나와 가장 급한 신호 하나. 실제로 돈 검사의 종료 코드로만 "검증됨"을 말하고, 마지막으로 본 뒤 바뀐 것만 센다 | 세션이 무엇을 위해 있는지(북극성)를 정해 둔 프롬프트 수마다, 압축과 재개 뒤에 다시 일깨우고, 사람이 남긴 지시를 다음 훅 지점에 세션으로 넣는다. 켜면 쉬는 세션을 깨워 지시를 바로 전하고, 질문 · 계획 · 권한 확인에 관제탑에서 답한다 | 강제 푸시, 재귀 삭제, PR 병합, 공개 같은 명령을 실행 전에 멈추고 사람의 결정을 기다린다. 허용은 브레이크를 풀 뿐 권한을 주지 않는다. 길을 잘못 든 턴은 사람이 다음 훅 지점에서 멈춘다 |
| 플러그인 없이 된다 | 플러그인이 있어야 한다. 지시 · 깨우기 · 답하기는 관제탑이 떠 있어야 간다 | 플러그인이 있고 관제탑이 떠 있어야 한다 |

Node 22 이상에서 도는 명령줄 도구 하나(`centaur`)이고, 런타임 의존성도 빌드 단계도 없다. 관제탑은 이 기계의 루프백 주소에 페이지를 띄우고, 터미널 화면은 Claude Code 곁의 창에서 돈다. 보기만 하려면 Claude Code에 아무것도 설치하지 않아도 된다.

## 왜

세션을 늘릴수록, 한 세션이 길고 넓게 퍼질수록 병목은 모델이 아니라 사람의 주의가 된다. AI는 지치지 않고 여러 갈래로 일하지만, 그 결과를 받아 내는 것은 한 번에 네 가지 안팎을 붙드는 사람 한 명이다. 관제탑은 그 사이의 번역기다. AI의 처리량을 사람이 읽을 수 있는 크기로 줄이고, 사람의 의도를 AI의 컨텍스트로 되돌려 넣는다.

켄타우로스는 사람과 엔진이 한 팀으로 두는 체스에서, 관제탑과 화면의 말(스트립, 랙, 브리핑)은 항공 관제에서 왔다. 관제사는 비행기를 몰지 않고, 차례를 정하고 위험한 움직임 앞에서 멈춰 세운다. 왜 이런 모양인지는 [헌장](docs/CHARTER.md)에 있다.

## 한 장의 그림

```mermaid
flowchart LR
  subgraph AI["AI의 갈래들"]
    direction TB
    S1["세션 A"]
    S2["세션 B<br/>서브에이전트 · 워크플로"]
  end
  T(["관제탑<br/>읽고 · 줄이고 · 급한 순서로"])
  H["사람<br/>의도 · 결정 · 수용"]
  AI -- "이미 남기는 기록을<br/>읽기만" --> T
  T -- "관측<br/>네 구역 · 신호 하나" --> H
  H -- "개입<br/>북극성 · 지시 · 승인 · 멈춤" --> T
  T -. "훅이 물어<br/>받아 간다" .-> AI
```

- **관측 (AI → 사람).** Claude Code가 이미 디스크에 남기는 파일(트랜스크립트, 실행 중 세션 레지스트리, 작업 목록. [GROUND-TRUTH](docs/GROUND-TRUTH.md) 1절)을 읽기만 한다. Claude Code를 감싸거나 고치지 않는다.
- **개입 (사람 → AI).** 관제탑은 세션에 먼저 말을 걸지 않는다. 세션 안에서 도는 플러그인의 훅이 다음 [훅 지점](#용어)에 관제탑에 물어, 사람이 남긴 북극성과 지시와 멈춤을 받아 간다. 깨우기를 켜면 턴이 끝날 때 훅이 남긴 대기자가 관제탑의 지시를 기다린다. 승인 게이트는 되돌리기 어려운 명령을 실행 전에 멈춰 세울 뿐, 기본으로는 권한을 늘리지 않는다.

## 무엇이 어디서 도나

```mermaid
flowchart LR
  subgraph CC["Claude Code 세션"]
    SS["세션 · 서브에이전트"]
    HK["플러그인의 훅<br/>(설치했을 때)"]
  end
  subgraph DISK["디스크 · 같은 기계"]
    CL[("~/.claude<br/>트랜스크립트 · 레지스트리 · 작업")]
    CH[("~/.centaur<br/>훅의 기록 · 정책 · 저널 · 한눈 파일")]
  end
  subgraph TW["관제탑 · centaur tower"]
    IDX["인덱스<br/>읽고 줄인다"]
    DK["데스크 · 메모리<br/>사람이 남긴 것의 권위"]
    DOOR["문 · HTTP<br/>127.0.0.1:7373"]
  end
  subgraph SEE["사람이 보는 곳"]
    PG["브라우저 페이지"]
    CP["centaur cockpit"]
    WA["centaur watch"]
    SL["상태 줄 · glance"]
  end
  SS -- "기록" --> CL
  HK -- "기록" --> CH
  CL -- "읽기만" --> IDX
  CH --> IDX
  IDX --> DOOR
  DK <--> DOOR
  DK -- "저널" --> CH
  IDX -- "한눈 파일" --> CH
  HK <-- "지시 · 북극성 · 멈춤 받기<br/>승인 · 답 묻기" --> DOOR
  DOOR <-- "토큰 · 스트림" --> PG
  DOOR <-- "티켓" --> CP
  CL -. "읽기만" .-> WA
  CH -. "한눈 파일 · 저널" .-> WA
  CH -. "한눈 파일" .-> SL
```

| 무엇 | 어디서 도나 | 하는 일 |
|---|---|---|
| Claude Code 세션 | 터미널이나 클라우드 컨테이너 | 트랜스크립트와 세션 레지스트리를 설정 디렉터리(`~/.claude`)에 남긴다 |
| 관제탑 (`centaur tower`) | 그 기록이 있는 기계나 컨테이너. 기본으로 `127.0.0.1:7373`에서만 듣는다 | 그 파일을 읽기만 하고, 사람이 남긴 것을 메모리(데스크)에 든다. 페이지, 관제 터미널, 훅이 이 문으로 온다 |
| 플러그인의 훅 | 세션 안 | 기록을 상태 디렉터리에 쓰고, 관제탑이 떠 있으면 프롬프트 · 도구 호출 앞뒤 · 턴 끝에 로컬 HTTP로 묻는다. 깨우기를 켜면 턴이 끝날 때 대기자 하나를 남긴다 |
| 터미널 화면 | 아무 터미널 창, Claude Code의 상태 줄 | `cockpit`은 관제탑에 붙고, `watch` · `glance` · 상태 줄은 파일을 읽는다 |
| 상태 디렉터리 (`~/.centaur`) | 같은 기계 | 훅의 기록, 정책, 데스크의 저널, 관제탑의 주소. 권위는 없다 |

감독받는 세션도 같은 사용자 권한으로 디스크에 쓸 수 있으므로, 훅은 디스크의 파일을 사람의 말로 받지 않는다. 사람이 남긴 지시, 고정한 북극성, 승인 결정의 권위는 관제탑 프로세스의 메모리, 곧 **데스크**에만 있다([D6](docs/DECISIONS.md)).

## 흐름

### 세션의 네 구역

```mermaid
stateDiagram-v2
  direction LR
  state "● 작업 중" as W
  state "⚑ 나를 기다림" as N
  state "◆ 내 차례" as Y
  state "○ 쉬는 중" as I
  [*] --> W: 프롬프트
  W --> N: 질문 · 계획 검토 · 권한 요청 · 관제탑 승인 대기
  N --> W: 사람이 답하거나 결정한다
  W --> Y: 턴이 끝나고 보고가 왔다
  Y --> W: 다음 프롬프트
  Y --> I: 세션이 끝난 뒤 확인함 · 오래됨
  W --> I: 프로세스가 사라짐 (중단됨)
  I --> W: 재개
```

대표적인 길이다. Claude Code가 열려 있는 동안 끝난 턴은 내 차례에 남고, 쉬는 중으로 접히는 것은 세션이 끝난 뒤 사람이 확인했거나 마지막 활동에서 12시간이 지났을 때다(헤드리스 세션은 끝나면 바로 접힌다). 구역은 레코드와 살아 있는 프로세스에서 정하고, 시간과 정황으로 짐작한 것이면 화면이 "(추정)"이라고 말한다. 화면에서는 맨 위 그림의 2(랙)가 이 구역들이다. 정확한 규칙은 [ARCHITECTURE의 상태 추론](docs/ARCHITECTURE.md#상태-추론)에 있다.

### 지시가 세션에 닿기까지

```mermaid
sequenceDiagram
  autonumber
  actor H as 사람
  participant T as 관제탑 (데스크)
  participant K as 훅 (세션 안)
  participant S as Claude Code 세션
  H->>T: 지시를 남긴다 (지금 · 턴 끝 · 보류)
  S->>K: 훅 지점 (도구 묶음 뒤 · 턴이 끝날 때 · 다음 프롬프트)
  K->>T: 받을 것이 있나?
  T-->>K: 기다리는 지시 (보류는 내주지 않는다)
  K->>S: 표식과 함께 세션 컨텍스트에 넣는다
  T->>T: 세션의 트랜스크립트를 읽어 표식을 찾는다
  Note over T: 표식을 본 뒤에만 "전달됨"
```

턴 끝 지시는 턴이 끝날 때 다음 프롬프트가 되어 세션을 이어 간다. 턴이 질문으로 끝났거나 사람이 승인을 거부한 뒤라면 사람 대신 말하지 않고 보류한다. 경로 전체는 [ARCHITECTURE의 지시](docs/ARCHITECTURE.md#지시)에 있다.

멈춤도 같은 길로 간다. 사람이 덱에서 "■ 이 턴 멈추기"를 누르면, 다음 훅 지점(다음 도구 호출 전이나 지금 도구 묶음이 끝난 뒤)에 훅이 그것을 받아 가 턴을 끝낸다. 이미 도는 명령 하나와 파일 편집은 끝까지 간다. 화면은 턴이 멈춘 것을 기록에서 본 뒤에야 "턴이 멈췄습니다"라고 말한다([멈추기](docs/GUIDE.md#멈추기)).

### 위험한 명령이 멈추는 길

```mermaid
flowchart TD
  A["세션이 명령을 실행하려 한다<br/>Bash · PowerShell · MCP 도구"] --> B{"규칙에<br/>걸리나?"}
  B -- 아니오 --> P["Claude Code의<br/>평소 권한 흐름"]
  B -- "예: 강제 푸시 · 재귀 삭제<br/>PR 병합 · 공개 …" --> C{"관제탑이<br/>떠 있나?"}
  C -- 아니오 --> P
  C -- 예 --> D{"보는 사람이<br/>있나?"}
  D -- 아니오 --> Q["Claude Code의 권한 확인이 묻는다<br/>헤드리스 세션이면 거부가 된다"]
  D -- 예 --> E["승인 띠에 카드가 뜬다<br/>명령 전체 · 걸린 규칙 · 북극성 · 남은 시간"]
  E --> F{"사람의<br/>결정"}
  F -- 거부 --> X["막힌다<br/>거부 사유가 세션에 전해진다"]
  F -- 허용 --> R["브레이크만 풀린다<br/>Claude Code의 권한 규칙은 그대로"]
  F -- "기다림이<br/>지남" --> Q
  classDef stop fill:#f6d5cf,stroke:#a3291b,color:#3b120c
  classDef pass fill:#e4e7e9,stroke:#5e686e,color:#1f2427
  classDef ask fill:#fbe7b5,stroke:#ba7d00,color:#3d2a00
  classDef lift fill:#d5efe5,stroke:#1c9473,color:#0b3226
  class X stop
  class P pass
  class Q ask
  class R lift
```

게이트가 보는 것은 두 셸 도구와 MCP 도구, 그리고 직접 쓴 규칙이 있으면 에이전트와 워크플로의 시작이다. 파일 편집과 웹 요청은 보지 않는다. **보는 사람**은 화면에 보이는 관제탑 탭, 또는 2분 안에 열었거나 키를 쳤거나 창에 포커스가 들어온 관제 터미널이다(정책 `console.presenceMinutes`). 카드가 어떻게 보이는지는 [결정할 때: 승인 카드](#결정할-때-승인-카드)의 그림에 있다. 침묵은 동의가 아니다. 결정이 나지 않으면 결정은 터미널의 권한 확인으로 간다. 권한 확인을 건너뛰는 모드의 세션에서는 게이트가 막아 준다고 믿지 않는다([승인 게이트](docs/GUIDE.md#승인-게이트)). 훅의 답이 경우마다 무엇인지는 [ARCHITECTURE의 승인 요청](docs/ARCHITECTURE.md#승인-요청)에 있다.

### 관제탑이 꺼져 있으면

| | 관제탑이 떠 있을 때 | 꺼져 있을 때 |
|---|---|---|
| 세션 | 멈추지 않는다 | 멈추지 않는다. 훅은 오류가 나도 세션을 막지 않는다([헌장 P8](docs/CHARTER.md#2-원칙)) |
| 관측 | 페이지 · 터미널 · 상태 줄 | `watch`와 `glance`가 파일에서 그대로 읽는다. 상태 줄은 "관제탑 꺼짐 · 게이트 꺼짐" |
| 북극성 | 사람이 고정한 글, 없으면 첫 요청 | 훅이 트랜스크립트의 첫 요청으로 계속한다 |
| 지시 | 다음 훅 지점에 간다 | 가지 않는다. 다시 띄우면 기다리던 지시는 초안으로 돌아와, 사람이 다시 넣어야 간다 |
| 승인 게이트 | 멈추고 사람을 기다린다 | 비켜선다. 명령은 Claude Code 자신의 권한 확인을 거친다 |
| 멈춤 · 답하기 · 깨우기 | 관제탑에서 한다 | 없다. 질문과 권한 확인은 터미널에서 묻는다 |

## 셋이 맡는 일

| | 맡는 것 | 맡지 않는 것 | 돕는 것 |
|---|---|---|---|
| **사람** | 의도, 우선순위, 갈림길의 결정, 최종 수용 | 모든 세션을 한 줄씩 따라가는 일 | 네 구역, 세션마다 가장 급한 신호 하나, 마지막으로 본 뒤 바뀐 것 |
| **AI** (Claude Code 세션) | 탐색, 실행, 기계적 검증, 기록. 그리고 자기 작업을 읽히게 만드는 것 | 권한의 판단, 결과의 책임 | [`working-legibly`](skills/working-legibly/SKILL.md) 스킬, 훅이 넣는 북극성과 지시 |
| **관제탑** | 읽고 줄이기, 급한 순서로 늘어놓기, 사람이 남긴 것을 되돌려 넣기, 위험한 명령 앞에서 멈추기 | 옳고 그름의 판정, 기본으로 권한을 늘리는 일 | 화면과 터미널, 훅, 데스크 |

관제탑의 화면은 AI가 읽히게 일할수록 정확해진다. 도구를 쓰기 전의 한 문장은 국면의 제목이 되고, 종료 코드를 가리지 않은 검사는 증거가 되며, 질문 도구로 물은 결정은 "나를 기다림"이 된다. 역할의 근거는 [헌장 3절](docs/CHARTER.md#3-역할)에 있다.

## 실제 화면으로 보는 하루

모든 그림은 데모 함대에서 `node scripts/screenshots.js`가 다시 만든다. 번호는 그림 아래 표가 푼다.

### 맡길 때: 덱

세션 하나를 펼친 화면이다. 첫 요청이 북극성이 되고, 그것이 목표가 아니면 고쳐 고정한다.

![세션 덱. 1 상태 줄과 그 근거, 2 북극성과 그 출처, 3 컨텍스트·검증·변경·작업의 메타 줄, 4 턴과 국면과 단계로 접힌 흐름, 5 접어 둔 승인 띠](docs/img/tour-deck.png)

| | 무엇 | 읽는 법 |
|---|---|---|
| **1** | 상태 줄 | 구역과 이유("보고 턴 2"), 끝의 "관측" 또는 "(추정)"이 그 근거다 |
| **2** | 북극성 | 세션이 무엇을 위해 있는지. "첫 프롬프트에서 가져옴"이나 "직접 고정함"이 출처이고, "고치기"로 고정한다. 압축과 재개 뒤에 훅이 다시 넣는다 |
| **3** | 메타 줄 | 컨텍스트 사용률, 검증(실제로 돈 검사와 그 종료 코드), 바뀐 파일, 작업, 도구 오류. 칸을 누르면 펼친다 |
| **4** | 흐름 | 긴 세션을 턴 → 국면 → 단계로 접는다. 국면의 제목은 요약 모델 없이 세션이 도구를 쓰기 직전에 한 말에서 온다 |
| **5** | 접어 둔 승인 띠 | 띠의 머리를 누르면 접히고 펴진다. 접어 두어도 기다리는 명령은 무엇을 읽든 머리글 아래에 한 줄로 따라오고, "검토하기"가 카드를 연다 |

### 곁에서 따라갈 때: `centaur watch`

Claude Code 터미널 옆 창에서, 그 세션의 작업 폴더에서 친다. 읽기만 하고 아무것도 쓰지 않는다.

![centaur watch. 1 세션과 북극성, 2 턴의 흐름, 3 마지막으로 본 뒤, 4 다른 세션의 부름, 5 살아 있는 한 줄](docs/img/tour-watch.png)

| | 무엇 | 읽는 법 |
|---|---|---|
| **1** | 머리 | 세션 이름, 프로젝트, 브랜치, 구역과 북극성 |
| **2** | 턴의 흐름 | 사람의 프롬프트(`나`), 일의 국면(`▸`), 돈 검사와 그 결과(`✓`), 띄운 에이전트와 워크플로 |
| **3** | 마지막으로 본 뒤 | 다시 열었을 때 그사이 바뀐 것 |
| **4** | 다른 세션의 부름 | 이 창이 따라가지 않는 세션이 나를 기다리면 한 줄로 알린다 |
| **5** | 살아 있는 한 줄 | 지금의 상태, 하는 일, 도는 도구, 검증. 제자리에서 다시 그려진다 |

### 터미널에서 이끌 때: `centaur cockpit`

`watch`에 함대와 지시와 승인 결정을 더한 터미널이다. 떠 있는 관제탑이 없으면 스스로 띄운다.

![centaur cockpit. 1 따라가는 세션들의 흐름, 2 관제탑에서 기다리는 승인, 3 함대, 4 고른 세션의 한 줄](docs/img/tour-cockpit.png)

| | 무엇 | 읽는 법 |
|---|---|---|
| **1** | 흐름 | 따라가는 세션들의 소식이 한 줄기로 흐른다. 왼쪽 칸이 세션의 번호와 이름이다 |
| **2** | 기다리는 승인 | 규칙과 명령과 남은 시간. `v`가 승인 창을 열고, 결정은 쉼과 확인 숫자를 거친다 |
| **3** | 함대 | 구역 기호와 번호로 선 세션들. 오른쪽 끝은 누가 관제탑을 보고 있는지 말한다("관제: 이 터미널"). 아무도 없으면 "보는 사람 없음"이고, 그동안 오는 승인 요청은 터미널로 간다 |
| **4** | 고른 세션 | 배지의 번호 키나 `Tab`으로 고른 세션의 지금. 지시(`i`), 다음 프롬프트(`n`), 메모(`m`)를 이 세션에 쓰고, `X`로 이 턴을 멈춘다 |

### 결정할 때: 승인 카드

![승인 카드. 1 이유와 걸린 규칙, 2 그 세션의 북극성, 3 명령 전체, 4 같은 무게의 허용과 거부, 5 허용이 하는 일, 6 남은 시간](docs/img/tour-approval.png)

| | 무엇 | 읽는 법 |
|---|---|---|
| **1** | 이유와 규칙 | 규칙이 말하는 이유("원격 이력을 덮어씁니다."), 걸린 규칙, 어느 도구와 폴더에서인지 |
| **2** | 북극성 | 그 세션이 무엇을 위해 있는지와 출처. 첫 프롬프트에서 가져온 것은 사람이 고정한 목표가 아니다 |
| **3** | 명령 전체 | 앞부분이 아니라 전체다. 전체가 카드에 온 뒤, 카드가 자리 잡고 0.8초가 지나야 단추가 눌린다 |
| **4** | 허용 · 거부 | 같은 무게의 단추다. 기본 정책에서 허용 단추는 하는 일대로 "브레이크만 풀기"라고 쓰이고, `gate.approveGrants`를 켜면 "허용"이다. 적은 거부 사유는 세션에 전해진다 |
| **5** | 허용이 하는 일 | 기본 정책에서 허용은 이 브레이크만 푼다. Claude Code가 터미널에서 다시 물을 수 있다 |
| **6** | 남은 시간 | 지나면 요청은 결정 없이 터미널의 권한 확인으로 간다 |

답하기를 켜면 같은 띠에 질문, 계획, 권한 확인의 카드도 선다([관제탑에서 답하기](docs/GUIDE.md#관제탑에서-답하기)).

### 하루의 흐름

| 순간 | 할 일 | 볼 곳 |
|---|---|---|
| 맡길 때 | 첫 요청이 목표가 아니면 북극성을 고쳐 고정한다 | 덱의 [북극성](docs/GUIDE.md#북극성) |
| 떠날 때 | 비운 동안 이어 갈 일은 "턴 끝에" 지시로 남긴다. 알림이 꺼져 있거나 헤드리스 세션의 승인이 거부가 될 때는 브리핑이 한 줄로 알린다 | 덱의 [지시](docs/GUIDE.md#지시) 칸, 연결 창의 "자리를 비우면" |
| 부를 때 | 질문은 그 세션에서 답한다(답하기를 켰으면 관제탑의 띠에서도). 승인 요청은 관제탑에서 결정한다 | 상태 줄, 브라우저 탭 제목의 `(n)`, 데스크톱 알림, Windows Terminal의 탭([어디에 보이나](docs/GUIDE.md#어디에-보이나)) |
| 어긋날 때 | 턴이 길을 잘못 들었으면 그 자리에서 멈추고, 다음 지시를 남긴다 | 덱 상태 줄 끝의 "■ 이 턴 멈추기"([멈추기](docs/GUIDE.md#멈추기)) |
| 돌아왔을 때 | 브리핑을 위에서부터 처리한다 | 브리핑 제목 아래 줄, 스트립의 `+n`, 덱 탭 곁의 "마지막으로 본 뒤" |
| 결정할 때 | 명령 전체와 걸린 규칙, 그 곁의 북극성을 본다 | 승인 카드, 덱 메타 줄의 검증 칸 |
| 압축 뒤 | 세션이 북극성으로 돌아왔는지 다음 턴에서 본다 | 덱의 북극성, 메타 줄의 "다음 압축까지" |
| 끝낼 때 | 다음 세션이나 사람이 대화 없이 이어받을 인계서를 남긴다 | 플러그인의 `handoff` 스킬 |

## 화면의 말을 믿는 법

| 화면의 말 | 뜻 | 뜻하지 않는 것 |
|---|---|---|
| 관측 · (추정) | 레코드나 살아 있는 프로세스에서 봤다 · 시간과 정황으로 짐작했다 | 둘이 같은 무게라는 것 |
| 검증됨 | 마지막 변경 뒤에 테스트·타입 검사·린트·빌드가 실제로 돌았고 종료 코드가 0이었다 | 옳다는 것 |
| 결과 가려짐 | 파이프 같은 것 때문에 종료 코드를 알 수 없다 | 통과했다는 것 |
| 전달됨 | 훅이 넣은 표식을 트랜스크립트에서 다시 읽었다 | 보내기만 했다는 것 |
| 훅이 멈춤을 받아 감 | 훅이 멈춤 요청을 가져갔다 | 턴이 멈췄다는 것. 그것은 기록에서 본 뒤의 "턴이 멈췄습니다"다 |
| 허용 | 게이트의 브레이크만 풀었다 | 권한을 줬다는 것 |
| 시간이 지난 요청 | 결정은 터미널의 권한 확인으로 갔다 | 동의했다는 것 |
| 보좌 세션의 답 | 사람이 부를 때만 묻는 모델의 의견 | 증거 |

## 화면과 기능

| 화면 | 쓰는 때 | 개입 | 플러그인 |
|---|---|---|---|
| [관제탑 페이지](docs/GUIDE.md#화면-읽는-법) (`centaur tower`) | 함대 전체를 보고 결정할 때 | 북극성, 지시, 승인, 멈춤, 메모. 켜면 답하기, 깨우기, 터미널 열기 | 개입에 필요 |
| [정제된 터미널](docs/GUIDE.md#정제된-터미널-centaur-watch) (`centaur watch`) | Claude Code 터미널 옆 창에서 그 폴더의 세션을 따라갈 때 | 없음, 읽기만 | 없어도 된다 |
| [관제 터미널](docs/GUIDE.md#관제-터미널-centaur-cockpit) (`centaur cockpit`) | 터미널에서 따라가며 지시와 승인까지 할 때 | 지시, 다음 프롬프트, 메모, 북극성, 멈춤, 승인(쉼과 확인 숫자를 거친다). 켜면 권한 확인에 답하기와 깨우기, 관제탑을 품은 콕핏이면 터미널 열기(`t`) | 개입에 필요 |
| [상태 줄](docs/GUIDE.md#상태-줄), [`centaur glance`](docs/GUIDE.md#centaur-glance), [탭 진행 표시](docs/GUIDE.md#탭-진행-표시)(Windows Terminal) | 다른 일을 하면서 부르는 세션이 있는지 볼 때 | 없음 | 탭 진행 표시에 필요 |
| [스냅샷](docs/GUIDE.md#명령) (`centaur snapshot`) | 나중에, 또는 브라우저가 닿지 않는 곳에서 볼 때 | 없음, 읽기 전용 HTML 파일 | 없어도 된다 |

<details>
<summary><b>기능 하나하나</b>: 구역과 신호, 흐름, 검증, 마지막으로 본 뒤, 북극성, 지시, 승인 게이트, 멈춤, 답하기, 깨우기, 터미널 열기, 보좌 세션</summary>

| 기능 | 하는 일 | 플러그인 |
|---|---|---|
| 구역과 신호 | 세션마다 구역과 가장 급한 신호 하나를 레코드와 살아 있는 프로세스에서 정하고, 짐작이면 (추정)이라고 말한다 | 없어도 된다. 훅이 있으면 권한 요청도 관측으로 안다 |
| 흐름 | 긴 세션을 턴 → 국면 → 스텝 → 원본 레코드로 접는다. 국면 제목은 요약 모델 없이 세션이 이미 한 말(도구를 쓰기 직전의 한 문장 같은 것)에서 온다([D5](docs/DECISIONS.md)) | 없어도 된다 |
| 검증 | 실제로 돈 테스트 · 타입 검사 · 린트 · 빌드와 그 종료 코드만으로 검증 상태를 낸다. 종료 코드가 가려졌으면 가려졌다고 표시한다 | 없어도 된다 |
| 마지막으로 본 뒤 | 사람이 마지막으로 본 뒤 바뀐 것(자동 턴, 끝난 워크플로, 푸시와 PR, 바뀐 파일, 압축 같은 것)을 수로 센다. 덱을 열어 보기만 해서는 줄지 않고, "확인함으로 표시"나 새 프롬프트가 기준을 옮긴다 | 없어도 된다 |
| 북극성 | 세션의 첫 요청, 또는 사람이 고쳐 고정한 글을 정해 둔 프롬프트 수마다, 그리고 압축 · 재개 뒤에 세션에 다시 넣는다 | 필요하다. 관제탑이 꺼져 있으면 첫 요청으로 한다 |
| 지시 | 관제탑에서 쓴 글을 다음 훅 지점에 세션으로 넣는다. 턴 도중에도 닿는다. 지시 칸은 그 세션에서 지시가 실제로 언제 어디로 갈지 말한다 | 필요하다. 관제탑이 떠 있어야 한다 |
| 승인 게이트 | 강제 푸시, 재귀 삭제(build · node_modules처럼 다시 만들 수 있는 폴더는 빼고) 같은 명령을 실행 전에 관제탑에 띄우고 사람의 결정을 기다린다. 기본으로는 막을 수만 있다. 권한 확인을 건너뛰는 모드의 세션에서 막는지는 재지 않았다([승인 게이트](docs/GUIDE.md#승인-게이트)) | 필요하다. 관제탑이 떠 있어야 한다 |
| 멈춤 | 사람이 고른 세션의 턴을 다음 훅 지점에서 끝낸다. 서브에이전트가 돌고 있으면 그 서브에이전트를 먼저 멈춘다. 기다리던 승인 요청은 거부되고, 띠에서 기다리던 답 요청은 거둔다. 터미널의 질문이나 권한 프롬프트에 걸린 세션은 그 터미널에서 Esc로 멈춘다([멈추기](docs/GUIDE.md#멈추기)) | 필요하다. 관제탑이 떠 있어야 한다 |
| 관제탑에서 답하기 | 질문, 계획 승인, 권한 확인 가운데 켠 종류를 관제탑의 띠에서 받는다. 기본으로 모두 꺼져 있다([관제탑에서 답하기](docs/GUIDE.md#관제탑에서-답하기)) | 필요하다. 관제탑이 떠 있어야 한다 |
| 쉬는 세션 깨우기 | 턴을 끝내고 쉬는 세션에 관제탑에서 지시를 보내 새 턴을 연다. 세션은 그 글을 Centaur를 거쳐 온 사람의 메시지로 받는다. 기본으로 꺼져 있고, 깨울 수 없을 때는 그 까닭을 말한다([쉬는 세션 깨우기](docs/GUIDE.md#쉬는-세션-깨우기)) | 필요하다. Claude Code 2.1.345 이상, 관제탑이 떠 있어야 한다 |
| 터미널 열기 | 닫힌 세션을 새 터미널에서 다시 열거나, 풀의 초안으로 새 세션을 시작하는 링크. Claude Code의 딥 링크를 쓰고 Enter는 사람이 누른다. 보는 사람이 "같은 컴퓨터"를 켰을 때만 선다([터미널 열기](docs/GUIDE.md#터미널-열기)) | 없어도 된다 |
| 보좌 세션 | 세션 하나나 함대의 가린 다이제스트를 먼저 보이고, 사람이 보내기를 고른 뒤에만 도구 없는 `claude -p`에 한 번 보내 의견을 받는다. 기본으로 꺼져 있다([보좌 세션](docs/GUIDE.md#보좌-세션)) | 없어도 된다 |

</details>

페이지는 같은 저작자의 dj-assets에서 들인 테마의 색으로 그리고, 구역의 색은 페이지와 터미널에서 같은 뜻이다. 처음 보는 기호는 `?`가 여는 키 목록의 "화면 읽는 법"이 푼다. 세션 얼굴은 처음부터 켜져 있고 머리글의 "보기"에서 끈다. 얼굴은 넓은 창에서만 선다([세션 얼굴](docs/GUIDE.md#세션-얼굴)).

## 용어

<details>
<summary>화면과 문서가 쓰는 낱말 스물여섯</summary>

| 낱말 | 뜻 |
|---|---|
| 세션 | Claude Code에서 대화 하나와 그 작업. 터미널 하나에서 돌거나, 사람 없이 `claude -p`로 돈다 |
| 서브에이전트 | 세션이 일을 나눠 맡기는 하위 에이전트. 세션 안에서 따로 돌고 결과를 돌려준다 |
| 훅 | Claude Code가 정해진 때(프롬프트, 도구 호출 앞뒤, 턴 끝 같은 것)에 부르는 바깥 명령 |
| 플러그인 | 훅, 스킬, 에이전트를 묶어 Claude Code에 설치하는 꾸러미. 이 저장소의 플러그인 이름은 `centaur`다 |
| 마켓플레이스 | Claude Code가 플러그인을 받아 오는 목록. 이 저장소가 그 하나이고 이름은 `centaur-tower`다 |
| 함대 | 관제탑이 보는 세션 전체 |
| 스트립 | 세션 하나를 줄인 한 장. 구역, 가장 급한 신호 하나, 지금 하는 일 |
| 랙 | 스트립을 구역별로 쌓아 둔 왼쪽 목록 |
| 구역 | 나를 기다림(사람이 답하거나 결정해야 이어 간다) · 작업 중 · 내 차례(턴을 끝내고 보고를 올렸다) · 쉬는 중(볼 일이 없다. 접혀 있다) |
| 브리핑 | 처리할 일을 급한 순서로 늘어놓은 첫 화면. 보좌 세션의 "함대 브리핑"은 이것과 달리 모델의 의견이다 |
| 덱 | 세션 하나를 펼친 화면 |
| 레일 | 덱 오른쪽의 카드들: 걸려 있는 것, 작업 모니터, 메모, 보좌 세션 |
| 띠 | 머리글 아래에서 승인 요청(답하기를 켜면 질문 · 계획 · 권한 확인도)이 카드로 기다리는 줄 |
| 턴 · 국면 · 스텝 | 사람의 프롬프트 하나(또는 세션을 깨운 알림)로 시작한 일 · 턴 안의 마디, 도구 직전의 한 문장이 제목이다 · 같은 종류의 도구 호출 묶음(화면에서는 "단계") |
| 북극성 | 세션이 무엇을 위해 있는지. 첫 요청이나 사람이 고정한 글이고, 훅이 정해 둔 때에 다시 넣는다 |
| 지시 | 사람이 관제탑에 남겨 다음 훅 지점에 세션으로 들어가는 말. 지금 · 턴 끝 · 보류 가운데 고른다 |
| 훅 지점 | Claude Code가 플러그인의 훅을 부르는 때. 지시는 프롬프트를 받을 때, 도구 묶음이 끝난 뒤, 턴이 끝날 때 들어가고, 북극성은 정해 둔 프롬프트 수마다와 재개 · 압축 뒤에 들어간다. 승인 게이트는 도구를 쓰기 직전에 멈춘다 |
| 승인 게이트 | 되돌리기 어려운 명령을 실행 전에 멈추고 사람의 결정을 기다리는 훅 |
| 멈춤 | 사람이 관제탑에서 건, 다음 훅 지점에서 턴을 끝내라는 요청 |
| 깨우기 | 턴을 끝내고 쉬는 세션에 관제탑에서 지시를 보내 새 턴을 여는 일. 턴이 끝날 때 훅이 남긴 대기자가 그 지시를 기다린다 |
| 데스크 | 사람이 남긴 지시 · 북극성 · 승인 결정을 들고 있는 관제탑의 메모리. 권위는 여기에만 있다 |
| 보는 사람 | 화면에 보이는 관제탑 탭, 또는 2분 안에 열었거나 키를 쳤거나 창에 포커스가 들어온 관제 터미널. 승인 요청은 보는 사람이 있을 때만 관제탑에서 기다린다 |
| 티켓 | 페이지 링크나 터미널이 관제탑에 붙을 때 한 번만 쓰이는 표. 접근 토큰은 링크에 싣지 않는다 |
| 한눈 파일 | 관제탑이 상태 디렉터리에 쓰는 함대의 요약(`glance.json`). 상태 줄과 `centaur glance`가 읽는다 |
| 헤드리스 세션 | 사람 없이 도는 `claude -p` 세션. 물어볼 터미널이 없어서, 권한에 답해 주는 다른 장치가 없으면 관제탑에서 결정하지 않은 승인 요청은 거부가 된다 |
| 보좌 세션 | 사람이 부를 때만, 가린 다이제스트(자격 증명처럼 보이는 글을 가린 요약)를 도구 없는 `claude -p`에 보내 받는 의견 |

</details>

## 보안

- **바깥으로 나가는 것은 사람이 시킨 것뿐이다.** 관제탑은 기본으로 루프백에서만 듣고, 다른 주소에서 듣게 하는 것(`--host`)과 보좌 세션(기본으로 꺼져 있다)이 `claude -p`에 보내는 것은 사람이 할 때만 일어난다. 훅이 상태 디렉터리에 남기는 텔레메트리에는 프롬프트와 명령의 본문 없이 길이와 해시만 넣지만, 사람이 쓴 지시 · 북극성 · 메모와 승인 요청의 명령은 상태 디렉터리의 저널에 글 그대로 남는다([데스크와 상태 디렉터리](docs/ARCHITECTURE.md#데스크와-상태-디렉터리)).
- **링크에는 토큰이 아니라 한 번만 쓰이는 티켓이 실린다.** 관제탑은 접근 토큰을 출력하지도 상태 디렉터리에 쓰지도 않는다. 페이지는 받은 토큰을 그 브라우저의 저장소에 두고, 관제탑을 다시 시작하면 모든 토큰과 티켓이 무효가 된다. 쓰인 티켓은 다시 받지 않고, 10분 안에 다시 오면 경보를 띄운다. 관제탑의 터미널에서 새 링크를 만들려면 `t` 다음에 화면에 나온 숫자를 쳐야 하므로, 다른 창에 칠 Enter나 화면을 보지 못한 채 밀어 넣은 키로는 쓸 수 있는 링크를 얻지 못한다.
- **게이트는 브레이크이지 울타리가 아니다.** 권한 확인을 건너뛰는 모드의 세션에서는 게이트가 막아 준다고 믿지 않는다. 게이트의 정책 파일은 감독받는 세션도 쓸 수 있는 상태 디렉터리에 있고, 고치면 다음 훅부터 바로 적용된다. 관제탑이 떠 있는 동안 바뀌면 페이지의 브리핑과 관제 터미널이 알리고, "확인했음"과 `P`는 그 알림만 끈다. 관제탑이 꺼져 있던 동안 바뀐 것과 바꿨다가 되돌린 것은 알리지 않는다([정책](docs/GUIDE.md#정책), [S45](docs/SEEDS.md#s45-정책이-바뀐-적이-있음을-남긴다)).
- **누가 했는지는 관제탑이 정한다.** 페이지, 관제 터미널, 티켓으로 붙은 터미널은 저마다 자기 이름으로 행동하고, 요청 본문에 적힌 이름은 쓰지 않는다. 터미널마다 따로 끊을 수 있다.
- **가짜 관제탑이 할 수 있는 것은 켠 기능만큼 넓어진다.** 훅은 상태 디렉터리의 관제탑 기록(`tower.json`)으로 관제탑을 찾는다. 같은 사용자의 다른 프로세스가 그 기록을 바꿔 가짜 관제탑을 세우면, 기본 정책에서는 게이트에 걸린 명령을 엿보고 지시와 북극성을 지어 넣고 세션을 멈출 수 있지만 권한을 늘리지는 못한다. 답하기(`answer.*`)를 켜면 가짜 관제탑의 답도 그대로 적용되고, 질문에 지어낸 답은 사람의 동의로 쓰인다. 깨우기(`wake.enabled`)를 켜면 쉬는 세션에 글을 넣어 턴을 열 수 있다(권한은 늘지 않는다). 답하기가 하나라도 켜져 있는 동안 관제탑은 다른 프로세스가 쓴 관제탑 기록과 자기가 내리지 않은 답을 경보로 알리지만, 막지는 못한다.

같은 사용자 권한으로 돌면서 Centaur를 겨냥하는 프로세스는 막지 못한다. 기본 정책에서 그런 조작이 권한을 늘리지 못하게 하는 데까지가 설계 목표다. 권한 쪽으로 넓히는 선택(`answer.*`, `gate.approveGrants`)을 켜면 그 선택만큼 그런 프로세스에게도 열린다. 경계와 남는 위험은 [ARCHITECTURE의 보안 절](docs/ARCHITECTURE.md#보안)에, 티켓과 행위자의 세부는 [행위자와 경로](docs/ARCHITECTURE.md#행위자와-경로)에 있다. 보안 결함은 공개 이슈로 올리지 말고 이 저장소의 비공개 취약점 신고(GitHub의 Security 탭, Report a vulnerability)로 보낸다([D74](docs/DECISIONS.md)). 그 단추가 보이지 않으면(저장소 설정에서 꺼져 있을 때) 결함의 내용은 적지 않고 연락을 청하는 이슈를 연다.

## 검증

CI가 Ubuntu와 Windows에서 `npm run check`(무엇을 보는지는 [ARCHITECTURE](docs/ARCHITECTURE.md#자기-관찰-p9)), `npm run render`(터미널 화면의 바이트를 헤드리스 터미널에 그려 읽는다), `npm run e2e`(실제 서버와 Chromium)를 돌린다. 감사에서 나온 결함마다 `test/audit`에 재현 스크립트가 있다. 고치거나 기여하려면 [CLAUDE.md](CLAUDE.md)의 규칙과 명령부터 본다.

이 판을 어디까지 믿어도 되는지는 [VERIFICATION의 첫 절](docs/VERIFICATION.md#이-판을-믿어도-되나)이 한 화면으로 말한다. 이 판의 훅이 실제 Claude Code에서 돌았는지, 멈춤 · 답하기 · 깨우기 · 터미널 열기를 실제 Claude Code에서 재 봤는지, 실제 Windows 데스크톱과 macOS와 마켓플레이스 설치 길과 팀 배포에서 무엇을 돌려 봤는지, 사람이 이 화면으로 더 잘 관제하는지를 잰 적이 있는지가 거기에 있다.

## 방향

관제탑은 지금 보여 주고 막는다. 안정된 뒤에는 사람이 의도와 예외와 표본(사람이 무작위로 다시 보는 일부)으로만 일해도 권위와 책임을 잃지 않는 쪽으로 간다. 측정, 제안, 사람이 미리 쓴 상비 명령처럼 정보와 제한 쪽 단부터 하나씩 오르고, 허용을 맡기는 단은 그것을 막는 결정을 바꾸는 결정과 근거가 먼저다. 최종 수용은 어느 단에서도 사람의 것이다. 사다리는 [헌장 5절](docs/CHARTER.md#5-방향)에, 그 위에서 자랄 것은 [SEEDS](docs/SEEDS.md)에 있다.

## 문서

| 문서 | 답하는 질문 | 읽는 때 |
|---|---|---|
| README | 무엇이고 왜인가, 어떻게 시작하나 | 처음 볼 때 |
| [GUIDE](docs/GUIDE.md) | 매일 어떻게 쓰나: 화면, 터미널, 개입, 정책, 명령 | 쓰면서 찾을 때 |
| [CHARTER](docs/CHARTER.md) | 왜 이렇게 만드나, 어디로 가나 | 설계를 이해하거나 바꾸기 전에 |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | 어떻게 동작하나 | 코드를 고치기 전에 |
| [GROUND-TRUTH](docs/GROUND-TRUTH.md) | Claude Code에 대해 무엇을 어떤 근거로 아나 | Claude Code의 포맷이 달라 보일 때 |
| [DECISIONS](docs/DECISIONS.md) | 왜 다른 방법이 아니라 이 방법인가 | 결정을 다시 논의하기 전에 |
| [VERIFICATION](docs/VERIFICATION.md) | 무엇을 확인했고 무엇을 못 했나 | 믿을지 정할 때 |
| [SEEDS](docs/SEEDS.md) | 다음에 무엇이 자랄 수 있나 | 다음 일을 고를 때 |

## 라이선스

MIT. 벤더링한 Preact, htm, B612의 라이선스는 [web/vendor/README.md](web/vendor/README.md)에 있다. dj-assets에서 들인 테마와 세션 얼굴 키트는 저작자가 같고, 이 저장소의 MIT 아래 있다([web/dj/README.md](web/dj/README.md)).

## In English

Centaur Tower is a local control tower for one person supervising Claude Code: many sessions, or one long session that fans out into subagents, workflows and background tasks. As sessions multiply and stretch, the bottleneck is no longer the model but one person's attention, and the tower translates between the two. Like an air traffic controller, it flies nothing.

**When it helps.** You run several sessions and lose track of which one waits for you; one session spreads over hours of subagents and background work; you want to see force pushes, recursive deletes, merges and publishing before they run; a turn went the wrong way and you want to stop it without hunting for its terminal; you come back and want to know what changed and what to look at first. It does not watch other people's machines or claude.ai cloud sessions remotely, and it neither wraps nor replaces Claude Code: the only `claude` it starts itself is the assisting session's one `claude -p`, when you have turned it on and ask, and a terminal link you have turned on has Claude Code's deep-link handler open `claude` in a new terminal once you choose it. The demo needs no Claude Code at all.

- **See.** It reads the files Claude Code already writes, shows each session as a strip in one of four bays (needs you, working, your turn, idle) with its most urgent signal first, counts what changed since you last looked, and calls a change verified only from checks that actually ran and their exit codes.
- **Steer.** With the bundled plugin, whose hooks run inside each session and ask the tower at the next hook point, it reminds each session of its goal after compaction and resume, and delivers the directives you leave. Turned on in the policy, it also wakes a resting session to hand it a directive at once, and lets you answer questions, plan approvals and permission checks from the tower.
- **Stop.** It holds hard-to-undo commands (force pushes, recursive deletes, merges, publishing) until you decide, with the session's goal beside the command. An approval only lifts this brake and never grants a permission by default; silence is not consent, and an undecided request goes back to Claude Code's own permission prompt. You can also stop a turn from the tower: the hook takes the stop at the next hook point.

**Start** (the same commands in PowerShell and in a macOS or Linux shell). Node 22 or newer (`node --version`; on Windows `winget install OpenJS.NodeJS.LTS`). Get the code either as a ZIP — Code → Download ZIP on this page, or the source zip of the v0.5.0 release; nothing else to install, as there are no runtime dependencies — or with `git clone https://github.com/d-j-lee/centaur-tower.git`. In the folder that holds `bin`, `docs` and `README.md`: `node bin/centaur.js demo --open` for a generated fleet (stop it with Ctrl-C: it uses the same port as your own tower), `node bin/centaur.js tower --open` for your own sessions, `claude plugin marketplace add d-j-lee/centaur-tower` followed by `claude plugin install centaur@centaur-tower` for the hooks (as Claude Code's documents give it; we have not run this install path, and every live run used `--plugin-dir`), and `node bin/centaur.js doctor --integrations` to check the setup. If you took the release zip, pin the plugin to the same version: that line, with updating and removing, is in the guide's [plugin section](docs/GUIDE.md#플러그인-세션에-개입하려면). A pinned install stays on its tag when you update it; to move, remove the marketplace, add it again with the new tag and install again. A release zip's folder carries the version in its name, so to keep the old place, rename the new folder to the old one's name. With the tower running, the plugin pauses commands that match the ten built-in rules before they run; with nobody watching, the terminal asks instead, and a headless `claude -p` session gets a denial. Run the tower on the machine or container where the sessions run, since it reads that `~/.claude` and the hooks find it through that state directory: inside WSL for WSL sessions, and on a remote machine reached with `ssh -L 7373:127.0.0.1:7373` (start it without `--open` and open the printed link). A claude.ai cloud session cannot host it; there the plugin's glance and snapshot skills stand in, untested. The tables under [Start](#시작하기) and [Troubleshooting](#막히면) give the expected result of each step and what to do when one fails, in Korean.

**Rolling it out to a team**, per Claude Code's documents and not run by us: fork or mirror the repository to your company's GitHub (a GitHub Enterprise Server copy is made with `git clone --bare` and `git push --mirror`) and add it as a marketplace, on GitHub Enterprise Server with the full git URL; a private repository is fetched with each person's own git credentials. A team repository's `.claude/settings.json` can name the marketplace under `extraKnownMarketplaces` and the plugin under `enabledPlugins`: that registers the marketplace for whoever trusts the folder, and since `enabledPlugins` does not download the plugin, each person still runs `claude plugin install centaur@centaur-tower --scope project` once per clone, which records the same entry in that repository's `.claude/settings.json`, a file the documents say you commit. Add `"autoUpdate": true` to the marketplace entry for the copies to update themselves, and when you ship a changed fork, raise `version` in both `package.json` and `.claude-plugin/plugin.json`. The Claude Code facts behind the marketplace sources, updates and managed settings are in [GROUND-TRUTH §3](docs/GROUND-TRUTH.md#3-훅), and the repository settings follow Claude Code's documents (plugins/org, plugins/install); see [팀에 퍼뜨리기](#팀에-퍼뜨리기).

**On and off at first.** On: watching, north-star reminders, directives, the approval gate and stopping a turn. Off until you turn them on in the state directory's `config.json`: answering from the tower (`answer.questions`, `answer.plans`, `answer.permissions`), waking a resting session (`wake.enabled`, Claude Code 2.1.345 or newer), links that open a terminal (the page's "same computer" switch under View, per browser), the assisting session (`assist.enabled`), hidden tower tabs with notifications counting as a watcher (`gate.waitForNotified`), and the session's files and the assisting session when the tower listens beyond loopback (`workspace.remote`, `assist.remote`). Why each is off is in the table's last column: answering and waking have not been measured, the tower's answers take effect (a fake tower's too), and waking lets a fake tower open a turn; a terminal link opens on the computer you click, and only you know whether that is the tower's; the assisting session costs money and sends a redacted digest off the PC; a hidden tab with nobody behind it holds a gated session for the wait (2 minutes by default); beyond loopback, another machine with the port and a link reaches files and paid runs. This version's hooks have not run against a real Claude Code: stopping, which is on, has never run there, nor have answering, waking or the terminal links, and the north star, directives and gate, also on, have not been measured with this version's hooks; the last live run, on code from before 0.3.0, checked directives and the gate. Create the file if it is missing; a key written `answer.questions` is `{ "answer": { "questions": true } }` in it. The table is under [처음부터 켜져 있는 것과 꺼져 있는 것](#처음부터-켜져-있는-것과-꺼져-있는-것) and every key in the [guide](docs/GUIDE.md#정책).

What you leave at the tower carries authority only in the tower's memory, never in files a supervised session could write. With the tower off, sessions carry on and the hooks still remind each session of its first prompt; directives are not delivered (ones that were waiting come back as drafts to send again when it restarts), the gate steps aside, and there is no stopping, answering or waking. Another process of your user that rewrites the tower's record can pose as the tower: by default it can stop sessions and make up directives but not widen permissions; with answering on, its answers take effect too, and with waking on, it can open a turn in a resting session. The pictures above, regenerated from the demo fleet by `node scripts/screenshots.js`, show the briefing, a session's deck, the two terminals (`centaur watch`, which only reads, and `centaur cockpit`, which also steers) and the approval card. What has and has not been verified for this version is in [VERIFICATION](docs/VERIFICATION.md#이-판을-믿어도-되나), and the direction in [CHARTER §5](docs/CHARTER.md#5-방향).
