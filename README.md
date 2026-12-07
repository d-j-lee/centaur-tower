# Centaur Tower

Claude Code 세션 여러 개를, 또는 서브에이전트와 워크플로와 백그라운드 작업으로 퍼지는 몇 시간짜리 세션 하나를 사람 한 명이 관제하기 위한 로컬 관제탑과 플러그인.

[사용 설명서](docs/GUIDE.md) · [헌장](docs/CHARTER.md) · [동작](docs/ARCHITECTURE.md) · [이 판을 믿어도 되나](docs/VERIFICATION.md#이-판을-믿어도-되나) · [In English](#in-english)

Node 22 이상에서 도는 명령줄 도구 하나(`centaur`)이고, 런타임 의존성도 빌드 단계도 없다. 관제탑은 이 기계의 루프백 주소에 페이지를 띄우고, 터미널 화면은 Claude Code 곁의 창에서 돈다. 보는 데는 Claude Code에 아무것도 설치하지 않아도 되고(탭 진행 표시만 플러그인이 있어야 한다), 세션에 개입하려면 이 저장소의 Claude Code 플러그인(훅, 스킬, 검증 에이전트)을 더한다.

## 왜

세션을 늘릴수록, 한 세션이 길고 넓게 퍼질수록 병목은 모델이 아니라 사람의 주의가 된다. AI는 지치지 않고 여러 갈래로 일하지만, 그 결과를 받아 내는 것은 한 번에 네 가지 안팎을 붙드는 사람 한 명이다. 관제탑은 그 사이의 번역기다. AI의 처리량을 사람이 읽을 수 있는 크기로 줄이고, 사람의 의도를 AI의 컨텍스트로 되돌려 넣는다.

켄타우로스는 사람과 엔진이 한 팀으로 두는 체스에서, 관제탑과 화면의 말(스트립, 랙, 브리핑)은 항공 관제에서 왔다. 관제사는 비행기를 몰지 않고, 차례를 정하고 위험한 움직임 앞에서 멈춰 세운다. 왜 이런 모양인지는 [헌장](docs/CHARTER.md)에 있다.

## 한 장의 그림

```mermaid
flowchart LR
  subgraph S["Claude Code 세션 · 서브에이전트 · 워크플로 · 백그라운드"]
    K["플러그인의 훅 (설치했을 때)<br/>받은 북극성과 지시를 넣고 · 위험한 명령 앞에서 멈춘다<br/>기본으로는 권한을 주지 않는다"]
  end
  T["관제탑<br/>읽고 · 줄이고 · 급한 순서로 늘어놓는다"]
  H["사람<br/>의도 · 갈림길의 결정 · 수용"]
  S -- "이미 남기는 기록<br/>트랜스크립트 · 레지스트리 · 작업" --> T
  T -- "관측: 네 구역 · 세션마다 신호 하나 · 보고" --> H
  H -- "개입: 북극성 · 지시 · 승인 결정" --> T
  K -- "다음 훅 지점에 묻고 받는다" --> T
```

흐름은 두 방향이다.

- **관측 (AI → 사람).** Claude Code가 이미 디스크에 남기는 파일(트랜스크립트, 실행 중 세션 레지스트리, 작업 목록. [GROUND-TRUTH](docs/GROUND-TRUTH.md) 1절)을 읽기만 한다. Claude Code를 감싸거나 고치지 않는다.
- **개입 (사람 → AI).** 관제탑은 세션에 먼저 말을 걸지 않는다. 세션 안에서 도는 플러그인의 훅이 다음 [훅 지점](#용어)에 관제탑에 물어, 사람이 남긴 북극성과 지시를 받아 세션에 넣는다. 승인 게이트는 되돌리기 어려운 명령을 실행 전에 멈춰 세울 뿐, 기본으로는 권한을 늘리지 않는다.

관제탑이 꺼져 있거나 훅이 고장 나도 세션은 멈추지 않는다. 꺼져 있는 동안 관측은 파일에서 그대로 되고, 훅은 기록을 이어 가며 세션의 첫 요청을 북극성으로 다시 넣는다. 고정한 북극성과 지시는 가지 않고, 게이트는 비켜서서 명령은 Claude Code 자신의 권한 확인을 거친다. 다시 띄우면 기다리던 지시는 초안으로 돌아와 사람이 다시 넣어야 간다. 훅은 오류가 나도 세션을 막지 않는다(예외는 [헌장 P8](docs/CHARTER.md#2-원칙)).

| 무엇 | 어디서 도나 | 무엇과 통하나 |
|---|---|---|
| Claude Code 세션 | 터미널이나 클라우드 컨테이너 | 트랜스크립트와 세션 레지스트리를 설정 디렉터리(`~/.claude`)에 남긴다 |
| 관제탑 (`centaur tower`) | 그 기록이 있는 기계나 컨테이너. 기본으로 `127.0.0.1:7373`에서만 듣는다 | 그 파일을 읽기만 하고, 사람이 남긴 것을 메모리(데스크)에 든다. 페이지, 관제 터미널, 훅이 이 문으로 온다 |
| 플러그인의 훅 | 세션 안 | 기록을 상태 디렉터리에 쓰고, 넣을 것이나 물을 것이 있으면 관제탑에 로컬 HTTP로 묻는다 |
| 터미널 화면 | 아무 터미널 창, Claude Code의 상태 줄 | 관제 터미널(`cockpit`)은 관제탑에 붙고, `watch` · `glance` · 상태 줄은 파일을 읽는다 |
| 상태 디렉터리 (`~/.centaur`) | 같은 기계 | 훅의 기록, 정책, 데스크의 저널, 관제탑의 주소 |

![브리핑 화면: 맨 위에 승인을 기다리는 명령, 왼쪽에 구역별로 쌓인 세션 스트립, 오른쪽에 급한 순서로 늘어놓은 처리 목록](docs/img/briefing.png)

맨 위의 띠는 승인을 기다리는 명령 전체와 걸린 규칙, 그 곁에 출처와 함께 선 그 세션의 북극성이고, 끝에 같은 무게의 허용과 거부가 있다. 왼쪽의 랙에는 세션 하나가 스트립 한 장으로 네 구역(⚑ 나를 기다림 · ● 작업 중 · ◆ 내 차례 · ○ 쉬는 중)에 쌓인다. 오른쪽의 브리핑은 제목 아래 줄에 마지막으로 본 뒤 함대에 일어난 일을 세고, 처리할 일을 급한 순서로 늘어놓는다. 그림의 승인 카드에 하루 가까이 남은 것은 데모가 그렇게 넣기 때문이고, 실제 게이트의 기다림은 기본 2분, 길어도 9분이다. 세션 하나를 펼친 덱과 그 밖의 화면은 [사용 설명서](docs/GUIDE.md#화면-읽는-법)에 있다.

페이지는 같은 저작자의 dj-assets에서 들인 테마의 색으로 그리고, 구역의 색은 페이지와 터미널에서 같은 뜻이다. 처음 보는 기호는 `?`가 여는 키 목록의 "화면 읽는 법"이 푼다. 그 목록 끝에서 세션 얼굴을 켤 수 있다. 얼굴은 넓은 창에서만 선다([세션 얼굴](docs/GUIDE.md#세션-얼굴)).

## 용어

| 낱말 | 뜻 |
|---|---|
| 함대 | 관제탑이 보는 세션 전체 |
| 스트립 | 세션 하나를 줄인 한 장. 구역, 가장 급한 신호 하나, 지금 하는 일 |
| 랙 | 스트립을 구역별로 쌓아 둔 왼쪽 목록 |
| 구역 | 나를 기다림(사람이 답하거나 결정해야 이어 간다) · 작업 중 · 내 차례(턴을 끝내고 보고를 올렸다) · 쉬는 중(볼 일이 없다. 접혀 있다) |
| 브리핑 | 처리할 일을 급한 순서로 늘어놓은 첫 화면. 보좌 세션의 "함대 브리핑"은 이것과 달리 모델의 의견이다 |
| 덱 | 세션 하나를 펼친 화면 |
| 레일 | 덱 오른쪽의 카드들: 걸려 있는 것, 작업 모니터, 메모, 보좌 세션 |
| 턴 · 국면 · 스텝 | 사람의 프롬프트 하나(또는 세션을 깨운 알림)로 시작한 일 · 턴 안의 마디, 도구 직전의 한 문장이 제목이다 · 같은 종류의 도구 호출 묶음(화면에서는 "단계") |
| 북극성 | 세션이 무엇을 위해 있는지. 첫 요청이나 사람이 고정한 글이고, 훅이 정해 둔 때에 다시 넣는다 |
| 지시 | 사람이 관제탑에 남겨 다음 훅 지점에 세션으로 들어가는 말. 지금 · 턴 끝 · 보류 가운데 고른다 |
| 훅 지점 | Claude Code가 플러그인의 훅을 부르는 때. 지시는 프롬프트를 받을 때, 도구 묶음이 끝난 뒤, 턴이 끝날 때 들어가고, 북극성은 정해 둔 프롬프트 수마다와 재개 · 압축 뒤에 들어간다. 승인 게이트는 도구를 쓰기 직전에 멈춘다 |
| 승인 게이트 | 되돌리기 어려운 명령을 실행 전에 멈추고 사람의 결정을 기다리는 훅 |
| 데스크 | 사람이 남긴 지시 · 북극성 · 승인 결정을 들고 있는 관제탑의 메모리. 권위는 여기에만 있다 |
| 상태 디렉터리 | `~/.centaur`. 훅의 기록, 정책, 데스크의 저널. 권위는 없다 |
| 보좌 세션 | 사람이 부를 때만, 가린 다이제스트(자격 증명처럼 보이는 글을 가린 요약)를 도구 없는 `claude -p`에 보내 받는 의견 |

## 셋이 맡는 일

| | 맡는 것 | 맡지 않는 것 | 돕는 것 |
|---|---|---|---|
| **사람** | 의도, 우선순위, 갈림길의 결정, 최종 수용 | 모든 세션을 한 줄씩 따라가는 일 | 네 구역, 세션마다 가장 급한 신호 하나, 마지막으로 본 뒤 바뀐 것 |
| **AI** (Claude Code 세션) | 탐색, 실행, 기계적 검증, 기록. 그리고 자기 작업을 읽히게 만드는 것 | 권한의 판단, 결과의 책임 | [`working-legibly`](skills/working-legibly/SKILL.md) 스킬, 훅이 넣는 북극성과 지시 |
| **관제탑** | 읽고 줄이기, 급한 순서로 늘어놓기, 사람이 남긴 것을 되돌려 넣기, 위험한 명령 앞에서 멈추기 | 옳고 그름의 판정, 기본으로 권한을 늘리는 일 | 화면과 터미널, 훅, 데스크 |

역할의 근거와 원칙은 [헌장 3절](docs/CHARTER.md#3-역할)에 있다. 사람이 관제탑에 남긴 것(지시, 고정한 북극성, 승인 결정)의 권위는 관제탑 프로세스의 메모리, 곧 **데스크**에만 있다. 감독받는 세션도 같은 사용자 권한으로 디스크에 쓸 수 있으므로, 훅은 디스크의 파일을 사람의 말로 받지 않는다.

관제탑의 화면은 AI가 읽히게 일할수록 정확해진다. 도구를 쓰기 전의 한 문장은 국면의 제목이 되고, 종료 코드를 가리지 않은 검사는 증거가 되며, 질문 도구로 물은 결정은 "나를 기다림"이 된다. 플러그인의 `working-legibly` 스킬이 세션에게 그렇게 일하는 법을 적어 둔다([플러그인의 스킬과 에이전트](docs/GUIDE.md#플러그인의-스킬과-에이전트)).

## 어느 화면을 쓰나

| 화면 | 쓰는 때 | 개입 | 플러그인 |
|---|---|---|---|
| [관제탑 페이지](docs/GUIDE.md#화면-읽는-법) (`centaur tower`) | 함대 전체를 보고 결정할 때 | 북극성, 지시, 승인, 메모 | 개입에 필요 |
| [정제된 터미널](docs/GUIDE.md#정제된-터미널-centaur-watch) (`centaur watch`) | Claude Code 터미널 옆 창에서 그 폴더의 세션을 따라갈 때 | 없음, 읽기만 | 없어도 된다 |
| [관제 터미널](docs/GUIDE.md#관제-터미널-centaur-cockpit) (`centaur cockpit`) | 터미널에서 따라가며 지시와 승인까지 할 때 | 지시, 다음 프롬프트, 메모, 북극성, 승인(쉼과 확인 숫자를 거친다) | 개입에 필요 |
| [상태 줄](docs/GUIDE.md#상태-줄), [`centaur glance`](docs/GUIDE.md#centaur-glance), [탭 진행 표시](docs/GUIDE.md#탭-진행-표시)(Windows Terminal) | 다른 일을 하면서 부르는 세션이 있는지 볼 때 | 없음 | 탭 진행 표시에 필요 |
| [스냅샷](docs/GUIDE.md#명령) (`centaur snapshot`) | 나중에, 또는 브라우저가 닿지 않는 곳에서 볼 때 | 없음, 읽기 전용 HTML 파일 | 없어도 된다 |

## 하는 일

| 기능 | 하는 일 | 플러그인 |
|---|---|---|
| 구역과 신호 | 세션마다 구역과 가장 급한 신호 하나를 레코드와 살아 있는 프로세스에서 정하고, 짐작이면 (추정)이라고 말한다 | 없어도 된다. 훅이 있으면 권한 요청도 관측으로 안다 |
| 스토리 | 긴 세션을 턴 → 국면 → 스텝 → 원본 레코드로 접는다. 국면 제목은 요약 모델 없이 세션이 이미 한 말(도구를 쓰기 직전의 한 문장 같은 것)에서 온다([D5](docs/DECISIONS.md)) | 없어도 된다 |
| 검증 | 실제로 돈 테스트 · 타입 검사 · 린트 · 빌드와 그 종료 코드만으로 검증 상태를 낸다. 종료 코드가 가려졌으면 가려졌다고 표시한다 | 없어도 된다 |
| 마지막으로 본 뒤 | 사람이 마지막으로 본 뒤 바뀐 것(자동 턴, 끝난 워크플로, 푸시와 PR, 바뀐 파일, 압축 같은 것)을 수로 센다. 덱을 열어 보기만 해서는 줄지 않고, "확인함으로 표시"나 새 프롬프트가 기준을 옮긴다 | 없어도 된다 |
| 북극성 | 세션의 첫 요청, 또는 사람이 고쳐 고정한 글을 정해 둔 프롬프트 수마다, 그리고 압축 · 재개 뒤에 세션에 다시 넣는다 | 필요하다. 관제탑이 꺼져 있으면 첫 요청으로 한다 |
| 지시 | 관제탑에서 쓴 글을 다음 훅 지점에 세션으로 넣는다. 턴 도중에도 닿는다 | 필요하다. 관제탑이 떠 있어야 한다 |
| 승인 게이트 | 강제 푸시, 재귀 삭제(build · node_modules처럼 다시 만들 수 있는 폴더는 빼고) 같은 명령을 실행 전에 관제탑에 띄우고 사람의 결정을 기다린다. 기본으로는 막을 수만 있다. 권한 확인을 건너뛰는 모드의 세션에서 막는지는 재지 않았다([승인 게이트](docs/GUIDE.md#승인-게이트)) | 필요하다. 관제탑이 떠 있어야 한다 |
| 보좌 세션 | 세션 하나나 함대의 가린 다이제스트를 먼저 보이고, 사람이 보내기를 고른 뒤에만 도구 없는 `claude -p`에 한 번 보내 의견을 받는다. 기본으로 꺼져 있다([보좌 세션](docs/GUIDE.md#보좌-세션)) | 없어도 된다 |

## 하루의 흐름

| 순간 | 할 일과 읽을 것 | 볼 곳 |
|---|---|---|
| 맡길 때 | 세션의 첫 요청이 북극성이 된다. 그것이 목표가 아니면 고쳐 고정한다 | 덱의 [북극성](docs/GUIDE.md#북극성) |
| 떠날 때 | 비운 동안 세션이 이어 갈 일은 "턴 끝에" 지시로 남긴다. 턴이 끝날 때 다음 프롬프트로 들어가고, 몇 개까지 이어 가는지는 지시 칸이 말한다. 알림이 꺼져 있을 때나, 보는 사람이 없으면 헤드리스 세션(사람 없이 도는 `claude -p`)의 승인이 거부가 될 때는 브리핑이 한 줄로 알린다 | 덱의 [지시](docs/GUIDE.md#지시) 칸, 브리핑, 연결 창의 "자리를 비우면" |
| 부를 때 | 질문은 그 세션에서 답한다. 기다리는 세션의 지시 칸이 그곳(그 터미널, 그 세션을 연 Claude 앱)을 말한다. 승인 요청은 관제탑 탭이나 관제 터미널을 누군가 보고 있을 때 관제탑에서 결정하고, 아니면 요청은 그 세션 터미널의 권한 확인으로 간다 | 상태 줄, 탭 진행 표시, 데스크톱 알림([어디에 보이나](docs/GUIDE.md#어디에-보이나)), 브라우저 탭 제목의 `(n)`과 아이콘의 ⚑ 배지, 머리글 아래의 [승인 띠](docs/GUIDE.md#승인-게이트) |
| 돌아왔을 때 | 위에서부터 처리한다. 브리핑 제목 아래 줄이 함대 전체에서, 스트립의 `+n`과 덱 탭 곁의 "마지막으로 본 뒤"가 세션마다 비운 사이 바뀐 것을 센다 | 브리핑 제목 아래 줄([화면 읽는 법](docs/GUIDE.md#화면-읽는-법)), 스트립의 `+n`([스트립](docs/GUIDE.md#스트립)), 덱의 탭 곁([덱](docs/GUIDE.md#덱)), 관제 터미널 흐름의 맨 위 |
| 결정할 때 | 명령 전체와 걸린 규칙, 그 곁에 출처와 함께 선 그 세션의 북극성을 본다. 첫 프롬프트에서 가져온 북극성은 사람이 고정한 목표가 아니다 | 승인 띠, 덱 메타 줄의 검증 칸 |
| 압축 뒤 | 훅이 북극성을 다시 넣는다. 세션이 그 목표로 돌아왔는지 다음 턴에서 본다 | 덱의 북극성, 메타 줄의 "다음 압축까지" |
| 끝낼 때 | 다음 세션이나 사람이 대화 없이 이어받을 인계서를 남긴다. AI는 세션 사이를 기억하지 못하고, 남는 것은 파일뿐이다 | 플러그인의 `handoff` 스킬 |

## 화면의 말을 믿는 법

- **관측과 (추정).** 덱의 상태 줄 끝에 근거가 붙는다. 레코드나 살아 있는 프로세스에서 본 것이면 "관측", 시간과 정황에서 짐작한 것이면 "(추정)"이다.
- **검증됨은 옳다는 뜻이 아니다.** 마지막 변경 뒤에 테스트·타입 검사·린트·빌드가 실제로 돌았고 종료 코드가 0이었다는 뜻이다. 파이프 때문에 종료 코드가 가려졌으면 "결과 가려짐"이다.
- **전달됨은 본 뒤에만 쓴다.** 지시는 훅이 넣은 기록을 트랜스크립트에서 다시 읽은 뒤에야 "전달됨"이 된다.
- **허용은 브레이크만 푼다.** 기본 정책에서 허용은 게이트만 풀어서, Claude Code가 터미널에서 다시 물을 수 있다. 침묵은 동의가 아니다. 기다림이 지나면 요청은 터미널로 간다.
- **보좌 세션의 답은 의견이다.** 모델의 말은 증거로 세지 않는다.

## 빠른 시작

이 문서의 명령은 Windows의 PowerShell에서도 Linux의 셸에서도 같은 글자로 친다(Windows에서 무엇을 돌려 봤는지는 [VERIFICATION](docs/VERIFICATION.md#플랫폼)). 이 문서의 `centaur`는 저장소 안에서 `node bin/centaur.js`다. 클론한 폴더에서 `npm i -g .`를 치면 `centaur`가 PATH에 생겨 어느 폴더에서나 그 이름으로 친다. 그 설치는 클론을 가리키는 링크라 `git pull`이 곧 갱신이다(Linux, npm 10.9에서 봤다). `node bin/centaur.js --help`가 명령과 그 옵션을 보인다.

1. **Node 22 이상과 git을 둔다.** 플러그인까지 쓰려면 Claude Code의 `claude` 명령도 있어야 한다. CI는 Node 22와 최신 LTS인 26에서 돈다([D59](docs/DECISIONS.md)).
2. **받는다.**
   ```
   git clone https://github.com/d-j-lee/centaur-tower.git
   cd centaur-tower
   ```
3. **데모를 본다.** `node bin/centaur.js demo --open`은 가짜 함대로 관제탑을 띄운다. 네 구역에 세션이 나뉘어 있고 승인 요청 하나가 기다린다. 데이터는 임시 디렉터리에 만들고 끝날 때 지우며, `~/.claude`와 `~/.centaur`는 건드리지 않는다. 터미널 쪽은 `node bin/centaur.js watch --demo`로 미리 본다. 다 봤으면 데모를 띄운 터미널에서 Ctrl-C로 끈다. 같은 7373 포트를 쓰므로 켜 둔 채로는 다음 단계의 관제탑이 뜨지 않는다(포트는 `--port`로 바꿀 수 있다).
4. **내 세션을 본다.** `node bin/centaur.js tower --open`. 무엇을 읽고 링크가 어떻게 열리는지는 [관제탑을 띄우면](docs/GUIDE.md#관제탑을-띄우면)에 있고, 세션이 보이지 않으면 7의 `doctor`가 어느 디렉터리를 읽는지 말한다. Claude Code 터미널 옆 창에서는 그 프로젝트 폴더에서 `watch`로 따라간다(`npm i -g .`로 올리지 않았으면 `node <체크아웃 경로>/bin/centaur.js watch`). 지시와 승인까지 하려면 같은 자리에서 `centaur cockpit --here`(그 폴더의 세션을 따라가는 관제 터미널. 올리지 않았으면 `node <체크아웃 경로>/bin/centaur.js cockpit --here`)를 연다. 관제 터미널은 떠 있는 관제탑이 없으면 스스로 띄우고, 있으면 붙을 티켓을 묻는다. 티켓은 관제탑을 띄운 터미널의 `t`나 페이지 머리글의 연결 창에서 만든다([관제 터미널](docs/GUIDE.md#관제-터미널-centaur-cockpit)).
5. **플러그인을 설치한다.** 북극성, 지시, 승인 게이트는 훅이 있어야 하고, 훅은 설치한 뒤에 여는 세션에서 돈다. 설치하지 않고 한 세션에서만 시험하는 길은 [플러그인](docs/GUIDE.md#플러그인-세션에-개입하려면)에 있다. 이 판의 훅이 실제 Claude Code에서 돌았는지는 [VERIFICATION](docs/VERIFICATION.md#이-판을-믿어도-되나)에 있다. 아래의 마켓플레이스 설치 길도 아직 돌려 보지 않았다. 실측은 모두 `claude --plugin-dir <체크아웃 경로>`로 했으니, 설치가 안 되면 그 길로 시험한다.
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

모두 지우는 법은 [지우기](docs/GUIDE.md#지우기)에 있다. 세션이 다른 기계나 클라우드 컨테이너에서 돌면 [브라우저가 다른 기계에 있을 때](docs/GUIDE.md#브라우저가-다른-기계에-있을-때-클라우드-컨테이너)를 본다.

## 보안

- **바깥으로 나가는 것은 사람이 시킨 것뿐이다.** 관제탑은 기본으로 루프백에서만 듣고, 다른 주소에서 듣게 하는 것(`--host`)과 보좌 세션(기본으로 꺼져 있다)이 `claude -p`에 보내는 것은 사람이 할 때만 일어난다. 훅이 상태 디렉터리에 남기는 텔레메트리에는 프롬프트와 명령의 본문 없이 길이와 해시만 넣지만, 사람이 쓴 지시 · 북극성 · 메모와 승인 요청의 명령은 상태 디렉터리의 저널에 글 그대로 남는다([데스크와 상태 디렉터리](docs/ARCHITECTURE.md#데스크와-상태-디렉터리)).
- **링크에는 토큰이 아니라 한 번만 쓰이는 티켓이 실린다.** 관제탑은 접근 토큰을 출력하지도 상태 디렉터리에 쓰지도 않는다. 페이지는 받은 토큰을 그 브라우저의 저장소에 두고, 관제탑을 다시 시작하면 모든 토큰과 티켓이 무효가 된다. 쓰인 티켓은 다시 받지 않고, 10분 안에 다시 오면 경보를 띄운다. 관제탑의 터미널에서 새 링크를 만들려면 `t` 다음에 화면에 나온 숫자를 쳐야 하므로, 다른 창에 칠 Enter나 화면을 보지 못한 채 밀어 넣은 키로는 쓸 수 있는 링크를 얻지 못한다.
- **게이트는 브레이크이지 울타리가 아니다.** 권한 확인을 건너뛰는 모드의 세션에서는 게이트가 막아 준다고 믿지 않는다([하는 일](#하는-일)의 표). 게이트의 정책 파일은 감독받는 세션도 쓸 수 있는 상태 디렉터리에 있고, 고치면 다음 훅부터 바로 적용된다. 관제탑이 떠 있는 동안 바뀌면 페이지의 브리핑과 관제 터미널이 알리고, "확인했음"과 `P`는 그 알림만 끈다. 관제탑이 꺼져 있던 동안 바뀐 것과 바꿨다가 되돌린 것은 알리지 않는다([정책](docs/GUIDE.md#정책), [S45](docs/SEEDS.md#s45-정책이-바뀐-적이-있음을-남긴다)).
- **누가 했는지는 관제탑이 정한다.** 페이지, 관제 터미널, 티켓으로 붙은 터미널은 저마다 자기 이름으로 행동하고, 요청 본문에 적힌 이름은 쓰지 않는다. 터미널마다 따로 끊을 수 있다.

같은 사용자 권한으로 돌면서 Centaur를 겨냥하는 프로세스는 막지 못한다. 그런 조작이 권한을 늘리지 못하게 하는 데까지가 설계 목표이고, 경계와 남는 위험은 [ARCHITECTURE의 보안 절](docs/ARCHITECTURE.md#보안)에, 티켓과 행위자의 세부는 [행위자와 경로](docs/ARCHITECTURE.md#행위자와-경로)에 있다. 보안 결함은 공개 이슈로 올리지 말고 이 저장소의 비공개 취약점 신고(GitHub의 Security 탭, Report a vulnerability)로 보낸다([D74](docs/DECISIONS.md)). 그 단추가 보이지 않으면(저장소 설정에서 꺼져 있을 때) 결함의 내용은 적지 않고 연락을 청하는 이슈를 연다.

## 검증

CI가 Ubuntu와 Windows에서 `npm run check`(무엇을 보는지는 [ARCHITECTURE](docs/ARCHITECTURE.md#자기-관찰-p9)), `npm run render`(터미널 화면의 바이트를 헤드리스 터미널에 그려 읽는다), `npm run e2e`(실제 서버와 Chromium)를 돌린다. 감사에서 나온 결함마다 `test/audit`에 재현 스크립트가 있다. 고치거나 기여하려면 [CLAUDE.md](CLAUDE.md)의 규칙과 명령부터 본다.

이 판을 어디까지 믿어도 되는지는 [VERIFICATION의 첫 절](docs/VERIFICATION.md#이-판을-믿어도-되나)이 한 화면으로 말한다. 이 판의 훅이 실제 Claude Code에서 돌았는지, 실제 Windows 데스크톱과 macOS와 마켓플레이스 설치 길에서 무엇을 돌려 봤는지, 사람이 이 화면으로 더 잘 관제하는지를 잰 적이 있는지가 거기에 있다.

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

Centaur Tower is a local control tower for one person supervising Claude Code: many sessions, or one long session that fans out into subagents, workflows and background tasks. As sessions multiply and stretch, the bottleneck is no longer the model but one person's attention, and the tower translates between the two. Like an air traffic controller, it flies nothing. It reads the files Claude Code already writes, shows each session as a strip in one of four bays (needs you, working, your turn, idle), puts the most urgent signal of each first, counts what changed since you last looked, and judges verification only from checks that actually ran and their exit codes. With the bundled plugin, whose hooks run inside each session and ask the tower at the next hook point, it reminds each session of its goal, delivers your directives, and holds hard-to-undo commands until you decide, with the session's goal beside the command; an approval only lifts this brake and never grants a permission by default. What you leave at the tower carries authority only in the tower's memory, never in files a supervised session could write. With the tower off, sessions carry on and the hooks still remind each session of its first prompt.

`centaur watch` follows sessions in a terminal pane beside Claude Code and writes nothing; `centaur cockpit` adds the fleet, directives and approval decisions to that pane; `centaur statusline` and `centaur glance` put the same facts in Claude Code's status line and in a dozen terminal lines. Node 22 or newer is all the tower needs: nothing to build, and nothing to install in Claude Code to watch, except the plugin for the tab's progress ring (the plugin, which steers sessions, is installed into Claude Code). Below, `centaur` is `node bin/centaur.js` in the checkout, or on your PATH after `npm i -g .` there. To start: `git clone https://github.com/d-j-lee/centaur-tower.git`, then in that folder `node bin/centaur.js demo --open` for a generated fleet (stop it with Ctrl-C before the next step: it uses the same port), `node bin/centaur.js tower --open` for your own sessions, `claude plugin marketplace add d-j-lee/centaur-tower` followed by `claude plugin install centaur@centaur-tower` for the hooks, and `node bin/centaur.js doctor --integrations` to check the setup; `node bin/centaur.js --help` lists every command, the same in PowerShell and in a Linux shell. Session faces are off until you turn them on at the end of the `?` list; they stand only on wide windows. What has and has not been verified for this version is in [VERIFICATION](docs/VERIFICATION.md#이-판을-믿어도-되나), and the direction in [CHARTER §5](docs/CHARTER.md#5-방향), both in Korean.
