# Centaur Tower

Claude Code 세션 여러 개를, 또는 서브에이전트와 워크플로와 백그라운드 작업으로 퍼지는 몇 시간짜리 세션 하나를 사람 한 명이 관제하기 위한 로컬 관제탑과 플러그인.

[사용 설명서](docs/GUIDE.md) · [헌장](docs/CHARTER.md) · [동작](docs/ARCHITECTURE.md) · [In English](#in-english)

## 왜

세션을 늘릴수록, 한 세션이 길고 넓게 퍼질수록 병목은 모델이 아니라 사람의 주의가 된다. AI는 지치지 않고 여러 갈래로 일하지만, 그 결과를 받아 내는 것은 한 번에 네 가지 안팎을 붙드는 사람 한 명이다. 관제탑은 그 사이의 번역기다. AI의 처리량을 사람이 읽을 수 있는 크기로 줄이고, 사람의 의도를 AI의 컨텍스트로 되돌려 넣는다.

켄타우로스는 사람과 엔진이 한 팀으로 두는 체스에서, 관제탑과 화면의 말(스트립, 랙, 브리핑)은 항공 관제에서 왔다. 관제사는 비행기를 몰지 않고, 차례를 정하고 위험한 움직임 앞에서 멈춰 세운다. 왜 이런 모양인지는 [헌장](docs/CHARTER.md)에 있다.

## 한 장의 그림

```mermaid
flowchart LR
  A["Claude Code 세션들<br/>서브에이전트 · 워크플로 · 백그라운드"]
  T["관제탑<br/>읽고 · 줄이고 · 급한 순서로 늘어놓는다"]
  H["사람<br/>의도 · 갈림길의 결정 · 수용"]
  A -- "이미 남기는 기록<br/>트랜스크립트 · 레지스트리 · 작업" --> T
  T -- "관측: 네 구역 · 세션마다 신호 하나 · 보고" --> H
  H -- "개입: 북극성 · 지시 · 승인 결정" --> T
  T -- "공식 훅으로만<br/>막을 수는 있어도 권한을 주지 않는다" --> A
```

흐름은 두 방향이다.

- **관측 (AI → 사람).** Claude Code가 이미 디스크에 남기는 파일(트랜스크립트, 실행 중 세션 레지스트리, 작업 목록. [GROUND-TRUTH](docs/GROUND-TRUTH.md) 1절)을 읽기만 한다. Claude Code를 감싸거나 고치지 않으므로 아무것도 설치하지 않아도 된다.
- **개입 (사람 → AI).** 사람이 관제탑에 남긴 북극성과 지시를, 플러그인의 훅이 다음 훅 지점에서 관제탑에 물어 받아 세션에 넣는다. 승인 게이트는 되돌리기 어려운 명령을 실행 전에 멈춰 세울 뿐, 기본으로는 권한을 늘리지 않는다.

관제탑이 꺼져 있어도 세션은 멈추지 않는다. 관측은 파일에서 그대로 되고, 훅은 기록과 북극성 재주입을 이어 간다. 지시는 꺼져 있는 동안 전달되지 않고, 관제탑을 다시 띄우면 기다리던 지시가 초안으로 돌아와 사람이 다시 넣어야 간다. 사람이 남긴 것의 권위가 관제탑의 메모리에만 있기 때문이다. 동작의 세부는 [ARCHITECTURE](docs/ARCHITECTURE.md)에 있다.

![브리핑 화면: 맨 위에 승인을 기다리는 명령, 왼쪽에 구역별로 쌓인 세션 스트립, 오른쪽에 급한 순서로 늘어놓은 처리 목록](docs/img/briefing.png)

맨 위의 띠는 승인을 기다리는 명령 전체와 걸린 규칙이고, 거기서 허용하거나 거부한다. 왼쪽의 랙에는 세션 하나가 스트립 한 장으로 네 구역(⚑ 나를 기다림 · ● 작업 중 · ◆ 내 차례 · ○ 쉬는 중)에 쌓인다. 오른쪽의 브리핑은 처리할 일을 급한 순서로 늘어놓는다. 세션 하나를 펼친 덱과 그 밖의 화면은 [사용 설명서](docs/GUIDE.md#화면-읽는-법)에 있다. 그림의 승인 카드에 하루 가까이 남은 것은 데모가 그렇게 넣기 때문이고, 실제 게이트의 기다림은 기본 2분, 길어도 9분이다.

## 용어

| 낱말 | 뜻 |
|---|---|
| 함대 | 관제탑이 보는 세션 전체 |
| 스트립 | 세션 하나를 줄인 한 장. 구역, 가장 급한 신호 하나, 지금 하는 일 |
| 랙 | 스트립을 구역별로 쌓아 둔 왼쪽 목록 |
| 구역 | 나를 기다림 · 작업 중 · 내 차례 · 쉬는 중 |
| 브리핑 | 처리할 일을 급한 순서로 늘어놓은 첫 화면. 보좌 세션의 "함대 브리핑"은 이것과 달리 모델의 의견이다 |
| 덱 | 세션 하나를 펼친 화면 |
| 레일 | 덱 오른쪽의 카드들: 걸려 있는 것, 작업 모니터, 메모, 보좌 세션 |
| 턴 · 국면 · 스텝 | 사람의 프롬프트 하나(또는 세션을 깨운 알림)로 시작한 일 · 턴 안의 마디, 도구 직전의 한 문장이 제목이다 · 같은 종류의 도구 호출 묶음(화면에서는 "단계") |
| 북극성 | 세션이 무엇을 위해 있는지. 첫 요청이나 사람이 고정한 글이고, 훅이 정해 둔 때에 다시 넣는다 |
| 지시 | 사람이 관제탑에 남겨 다음 훅 지점에 세션으로 들어가는 말. 지금 · 턴 끝 · 보류 가운데 고른다 |
| 승인 게이트 | 되돌리기 어려운 명령을 실행 전에 멈추고 사람의 결정을 기다리는 훅 |
| 데스크 | 사람이 남긴 지시 · 북극성 · 승인 결정을 들고 있는 관제탑의 메모리. 권위는 여기에만 있다 |
| 상태 디렉터리 | `~/.centaur`. 훅의 기록, 정책, 데스크의 저널. 권위는 없다 |
| 보좌 세션 | 사람이 부를 때만, 가린 다이제스트를 도구 없는 `claude -p`에 보내 받는 의견 |

## 셋이 맡는 일

| | 맡는 것 | 맡지 않는 것 | 돕는 것 |
|---|---|---|---|
| **사람** | 의도, 우선순위, 갈림길의 결정, 최종 수용 | 모든 세션을 한 줄씩 따라가는 일 | 네 구역, 세션마다 가장 급한 신호 하나, 마지막으로 본 뒤 바뀐 것 |
| **AI** (Claude Code 세션) | 탐색, 실행, 기계적 검증, 기록. 그리고 자기 작업을 읽히게 만드는 것 | 권한의 판단, 결과의 책임 | [`working-legibly`](skills/working-legibly/SKILL.md) 스킬, 훅이 넣는 북극성과 지시 |
| **관제탑** | 읽고 줄이기, 급한 순서로 늘어놓기, 사람이 남긴 것을 되돌려 넣기, 위험한 명령 앞에서 멈추기 | 옳고 그름의 판정, 기본으로 권한을 늘리는 일 | 화면과 터미널, 훅, 데스크 |

역할의 근거와 원칙은 [헌장 3절](docs/CHARTER.md#3-역할)에 있다. 사람이 관제탑에 남긴 것(지시, 고정한 북극성, 승인 결정)의 권위는 관제탑 프로세스의 메모리, 곧 **데스크**에만 있다. 감독받는 세션도 같은 사용자 권한으로 디스크에 쓸 수 있으므로, 훅은 디스크의 파일을 사람의 말로 받지 않는다.

관제탑의 화면은 AI가 읽히게 일할수록 정확해진다. 도구를 쓰기 전의 한 문장은 국면의 제목이 되고, 종료 코드를 가리지 않은 검사는 증거가 되며, 질문 도구로 물은 결정은 "나를 기다림"이 된다. 플러그인의 `working-legibly` 스킬이 세션에게 그렇게 일하는 법을 적어 둔다([플러그인의 스킬과 에이전트](docs/GUIDE.md#플러그인의-스킬과-에이전트)).

## 하루의 흐름

| 순간 | 할 일과 읽을 것 | 볼 곳 |
|---|---|---|
| 맡길 때 | 세션의 첫 요청이 북극성이 된다. 그것이 목표가 아니면 고쳐 고정한다 | 덱의 [북극성](docs/GUIDE.md#북극성) |
| 떠날 때 | 비운 동안 세션이 이어 갈 일은 "턴 끝에" 지시로 남긴다. 턴이 끝날 때 다음 프롬프트로 들어간다 | 덱의 [지시](docs/GUIDE.md#지시) 칸 |
| 부를 때 | 질문에 답하거나 승인 요청을 결정한다. 관제탑에서 결정하려면 관제탑 탭이나 관제 터미널을 누군가 보고 있어야 한다. 보는 사람이 없거나 기다림(기본 2분)이 지나면 요청은 그 세션 터미널의 권한 확인으로 간다. 침묵은 동의가 아니다. 관제탑의 허용은 브레이크만 풀어서, Claude Code가 터미널에서 다시 물을 수 있다 | 상태 줄, 탭 진행 표시, 데스크톱 알림([어디에 보이나](docs/GUIDE.md#어디에-보이나)), 브라우저 탭 제목의 `(n)`과 아이콘의 ⚑ 배지, 머리글 아래의 [승인 띠](docs/GUIDE.md#승인-게이트) |
| 돌아왔을 때 | 위에서부터 처리한다. 브리핑 제목 아래 줄이 함대 전체에서, 스트립의 `+n`과 덱 탭 곁의 "그때 → 지금"이 세션마다 비운 사이 바뀐 것을 센다. 덱을 열어 보기만 해서는 줄지 않고, "확인함으로 표시"나 새 프롬프트가 기준을 옮긴다 | 브리핑 제목 아래 줄([화면 읽는 법](docs/GUIDE.md#화면-읽는-법)), 스트립의 `+n`([스트립](docs/GUIDE.md#스트립)), 덱의 탭 곁([덱](docs/GUIDE.md#덱)), 관제 터미널 흐름의 맨 위 |
| 결정할 때 | 명령 전체와 걸린 규칙, 그 곁에 출처와 함께 선 그 세션의 북극성을 본다. 검증됨은 마지막 변경 뒤에 검사가 통과했다는 뜻이지 코드가 옳다는 뜻이 아니다 | 승인 띠, 덱 메타 줄의 검증 칸 |
| 압축 뒤 | 훅이 북극성을 다시 넣는다. 세션이 그 목표로 돌아왔는지 다음 턴에서 본다 | 덱의 북극성, 메타 줄의 "다음 압축까지" |
| 끝낼 때 | 다음 세션이나 사람이 대화 없이 이어받을 인계서를 남긴다. AI는 세션 사이를 기억하지 못하고, 남는 것은 파일뿐이다 | 플러그인의 `handoff` 스킬 |

## 어느 화면을 쓰나

| 화면 | 쓰는 때 | 개입 | 플러그인 |
|---|---|---|---|
| [관제탑 페이지](docs/GUIDE.md#화면-읽는-법) (`centaur tower`) | 함대 전체를 보고 결정할 때 | 북극성, 지시, 승인 | 개입에 필요 |
| [정제된 터미널](docs/GUIDE.md#정제된-터미널-centaur-watch) (`centaur watch`) | Claude Code 터미널 옆 창에서 그 세션을 따라갈 때 | 없음, 읽기만 | 없어도 된다 |
| [관제 터미널](docs/GUIDE.md#관제-터미널-centaur-cockpit) (`centaur cockpit`) | 터미널에서 따라가며 지시와 승인까지 할 때 | 지시, 승인(쉼과 확인 숫자를 거친다) | 개입에 필요 |
| [상태 줄](docs/GUIDE.md#상태-줄), [`centaur glance`](docs/GUIDE.md#centaur-glance), [탭 진행 표시](docs/GUIDE.md#탭-진행-표시)(Windows Terminal) | 다른 일을 하면서 부르는 세션이 있는지 볼 때 | 없음 | 탭 진행 표시에 필요 |
| [스냅샷](docs/GUIDE.md#명령) (`centaur snapshot`) | 나중에, 또는 브라우저가 닿지 않는 곳에서 볼 때 | 없음, 읽기 전용 HTML 파일 | 없어도 된다 |
| [보좌 세션](docs/GUIDE.md#보좌-세션) (`centaur brief`) | 모델의 의견이 필요할 때. 기본으로 꺼져 있다 | 없음. 답은 증거가 아니다 | 없어도 된다 |

## 화면의 말을 믿는 법

- **관측과 (추정).** 덱의 상태 줄 끝에 근거가 붙는다. 레코드나 살아 있는 프로세스에서 본 것이면 "관측", 시간과 정황에서 짐작한 것이면 "(추정)"이다.
- **검증됨은 옳다는 뜻이 아니다.** 마지막 변경 뒤에 테스트·타입 검사·린트·빌드가 실제로 돌았고 종료 코드가 0이었다는 뜻이다. 파이프 때문에 종료 코드가 가려졌으면 "결과 가려짐"이다.
- **전달됨은 본 뒤에만 쓴다.** 지시는 훅이 넣은 기록을 트랜스크립트에서 다시 읽은 뒤에야 "전달됨"이 된다.
- **보좌 세션의 답은 의견이다.** 모델의 말은 증거로 세지 않는다.

## 빠른 시작

이 문서의 명령은 Windows의 PowerShell에서도 Linux의 셸에서도 같은 글자로 친다(Windows에서 무엇을 돌려 봤는지는 [VERIFICATION](docs/VERIFICATION.md#플랫폼)). 이 문서의 `centaur`는 저장소 안에서 `node bin/centaur.js`다. 클론한 폴더에서 `npm i -g .`를 치면 `centaur`가 PATH에 생겨 어느 폴더에서나 그 이름으로 친다. 그 설치는 클론을 가리키는 링크라 `git pull`이 곧 갱신이다(Linux, npm 10.9에서 봤다).

1. **Node 22 이상과 git을 둔다.** 런타임 의존성도 빌드 단계도 없다. CI는 22와 최신 LTS인 26에서 돈다([D59](docs/DECISIONS.md)). 7의 `doctor`가 Node의 판을 점검한다.
2. **받는다.**
   ```
   git clone https://github.com/d-j-lee/centaur-tower.git
   cd centaur-tower
   ```
3. **데모를 본다.** `node bin/centaur.js demo --open`은 가짜 함대로 관제탑을 띄운다. 네 구역에 세션이 나뉘어 있고 승인 요청 하나가 기다린다. 데이터는 임시 디렉터리에 만들고 끝날 때 지우며, `~/.claude`와 `~/.centaur`는 건드리지 않는다. 터미널 쪽은 `node bin/centaur.js watch --demo`로 미리 본다.
4. **내 세션을 본다.** `node bin/centaur.js tower --open`. 무엇을 읽고 링크가 어떻게 열리는지는 [관제탑을 띄우면](docs/GUIDE.md#관제탑을-띄우면)에 있다. Claude Code 터미널 옆 창에서는 `watch`로 따라간다. 그 창에서 지시와 승인까지 하려면 `cockpit --here`(그 폴더의 세션을 따라간다)를 연다. 떠 있는 관제탑이 없으면 관제 터미널이 스스로 띄운다. 이미 떠 있으면 터미널 티켓을 묻는다. 티켓은 관제탑을 띄운 터미널에서 `t`와 Enter를 친 뒤 터미널 티켓 쪽 숫자를 5초 안에 쳐서 받거나, 페이지의 연결 창에서 만든다([관제 터미널](docs/GUIDE.md#관제-터미널-centaur-cockpit)).
5. **플러그인을 설치한다.** 북극성, 지시, 승인 게이트는 훅이 있어야 한다([플러그인](docs/GUIDE.md#플러그인-세션에-개입하려면)). 이 판(0.3.0)의 훅은 아직 실제 Claude Code에서 돌려 보지 않았다([VERIFICATION](docs/VERIFICATION.md#이-판을-믿어도-되나)).
   ```
   claude plugin marketplace add d-j-lee/centaur-tower
   claude plugin install centaur@centaur-tower
   ```
6. **상태 줄을 켠다.** `node bin/centaur.js statusline --setup`이 찍는 조각을, 그것이 말하는 설정 파일에 넣는다. 아무 파일도 고치지 않는다([상태 줄](docs/GUIDE.md#상태-줄)).
7. **점검한다.** `node bin/centaur.js doctor --integrations`. Node, 세션 데이터, 상태 디렉터리, 정책, 훅, 상태 줄을 점검하고 빠진 것을 어떻게 채우는지 말한다. 점검 하나라도 FAIL이면 1로 끝난다([명령](docs/GUIDE.md#명령)).
8. **갱신한다.** 체크아웃은 `git pull`로, 플러그인은 아래 두 명령으로 받는다. 열려 있는 세션은 갱신 전의 훅으로 돌므로 그 세션에서 `/reload-plugins`를 치거나 새 세션을 연다.
   ```
   git pull
   claude plugin marketplace update centaur-tower
   claude plugin update centaur@centaur-tower
   ```

세션이 다른 기계나 클라우드 컨테이너에서 돌면 [브라우저가 다른 기계에 있을 때](docs/GUIDE.md#브라우저가-다른-기계에-있을-때-클라우드-컨테이너)를 본다.

## 하는 일

| 기능 | 하는 일 | 플러그인 |
|---|---|---|
| 랙과 브리핑 | 세션 하나를 스트립 한 장으로 만들어 랙의 네 구역에 쌓는다. 브리핑은 처리할 일을 급한 순서로 늘어놓는다 | 없어도 된다 |
| 스토리 | 긴 세션을 턴 → 국면 → 스텝 → 원본 레코드로 접는다. 국면 제목은 요약 모델 없이 세션이 이미 한 말(도구를 쓰기 직전의 한 문장 같은 것)에서 온다([D5](docs/DECISIONS.md)) | 없어도 된다 |
| 검증 | 실제로 돈 테스트 · 타입 검사 · 린트 · 빌드와 그 종료 코드만으로 검증 상태를 낸다. 종료 코드가 가려졌으면 가려졌다고 표시한다 | 없어도 된다 |
| 정제된 터미널 | `centaur watch`. Claude Code 터미널 옆 창에서 프롬프트, 의도, 검사, 나를 부르는 신호, 보고만 흘려 보인다. 읽기만 한다 | 없어도 된다 |
| 관제 터미널 | `centaur cockpit`. 같은 흐름 아래의 꼬리말에 함대와 기다리는 승인을 두고, 그 터미널에서 지시 · 다음 프롬프트 · 메모 · 북극성을 보내고 승인 요청을 결정한다 | 보는 데는 없어도 된다. 지시가 세션에 닿고 승인 요청이 오려면 필요하다 |
| 상태 줄과 한눈 | Claude Code의 상태 줄에 이 세션의 한 줄을, `centaur glance`로 함대를 열두 줄 안팎으로 보인다. 관제탑에 걸린 승인 대기도 보인다 | 없어도 된다. 탭 진행 표시와 클라우드 세션의 스킬은 필요하다 |
| 북극성 | 세션의 첫 요청, 또는 사람이 고쳐 고정한 글을 정해 둔 프롬프트 수마다, 그리고 압축 · 재개 뒤에 세션에 다시 넣는다 | 필요하다. 관제탑이 꺼져 있으면 첫 요청으로 한다 |
| 지시 | 관제탑에서 쓴 글을 다음 훅 지점에 세션으로 넣는다. 턴 도중에도 닿는다 | 필요하다. 관제탑이 떠 있어야 한다 |
| 승인 게이트 | 강제 푸시, 재귀 삭제 같은 명령을 실행 전에 관제탑에 띄우고 사람의 결정을 기다린다. 기본으로는 막을 수만 있다 | 필요하다. 관제탑이 떠 있어야 한다 |
| 보좌 세션 | 세션 하나나 함대의 가린 다이제스트를 먼저 보이고, 페이지에서는 보내기를 누르고 터미널(`centaur brief`, 관제 터미널)에서는 확인 숫자를 쳐야 도구 없는 `claude -p`에 한 번 보내 의견을 받는다. 답은 증거가 아니다. 기본으로 꺼져 있다 | 없어도 된다 |
| 스냅샷 | 같은 화면을 읽기 전용 HTML 파일 하나로 내보낸다 | 없어도 된다 |

## 방향

관제탑은 지금 보여 주고 막는다(0단). 안정된 뒤의 방향은 사람이 주의를 덜 쓰고도 권위와 책임을 잃지 않는 것, 곧 사람이 의도와 예외와 표본(사람이 무작위로 다시 보는 일부)으로만 일해도 되게 하는 것이다. 단은 하나씩 오른다. 신호가 맞았는지를 세는 측정(1단), 근거와 함께 내는 제안(2단), "보는 사람이 없으면 이 규칙은 거부한다" 같은 사람이 미리 쓴 상비 명령(3단)처럼 제한과 정보 쪽이 먼저다. 허용을 맡기는 4단과 관제탑이 모델의 도움을 받는 5단은 그것을 막는 결정을 바꾸는 결정과 근거가 먼저 있어야 한다. 최종 수용은 어느 단에서도 사람의 것이다. 사다리와 각 단을 막는 결정은 [헌장 5절](docs/CHARTER.md#5-방향)에, 그 위에서 자랄 것은 [SEEDS](docs/SEEDS.md)에 있다.

## 보안

같은 사용자 권한으로 돌면서 Centaur를 겨냥하는 프로세스는 막지 못한다. 그런 조작이 권한을 늘리지 못하게 하는 데까지가 설계 목표이고, 경계와 남는 위험은 [ARCHITECTURE의 보안 절](docs/ARCHITECTURE.md#보안)에 있다. 보안 결함은 공개 이슈로 올리지 말고 이 저장소의 비공개 취약점 신고(GitHub의 Security 탭, Report a vulnerability)로 보낸다([D74](docs/DECISIONS.md)).

- **접근 토큰은 출력되지 않는다.** 터미널에 찍히는 링크와 `--open`이 브라우저 실행기에 넘기는 링크에는 한 번만 쓰이는 티켓만 실린다. 터미널에 찍히는 링크는 사람이 열 것뿐이다: 시작할 때 하나(`--open`이면 없다)와 사람이 청한 것. 스크롤백, 편집기 버퍼, 브라우저 기록, 프로세스 표에 남은 링크는 쓰인 뒤에는 아무것도 열지 못한다. 쓰인 티켓이 다시 오면 관제탑은 거절하고 경보를 띄운다. 쓰인 티켓은 쓰인 뒤 10분 동안 기억하므로, 가로챈 쪽이 새 링크를 잔뜩 만들어도 이 거절과 경보는 사라지지 않는다. 티켓을 먼저 가로챈 쪽은 막지 못하지만 그 사실은 드러난다.
- **새 링크는 키 두 번으로만 생긴다.** `t` 다음에 화면에 나온 숫자를 5초 안에 쳐야 한다. 다른 창에 칠 Enter는 링크를 만들지 못한다. 화면을 보지 못한 채 관제탑의 터미널에 키를 밀어 넣는 프로세스는 숫자를 맞혀 링크를 찍게 할 수 있지만(한 번에 4분의 1), 찍힌 링크는 그 화면에만 나오므로 그것을 쓰지 못한다. 그 창을 읽고 키도 넣을 수 있는 같은 사용자의 프로세스는 막지 못한다.
- **토큰, 티켓, 터미널의 자격 증명은 명령줄 옵션, 환경 변수, 파일로 건네지 않는다.** 예외는 `--open`이 브라우저 실행기의 인자로 넘기는 30초짜리 티켓 하나다. 모두 관제탑 프로세스의 메모리에만 있고, 관제탑을 다시 시작하면 모두 무효가 된다.
- **누가 했는지는 관제탑이 정한다.** 페이지, 관제 터미널, 티켓으로 붙은 터미널은 저마다 자기 이름으로 행동하고, 요청 본문에 적힌 이름은 쓰지 않는다. 터미널마다 따로 끊을 수 있다. 무엇을 누가 할 수 있는지는 [ARCHITECTURE의 행위자와 경로](docs/ARCHITECTURE.md#행위자와-경로)에 있다.

## 검증

`npm run check`(무엇을 보는지는 [ARCHITECTURE](docs/ARCHITECTURE.md#자기-관찰-p9)), `npm run render`(`watch`와 관제 터미널이 쓰는 바이트를 헤드리스 터미널에 그려 읽는다. `npm ci`가 먼저 필요하다), `npm run e2e`(실제 서버와 Chromium. `npm ci`와 `npx playwright install chromium`이 먼저 필요하다)를 CI가 Ubuntu와 Windows에서 돌린다. 감사에서 나온 결함마다 `test/audit`에 재현 스크립트가 있고, `node test/audit/run.mjs [체크아웃 경로]`로 전부 다시 돌린다(일부는 Playwright가 필요하다).

이 판을 어디까지 믿어도 되는지는 [VERIFICATION의 첫 절](docs/VERIFICATION.md#이-판을-믿어도-되나)이 한 화면으로 말한다. 특히 0.3.0의 훅은 실제 Claude Code에서 아직 돌려 보지 않았고, 실제 Windows 데스크톱과 macOS도 마찬가지다.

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

코드를 고치려면 [CLAUDE.md](CLAUDE.md)의 규칙과 명령부터 본다.

## 라이선스

MIT. 벤더링한 Preact, htm, B612의 라이선스는 [web/vendor/README.md](web/vendor/README.md)에 있다.

## In English

Centaur Tower is a local control tower for one person supervising Claude Code: many sessions, or one long session that fans out into subagents, workflows and background tasks. As sessions multiply and stretch, the bottleneck is no longer the model but one person's attention, and the tower translates between the two. Like an air traffic controller, it flies nothing. It reads the files Claude Code already writes, shows each session as a strip in one of four bays (needs you, working, your turn, idle), puts the most urgent signal of each first, and judges verification only from checks that actually ran and their exit codes. With the bundled plugin it reminds each session of its goal, delivers your directives at the session's next hook point, and holds hard-to-undo commands until you decide; an approval only lifts this brake and never grants a permission. What you leave at the tower carries authority only in the tower's memory, never in files a supervised session could write.

`centaur watch` follows sessions in a terminal pane beside Claude Code and writes nothing; `centaur cockpit` adds the fleet, directives and approval decisions to that pane; `centaur statusline` and `centaur glance` put the same facts in Claude Code's status line and in a dozen terminal lines. Node 22 or newer is all it needs, with nothing to install or build. To start: `git clone https://github.com/d-j-lee/centaur-tower.git`, then in that folder `node bin/centaur.js demo --open` for a generated fleet, `node bin/centaur.js tower --open` for your own sessions, and `claude plugin marketplace add d-j-lee/centaur-tower` followed by `claude plugin install centaur@centaur-tower` for the hooks; `node bin/centaur.js doctor --integrations` checks the setup and `node bin/centaur.js --help` lists every command. The commands are the same in PowerShell and in a Linux shell. Once it is stable, the direction is to let the person work only through intent, exceptions and samples, climbing one rung at a time and keeping grants and final acceptance with the person until a recorded decision and measured evidence move them ([CHARTER §5](docs/CHARTER.md#5-방향), in Korean).
