# Centaur Tower

Claude Code 세션 여러 개를, 또는 서브에이전트와 워크플로와 백그라운드 작업으로 퍼지는 몇 시간짜리 세션 하나를 사람 한 명이 관제하기 위한 로컬 관제탑과 플러그인.

[사용 설명서](docs/GUIDE.md) · [헌장](docs/CHARTER.md) · [동작](docs/ARCHITECTURE.md) · [In English](#in-english)

Node 22 이상만 있으면 되는 CLI 하나(`centaur`)가 이 기계의 루프백 주소에 관제탑 페이지를 띄우고, 터미널에 따라가는 화면을 그린다. 관측은 그것만으로 되고, Claude Code 플러그인(훅, 스킬, 검증 에이전트)은 세션에 개입하려 할 때 더한다. 훅이 있으면 관측도 조금 넓어진다.

> **이 판(0.3.0)을 어디까지 믿나.** 관측은 Claude Code에 아무것도 설치하지 않고 바로 쓴다. 이 판의 훅은 실제 Claude Code에서 아직 돌려 보지 않았고, 실제 Windows 데스크톱, 마켓플레이스 설치 경로, macOS도 마찬가지다. Windows에서 돈 것은 CI 러너다. 범위는 [VERIFICATION의 첫 절](docs/VERIFICATION.md#이-판을-믿어도-되나)이 한 화면으로 말한다.

## 왜

세션을 늘릴수록, 한 세션이 길고 넓게 퍼질수록 병목은 모델이 아니라 사람의 주의가 된다. AI는 지치지 않고 여러 갈래로 일하지만, 그 결과를 받아 내는 것은 한 번에 네 가지 안팎을 붙드는 사람 한 명이다. 관제탑은 그 사이의 번역기다. AI의 처리량을 사람이 읽을 수 있는 크기로 줄이고, 사람의 의도를 AI의 컨텍스트로 되돌려 넣는다.

이름은 사람과 엔진이 한 팀으로 두는 체스의 켄타우로스에서, 화면의 말(스트립, 랙, 브리핑)은 비행기를 몰지 않고 차례를 정하고 위험한 움직임 앞에서 멈춰 세우는 항공 관제에서 왔다. 왜 이런 모양인지는 [헌장](docs/CHARTER.md)에 있다.

## 한 장의 그림

```mermaid
flowchart LR
  A["Claude Code 세션들<br/>서브에이전트 · 워크플로 · 백그라운드"]
  K["플러그인의 훅<br/>세션 안에서 돈다 (설치했을 때)"]
  T["관제탑<br/>읽고 · 줄이고 · 급한 순서로 늘어놓는다"]
  H["사람<br/>의도 · 갈림길의 결정 · 수용"]
  A -- "이미 남기는 기록<br/>트랜스크립트 · 레지스트리 · 작업" --> T
  T -- "관측: 네 구역 · 세션마다 신호 하나 · 보고" --> H
  H -- "개입: 북극성 · 지시 · 승인 결정" --> T
  K -- "다음 훅 지점에 묻는다" --> T
  K -- "받은 북극성과 지시를 넣고, 위험한 명령은 멈춘다<br/>기본으로는 권한을 주지 않는다" --> A
```

흐름은 두 방향이다.

- **관측 (AI → 사람).** Claude Code가 이미 디스크에 남기는 파일(트랜스크립트, 실행 중 세션 레지스트리, 작업 목록. [GROUND-TRUTH](docs/GROUND-TRUTH.md) 1절)을 읽기만 한다. Claude Code를 감싸거나 고치지 않으므로 아무것도 설치하지 않아도 된다.
- **개입 (사람 → AI).** 관제탑은 세션에 먼저 말을 걸지 않는다. 플러그인의 훅이 다음 훅 지점(프롬프트를 받을 때, 도구 묶음이 끝날 때, 턴이 끝날 때 같은 Claude Code의 공식 훅)에서 관제탑에 물어, 사람이 남긴 북극성과 지시를 받아 세션에 넣는다. 승인 게이트는 되돌리기 어려운 명령을 실행 전에 멈춰 세울 뿐, 기본으로는 권한을 늘리지 않는다.

관제탑이 꺼져 있거나 훅이 고장 나도 세션은 멈추지 않는다.

- 관측은 파일에서 그대로 된다.
- 훅은 어떤 오류에도 세션을 막지 않는다. 예외는 하나다. 관제탑이 떠 있을 때 게이트가 규칙에 걸린 뒤 오류가 나면, 조용히 통과시키지 않고 터미널에서 묻는다.
- 관제탑이 꺼져 있으면 훅은 기록을 이어 가고, 세션의 첫 요청을 북극성으로 삼아 정해 둔 때에 넣는다. 관제탑에 고정한 글과 지시는 가지 않는다. 게이트는 비켜 서고, 명령은 Claude Code 자신의 권한 확인을 거친다.
- 관제탑을 다시 띄우면 기다리던 지시는 초안으로 돌아오고, 사람이 다시 넣어야 간다.

동작의 세부는 [ARCHITECTURE](docs/ARCHITECTURE.md)에 있다.

무엇이 어디서 돌고 무엇과 통하나:

| 구성 | 어디서 | 무엇과 통하나 |
|---|---|---|
| Claude Code 세션 | 터미널, VS Code, 클라우드 컨테이너 | 트랜스크립트와 레지스트리를 Claude Code의 설정 디렉터리(`~/.claude`)에 남긴다 |
| 관제탑 (`centaur tower`) | 세션과 같은 기계. 기본으로 `127.0.0.1:7373`에서만 듣는다 | 그 파일을 읽어 세션마다 한 장으로 줄이고, 사람이 남긴 것을 메모리(데스크)에 든다. 페이지, 관제 터미널, 훅이 이 하나의 문으로 온다 |
| 플러그인 | 세션 안에서 도는 훅 10개, 스킬, 검증 에이전트 | 관제탑에 로컬 HTTP로 묻고 받는다. 관제탑의 주소는 상태 디렉터리에서 찾는다 |
| 화면 | 브라우저 페이지, 터미널, Claude Code의 상태 줄 | 페이지와 관제 터미널은 관제탑에 붙는다. 나머지는 관제탑에 붙지 않고 파일을 읽는다. `watch`는 세션의 파일과 상태 디렉터리의 한눈 파일·데스크 저널을, `glance`는 한눈 파일을(관제탑이 없으면 세션의 파일을), 상태 줄은 한눈 파일과 Claude Code가 넘겨준 값을 읽는다 |
| 상태 디렉터리 (`~/.centaur`) | 같은 기계 | 훅의 기록, 정책(`config.json`), 데스크의 저널, 관제탑의 주소, 한눈 파일, 상태 줄이 받은 값 |

![브리핑 화면: 맨 위에 승인을 기다리는 명령, 왼쪽에 구역별로 쌓인 세션 스트립, 오른쪽에 급한 순서로 늘어놓은 처리 목록](docs/img/briefing.png)

맨 위의 띠는 승인을 기다리는 명령 전체와 걸린 규칙이고, 거기서 허용하거나 거부한다. 왼쪽의 랙에는 세션 하나가 스트립 한 장으로 네 구역(⚑ 나를 기다림 · ● 작업 중 · ◆ 내 차례 · ○ 쉬는 중)에 쌓인다. 오른쪽의 브리핑은 처리할 일을 급한 순서로 늘어놓는다. 세션 하나를 펼친 덱과 그 밖의 화면은 [사용 설명서](docs/GUIDE.md#화면-읽는-법)에 있다. 그림의 승인 카드에 하루 가까이 남은 것은 데모가 그렇게 넣기 때문이고, 실제 게이트의 기다림은 기본 2분, 길어도 9분이다.

## 용어

| 낱말 | 뜻 |
|---|---|
| 함대 | 관제탑이 보는 세션 전체 |
| 스트립 | 세션 하나를 줄인 한 장. 구역, 가장 급한 신호 하나, 지금 하는 일 |
| 랙 | 스트립을 구역별로 쌓아 둔 왼쪽 목록 |
| 구역 | **나를 기다림**: 사람이 답하거나 결정해야 이어 갈 수 있다(질문, 계획 검토, 권한, 승인). **작업 중**: 일하고 있다. **내 차례**: 턴을 끝내고 보고를 올렸다. **쉬는 중**: 볼 일이 없다(확인함, 오래됨, 멈춤 같은 것). 기본으로 접혀 있다 |
| 브리핑 | 처리할 일을 급한 순서로 늘어놓은 첫 화면. 보좌 세션의 "함대 브리핑"은 이것과 달리 모델의 의견이다 |
| 덱 | 세션 하나를 펼친 화면 |
| 레일 | 덱 오른쪽의 카드들: 걸려 있는 것, 작업 모니터, 메모, 보좌 세션 |
| 턴 · 국면 · 스텝 | 사람의 프롬프트 하나(또는 세션을 깨운 알림)로 시작한 일 · 턴 안의 마디, 도구 직전의 한 문장이 제목이다 · 같은 종류의 도구 호출 묶음(화면에서는 "단계") |
| 북극성 | 세션이 무엇을 위해 있는지. 첫 요청이나 사람이 고정한 글이고, 훅이 정해 둔 때에 다시 넣는다 |
| 지시 | 사람이 관제탑에 남겨 다음 훅 지점에 세션으로 들어가는 말. 지금 · 턴 끝 · 보류 가운데 고른다 |
| 훅 지점 | Claude Code가 플러그인의 훅을 부르는 때. 지시는 프롬프트를 받을 때, 도구 묶음이 끝난 뒤, 턴이 끝날 때 들어가고, 북극성은 프롬프트를 받을 때와 재개·압축으로 세션이 다시 시작할 때 들어간다. 승인 게이트는 도구를 쓰기 전에 멈춘다 |
| 승인 게이트 | 되돌리기 어려운 명령을 실행 전에 멈추고 사람의 결정을 기다리는 훅 |
| 데스크 | 사람이 남긴 지시 · 북극성 · 승인 결정을 들고 있는 관제탑의 메모리 |
| 상태 디렉터리 | `~/.centaur`. 훅의 기록, 정책, 데스크의 저널 |
| 티켓 | 한 번만 쓰이는 짧은 출입증. 페이지는 링크에 실린 것으로, 관제 터미널은 쳐 넣은 것으로 관제탑에 붙는다. 관제탑의 접근 토큰은 링크에 싣지 않는다 |
| 보좌 세션 | 사람이 부를 때만, 가린 다이제스트(알려진 자격 증명 꼴을 가린 요약)를 도구 없는 `claude -p`에 한 번 보내 받는 의견 |

## 셋이 맡는 일

| | 맡는 것 | 맡지 않는 것 | 돕는 것 |
|---|---|---|---|
| **사람** | 의도, 우선순위, 갈림길의 결정, 최종 수용 | 모든 세션을 한 줄씩 따라가는 일 | 네 구역, 세션마다 가장 급한 신호 하나, 마지막으로 본 뒤 바뀐 것 |
| **AI** (Claude Code 세션) | 탐색, 실행, 기계적 검증, 기록. 그리고 자기 작업을 읽히게 만드는 것 | 권한의 판단, 결과의 책임 | [`working-legibly`](skills/working-legibly/SKILL.md) 스킬, 훅이 넣는 북극성과 지시 |
| **관제탑** | 읽고 줄이기, 급한 순서로 늘어놓기, 사람이 남긴 것을 되돌려 넣기, 위험한 명령 앞에서 멈추기 | 옳고 그름의 판정, 기본으로 권한을 늘리는 일 | 화면과 터미널, 훅, 데스크 |

사람이 관제탑에 남긴 것(지시, 고정한 북극성, 승인 결정)의 권위는 관제탑 프로세스의 메모리, 곧 **데스크**에만 있다. 역할의 근거와 원칙은 [헌장 3절](docs/CHARTER.md#3-역할)에 있다.

관제탑의 화면은 AI가 읽히게 일할수록 정확해진다. 도구를 쓰기 전의 한 문장은 국면의 제목이 되고, 종료 코드를 가리지 않은 검사는 증거가 되며, 질문 도구(AskUserQuestion)로 물은 결정은 "나를 기다림"이 된다. 플러그인의 `working-legibly` 스킬이 세션에게 그렇게 일하는 법을 적어 둔다([플러그인의 스킬과 에이전트](docs/GUIDE.md#플러그인의-스킬과-에이전트)).

## 어느 화면을 쓰나

| 화면 | 쓰는 때 | 개입 | 플러그인 |
|---|---|---|---|
| [관제탑 페이지](docs/GUIDE.md#화면-읽는-법) (`centaur tower`) | 함대 전체를 보고 결정할 때 | 북극성, 지시, 승인, 메모, 보좌 세션 | 개입에 필요 |
| [정제된 터미널](docs/GUIDE.md#정제된-터미널-centaur-watch) (`centaur watch`) | Claude Code 터미널 옆 창에서 그 폴더의 세션을 따라갈 때 | 없음, 읽기만 | 없어도 된다 |
| [관제 터미널](docs/GUIDE.md#관제-터미널-centaur-cockpit) (`centaur cockpit`) | 터미널에서 따라가며 지시와 승인까지 할 때 | 지시, 다음 프롬프트, 메모, 북극성, 승인(쉼과 확인 숫자를 거친다), 보좌 세션 | 개입에 필요 |
| [상태 줄](docs/GUIDE.md#상태-줄), [`centaur glance`](docs/GUIDE.md#centaur-glance) | 다른 일을 하면서 부르는 세션이 있는지 볼 때 | 없음 | 없어도 된다 |
| [탭 진행 표시](docs/GUIDE.md#탭-진행-표시) (Windows Terminal) | 탭 여러 개 가운데 부르는 세션을 볼 때 | 없음 | 필요(훅이 낸다) |
| [스냅샷](docs/GUIDE.md#명령) (`centaur snapshot`) | 나중에, 또는 브라우저가 닿지 않는 곳에서 볼 때 | 없음, 읽기 전용 HTML 파일 | 없어도 된다 |

## 하루의 흐름

| 순간 | 할 일과 읽을 것 | 볼 곳 |
|---|---|---|
| 맡길 때 | 세션의 첫 요청이 북극성이 된다. 그것이 목표가 아니면 고쳐 고정한다 | 덱의 [북극성](docs/GUIDE.md#북극성) |
| 떠날 때 | 비운 동안 세션이 이어 갈 일은 "턴 끝에" 지시로 남긴다. 턴이 끝날 때 다음 프롬프트로 들어가고, 기본으로는 사람의 프롬프트 하나 뒤에 하나만 간다 | 덱의 [지시](docs/GUIDE.md#지시) 칸 |
| 부를 때 | 질문에 답하거나 승인 요청을 결정한다. 관제탑에서 결정하려면 관제탑 탭이나 관제 터미널을 누군가 보고 있어야 하고, 아니면 요청은 그 세션 터미널의 권한 확인으로 간다([승인 게이트](docs/GUIDE.md#승인-게이트)) | 상태 줄, 탭 진행 표시, 데스크톱 알림([어디에 보이나](docs/GUIDE.md#어디에-보이나)), 브라우저 탭 제목의 `(n)`과 아이콘의 ⚑ 배지, 머리글 아래의 승인 띠 |
| 돌아왔을 때 | 위에서부터 처리한다. 브리핑 제목 아래 줄이 함대 전체에서, 스트립의 `+n`과 덱 탭 곁의 "마지막으로 본 뒤"가 세션마다 비운 사이 바뀐 것을 센다. 덱을 열어 보기만 해서는 줄지 않고, "확인함으로 표시"나 새 프롬프트가 기준을 옮긴다 | 브리핑 제목 아래 줄([화면 읽는 법](docs/GUIDE.md#화면-읽는-법)), 스트립의 `+n`([스트립](docs/GUIDE.md#스트립)), 덱의 탭 곁([덱](docs/GUIDE.md#덱)), 관제 터미널 흐름의 맨 위 |
| 결정할 때 | 명령 전체와 걸린 규칙, 그 곁에 출처와 함께 선 그 세션의 북극성을 본다 | 승인 띠, 덱 메타 줄의 검증 칸 |
| 압축 뒤 | 훅이 북극성을 다시 넣는다. 세션이 그 목표로 돌아왔는지 다음 턴에서 본다 | 덱의 북극성, 메타 줄의 "다음 압축까지" |
| 끝낼 때 | 다음 세션이나 사람이 대화 없이 이어받을 인계서를 남긴다. AI는 세션 사이를 기억하지 못하고, 남는 것은 파일뿐이다 | 플러그인의 `handoff` 스킬 |

## 화면의 말을 믿는 법

- **관측과 (추정).** 덱의 상태 줄 끝에 근거가 붙는다. 레코드나 살아 있는 프로세스에서 본 것이면 "관측", 시간과 정황에서 짐작한 것이면 "(추정)"이다.
- **검증됨은 옳다는 뜻이 아니다.** 마지막 변경 뒤에 테스트·타입 검사·린트·빌드가 실제로 돌았고 종료 코드가 0이었다는 뜻이다. 파이프 때문에 종료 코드가 가려졌으면 "결과 가려짐"이다.
- **전달됨은 본 뒤에만 쓴다.** 지시는 훅이 넣은 기록을 트랜스크립트에서 다시 읽은 뒤에야 "전달됨"이 된다.
- **허용은 브레이크만 푼다.** 관제탑의 허용은 기본으로 게이트만 풀고 Claude Code의 권한 규칙은 그대로 둔다. 그래서 Claude Code가 터미널에서 다시 물을 수 있다. 침묵은 동의가 아니다. 기다림(기본 2분, 길어도 9분)이 지나면 요청은 터미널로 간다.
- **보좌 세션의 답은 의견이다.** 모델의 말은 증거로 세지 않는다.

## 하는 일

화면이 아닌 기능이다. 화면은 위의 [어느 화면을 쓰나](#어느-화면을-쓰나)에 있다.

| 기능 | 하는 일 | 플러그인 |
|---|---|---|
| 랙과 브리핑 | 세션 하나를 스트립 한 장으로 만들어 랙의 네 구역에 쌓는다. 브리핑은 처리할 일을 급한 순서로 늘어놓는다 | 없어도 된다. 훅이 있으면 권한 프롬프트와 실패한 턴까지 관측으로 안다 |
| 스토리 | 긴 세션을 턴 → 국면 → 스텝 → 원본 레코드로 접는다. 국면 제목은 요약 모델 없이 세션이 이미 한 말(도구를 쓰기 직전의 한 문장 같은 것)에서 온다([D5](docs/DECISIONS.md)) | 없어도 된다 |
| 검증 | 실제로 돈 테스트 · 타입 검사 · 린트 · 빌드와 그 종료 코드만으로 검증 상태를 낸다. 종료 코드가 가려졌으면 가려졌다고 표시한다 | 없어도 된다 |
| 마지막으로 본 뒤 | 사람이 마지막으로 본 뒤 바뀐 것(검사 상태, 바뀐 파일, 푸시와 PR, 자동 턴, 압축)을 수로만 센다 | 없어도 된다 |
| 북극성 | 세션의 첫 요청, 또는 사람이 고쳐 고정한 글을 정해 둔 프롬프트 수(기본 5)마다, 그리고 압축 · 재개 뒤에 세션에 다시 넣는다 | 필요하다. 관제탑이 꺼져 있으면 첫 요청으로 한다 |
| 지시 | 관제탑에서 쓴 글을 다음 훅 지점에 세션으로 넣는다. 턴 도중에도 닿는다 | 필요하다. 관제탑이 떠 있어야 한다 |
| 승인 게이트 | 강제 푸시, 원격 삭제, 재귀 삭제, PR 병합, 패키지 게시 같은 명령을 실행 전에 관제탑에 띄우고 사람의 결정을 기다린다. 기본으로는 막을 수만 있다 | 필요하다. 관제탑이 떠 있어야 한다 |
| 보좌 세션 | 세션 하나나 함대의 가린 다이제스트를 먼저 보이고, 사람이 보내기를 고른 뒤에만 도구 없는 `claude -p`에 한 번 보내 의견을 받는다. 답은 증거가 아니다. 기본으로 꺼져 있다([보좌 세션](docs/GUIDE.md#보좌-세션)) | 없어도 된다 |

## 빠른 시작

이 문서의 명령은 Windows의 PowerShell에서도 Linux의 셸에서도 같은 글자로 친다(Windows에서 무엇을 돌려 봤는지는 [VERIFICATION](docs/VERIFICATION.md#플랫폼)). 이 문서의 `centaur`는 저장소 안에서 `node bin/centaur.js`다. `node bin/centaur.js --help`가 모든 명령과 옵션을 보인다.

1. **Node 22 이상과 git을 둔다.** 런타임 의존성도 빌드 단계도 없다. 플러그인까지 쓰려면 Claude Code의 `claude` 명령도 있어야 한다.
2. **받는다.**
   ```
   git clone https://github.com/d-j-lee/centaur-tower.git
   cd centaur-tower
   ```
   어느 폴더에서나 `centaur`로 치고 싶으면 그 폴더에서 `npm i -g .`를 친다. 클론을 가리키는 링크라 `git pull`이 곧 갱신이다(Linux, npm 10.9에서 봤다).
3. **점검한다.** `node bin/centaur.js doctor --integrations`. Node, 세션 데이터, 상태 디렉터리, 정책, 훅, 상태 줄을 점검하고 빠진 것을 어떻게 채우는지 말한다. 플러그인이나 상태 줄이 아직 없으면 그 줄은 경고(warn)일 뿐이다. 점검 하나라도 FAIL이면 1로 끝난다([명령](docs/GUIDE.md#명령)).
4. **데모를 본다.** `node bin/centaur.js demo --open`은 가짜 함대로 관제탑을 띄운다. 네 구역에 세션이 나뉘어 있고 승인 요청 하나가 기다린다. 데이터는 임시 디렉터리에 만들고 끝날 때 지우며, `~/.claude`와 `~/.centaur`는 건드리지 않는다. 터미널 쪽은 `node bin/centaur.js watch --demo`로 미리 본다. 다 봤으면 데모를 띄운 터미널에서 Ctrl-C로 끈다. 데모도 7373 포트를 쓰므로 켜 둔 채로는 다음 단계의 관제탑이 뜨지 않는다.
5. **내 세션을 본다.** `node bin/centaur.js tower --open`. 무엇을 읽고 링크가 어떻게 열리는지는 [관제탑을 띄우면](docs/GUIDE.md#관제탑을-띄우면)에 있다. 세션이 하나도 보이지 않으면 `doctor`의 Claude Code data 줄이 어느 디렉터리를 읽는지 말한다(다른 곳이면 `--root`). Claude Code 터미널 옆 창, 그 프로젝트 폴더에서는 `watch`로 따라간다(`npm i -g .`로 올렸으면 `centaur watch`, 아니면 `node <체크아웃>/bin/centaur.js watch`). 그 창에서 지시와 승인까지 하려면 관제탑 대신 `cockpit --here`만 띄워도 된다. 떠 있는 관제탑이 없으면 관제 터미널이 스스로 띄우고, 이미 떠 있으면 붙을 티켓을 묻는다. 티켓은 관제탑을 띄운 터미널의 `t`나 페이지의 연결 창에서 만든다([관제 터미널](docs/GUIDE.md#관제-터미널-centaur-cockpit)).
6. **플러그인을 설치한다.** 북극성, 지시, 승인 게이트는 훅이 있어야 한다([플러그인](docs/GUIDE.md#플러그인-세션에-개입하려면)). 이 판의 훅과 마켓플레이스 경로는 아직 실측되지 않았으니(머리의 단락), 처음에는 버려도 되는 세션 하나에서 `claude --plugin-dir <체크아웃>`으로 시험하는 것이 안전하다.
   ```
   claude plugin marketplace add d-j-lee/centaur-tower
   claude plugin install centaur@centaur-tower
   ```
7. **상태 줄을 켠다.** `node bin/centaur.js statusline --setup`이 찍는 조각을, 그것이 말하는 설정 파일에 넣는다. 아무 파일도 고치지 않는다. 둘째 줄(`--rows 2`)이나 별도 상태 디렉터리(`--home`)를 쓰면 조각의 명령에 직접 붙인다([상태 줄](docs/GUIDE.md#상태-줄)).
8. **갱신한다.** 체크아웃은 `git pull`로, 플러그인은 아래 두 명령으로 받는다. 열려 있는 세션은 갱신 전의 훅으로 돌므로 그 세션에서 `/reload-plugins`를 치거나 새 세션을 연다.
   ```
   git pull
   claude plugin marketplace update centaur-tower
   claude plugin update centaur@centaur-tower
   ```
9. **끄고 지운다.** 관제탑은 띄운 터미널에서 Ctrl-C로 멈춘다. 플러그인은 `claude plugin uninstall centaur@centaur-tower`로, 마켓플레이스 등록은 `claude plugin marketplace remove centaur-tower`로 지운다. 상태 줄은 설정 파일에서 그 항목을 뺀다. 체크아웃과 상태 디렉터리(`~/.centaur`, 또는 `CENTAUR_HOME`)는 직접 지운다(`npm i -g .`로 올렸으면 `npm rm -g centaur-tower`도). 세션이 남긴 인계서와 꺼낸 스냅샷 파일은 놓인 곳에 그대로 있다.

세션이 다른 기계나 컨테이너에서 돌면, 관제탑은 그 세션의 `~/.claude`를 읽을 수 있고 그곳의 훅이 찾아올 수 있는 곳에서 띄운다. 보통은 세션이 도는 그 기계나 컨테이너 안이다. 브라우저가 그 포트에 닿지 않으면 그 안에서 `watch`·`cockpit`·`glance`를 쓰거나 스냅샷 파일을 꺼내 본다. claude.ai의 클라우드 세션처럼 관제탑을 띄울 수 없는 곳이면 플러그인의 `glance`·`snapshot` 스킬로 본다(그런 세션에 플러그인을 더하는 길은 아직 돌려 보지 않았다). 방법은 [브라우저가 다른 기계에 있을 때](docs/GUIDE.md#브라우저가-다른-기계에-있을-때-클라우드-컨테이너)에 있다.

## 방향

관제탑은 지금 보여 주고 막는다. 안정된 뒤의 방향은 사람이 의도와 예외와 표본(사람이 무작위로 다시 보는 일부)으로만 일해도 권위와 책임을 잃지 않게 하는 것이고, 측정 · 제안 · 제한 쪽 위임처럼 정보와 제한 쪽 단부터 하나씩 오른다. 허용을 맡기는 단과 관제탑이 모델의 도움을 받는 단은 그것을 막는 결정을 먼저 바꿔야 하고, 최종 수용은 어느 단에서도 사람의 것이다. 사다리는 [헌장 5절](docs/CHARTER.md#5-방향)에, 그 위에서 자랄 것은 [SEEDS](docs/SEEDS.md)에 있다.

## 보안

- **이 기계 밖으로 나가는 것은 사람이 시킬 때뿐이다.** 관제탑은 기본으로 이 기계의 루프백 주소에서만 듣는다. 다른 주소에 여는 것(`--host`), 내보내기(`centaur snapshot`), 보좌 세션은 사람이 직접 할 때만 일어난다. 훅의 텔레메트리(상태 디렉터리의 `events/`)에는 프롬프트와 명령의 본문 없이 길이와 해시만 넣는다. 다만 승인 요청의 명령 전체와 사람이 쓴 지시·북극성·메모 같은 글은 상태 디렉터리에 본문 그대로 남는다(POSIX에서는 파일 권한 0600). 그 디렉터리를 동기화하거나 옮기면 명령에 든 자격 증명도 함께 간다.
- **링크에는 토큰이 아니라 한 번만 쓰이는 티켓만 실린다.** 관제탑은 접근 토큰을 터미널에 찍거나 명령줄, 환경 변수, 파일로 건네지 않는다. 쓰인 티켓은 다시 받지 않고, 10분 안에 다시 오면 경보를 띄운다. 관제탑 터미널에서 새 링크를 만들려면 `t` 다음에 화면에 나온 숫자를 5초 안에 쳐야 한다. 다른 창에 칠 Enter는 링크를 만들지 못하고, 화면을 보지 못한 채 밀어 넣은 키가 숫자를 맞혀도(한 번에 4분의 1) 링크는 그 화면에만 찍힌다. 페이지가 받은 토큰은 그 브라우저의 저장소에 있고, 관제탑을 다시 시작하면 모두 무효가 된다.
- **누가 했는지는 관제탑이 정한다.** 페이지, 관제 터미널, 티켓으로 붙은 터미널은 저마다 자기 이름으로 행동하고, 터미널마다 따로 끊을 수 있다.

같은 사용자 권한으로 돌면서 Centaur를 겨냥하는 프로세스는 막지 못한다. 그런 조작이 권한을 늘리지 못하게 하는 데까지가 설계 목표이고, 경계와 남는 위험, 티켓과 행위자의 세부는 [ARCHITECTURE의 보안 절](docs/ARCHITECTURE.md#보안)과 [행위자와 경로](docs/ARCHITECTURE.md#행위자와-경로)에 있다. 보안 결함은 공개 이슈로 올리지 말고 이 저장소의 비공개 취약점 신고(GitHub의 Security 탭, Report a vulnerability)로 보낸다([D74](docs/DECISIONS.md)).

## 검증

CI가 Ubuntu와 Windows에서 `npm run check`(구문, 매니페스트, 훅의 판, UI 문자열, 스타일시트, 문서 링크, 단위 테스트. 무엇을 보는지는 [ARCHITECTURE](docs/ARCHITECTURE.md#자기-관찰-p9)), `npm run render`(터미널 화면의 바이트를 헤드리스 터미널에 그려 읽는다), `npm run e2e`(실제 서버와 Chromium)를 돌린다. 감사에서 나온 결함마다 `test/audit`에 재현 스크립트가 있다. 고치거나 기여하려면 [CLAUDE.md](CLAUDE.md)의 규칙과 명령부터 본다.

이 판을 어디까지 믿어도 되는지는 [VERIFICATION의 첫 절](docs/VERIFICATION.md#이-판을-믿어도-되나)에 있다.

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

MIT. 벤더링한 Preact, htm, B612의 라이선스는 [web/vendor/README.md](web/vendor/README.md)에 있다.

## In English

Centaur Tower is a local control tower for one person supervising Claude Code: many sessions, or one long session that fans out into subagents, workflows and background tasks. As sessions multiply and stretch, the bottleneck is no longer the model but one person's attention, and the tower translates between the two. Like an air traffic controller, it flies nothing. It reads the files Claude Code already writes, shows each session as a strip in one of four bays (needs you, working, your turn, idle), puts the most urgent signal of each first, and judges verification only from checks that actually ran and their exit codes. With the bundled plugin it reminds each session of its goal, delivers your directives at the session's next hook point, and holds hard-to-undo commands until you decide; an approval only lifts this brake and never grants a permission by default. What you leave at the tower carries authority only in the tower's memory, never in files a supervised session could write.

Status of 0.3.0: observing needs nothing installed; the hooks of this version have not yet been run against a real Claude Code, nor on a real Windows desktop, through the marketplace install path or on macOS ([VERIFICATION](docs/VERIFICATION.md#이-판을-믿어도-되나), in Korean).

`centaur watch` follows sessions in a terminal pane beside Claude Code and writes nothing; `centaur cockpit` adds the fleet, directives and approval decisions to that pane; `centaur statusline` and `centaur glance` put the same facts in Claude Code's status line and in a dozen terminal lines. Node 22 or newer is all it needs, with nothing to install or build. To start: `git clone https://github.com/d-j-lee/centaur-tower.git`, then in that folder `node bin/centaur.js doctor --integrations` to check the setup, `node bin/centaur.js demo --open` for a generated fleet (stop it with Ctrl-C before the next step: it uses the same port), `node bin/centaur.js tower --open` for your own sessions, and `claude plugin marketplace add d-j-lee/centaur-tower` followed by `claude plugin install centaur@centaur-tower` for the hooks; `node bin/centaur.js --help` lists every command. The commands are the same in PowerShell and in a Linux shell. Once it is stable, the direction is to let the person work only through intent, exceptions and samples, climbing one rung at a time and keeping grants and final acceptance with the person until a recorded decision and measured evidence move them ([CHARTER §5](docs/CHARTER.md#5-방향), in Korean).
