# 아키텍처

코드를 고치려는 사람을 위한 문서다. 각 부분이 어떻게 동작하는지 적는다. 왜 그렇게 정했는지는 [DECISIONS](DECISIONS.md)의 D번호, Claude Code가 무엇을 남기는지는 [GROUND-TRUTH](GROUND-TRUTH.md)의 절 번호, 무엇을 확인했고 어떤 한계를 받아들였는지는 [VERIFICATION](VERIFICATION.md), 명령과 옵션·정책 키와 기본값·화면과 터미널의 표식은 [GUIDE](GUIDE.md)에, 이것이 무엇이고 왜인지는 [README](../README.md)에 있다. 원칙 P1–P9는 [CHARTER](CHARTER.md)에 있다.

## 한눈에

```mermaid
flowchart LR
  subgraph CC["Claude Code"]
    S["세션 · 서브에이전트"]
  end
  subgraph CR["설정 루트 (~/.claude)"]
    T["projects/ 트랜스크립트<br/>subagents/ · tasks/<br/>sessions/ 레지스트리"]
  end
  subgraph CH["상태 디렉터리 (~/.centaur)"]
    E["events/ 텔레메트리<br/>config.json · tower.json<br/>데스크의 저널<br/>glance.json · intake.json"]
  end
  HK["훅<br/>src/hooks"]
  subgraph TW["관제탑 프로세스"]
    IDX["인덱스<br/>src/store/index"]
    CORE["코어<br/>src/core"]
    DESK["데스크<br/>src/store/desk"]
    SRV["HTTP<br/>src/server"]
  end
  UI["페이지<br/>web/js"]
  WA["정제된 터미널<br/>src/cli/watch"]
  CP["관제 터미널<br/>src/cli/cockpit"]
  SL["상태 줄 · centaur glance<br/>src/cli/statusline · glance"]
  AS["보좌 세션<br/>src/assist"]
  CLP["claude -p<br/>도구 없이 한 번"]

  S -->|"기록"| T
  S -->|"훅 이벤트"| HK
  HK -->|"컨텍스트 · 권한 결정 · 차단 · 탭 표시"| S
  HK -->|"한 줄씩"| E
  HK -->|"/hook: 지시·북극성 받기, 승인 요청"| SRV
  T --> IDX
  E --> IDX
  IDX --> CORE
  IDX --> SRV
  DESK <--> SRV
  SRV <-->|"/api + SSE, 토큰 헤더"| UI
  T -->|"같은 인덱스와 코어, 읽기만"| WA
  E --> WA
  CP <-->|"/api + SSE: 품은 관제탑이나 티켓으로 붙은 관제탑"| SRV
  T -->|"붙지 못하면 제 인덱스로 읽기만"| CP
  SRV -->|"사람이 본 미리보기를 보낼 때"| AS
  AS -->|"가린 다이제스트"| CLP
  S -->|"상태 줄 입력"| SL
  SL -->|"intake.json"| E
  TW -->|"glance.json (관제탑이 씀)"| E
  IDX -->|"지시 전달 확인 · 새 프롬프트"| DESK
  E -->|"glance.json"| SL
```

흐름은 두 방향이다.

- **관측 (AI → 사람)**: 세션이 이미 쓰는 파일을 읽어 줄이고, 사람의 주의가 필요한 순서로 늘어놓는다. 보는 곳은 관제탑의 페이지, 정제된 터미널(`centaur watch`), 관제 터미널(`centaur cockpit`), 그리고 개발자가 이미 보는 Claude Code의 상태 줄, Windows Terminal의 탭, `centaur glance`다([한눈과 상태 줄](#한눈과-상태-줄)). Claude Code에 아무것도 하지 않고 훅이 없어도 된다(D2).
- **개입 (사람 → AI)**: 사람이 관제탑에 남긴 것을 훅이 공식 훅 출력(`additionalContext`, `permissionDecision`, `decision: "block"`)으로 세션에 넣는다(D2, GROUND-TRUTH §3). 정제된 터미널은 개입하지 않는다. 관제 터미널은 관제탑과 같은 경로로 지시를 남기고 승인을 결정한다([관제 터미널](#관제-터미널)).

스냅샷은 같은 인덱스와 코어로 데이터를 만들어 HTML 파일 하나에 담는다([스냅샷](#스냅샷)). 보좌 세션은 두 방향 밖의 옆길이다: 사람이 부르고 보낼 글을 먼저 본 때만, 가린 다이제스트를 도구 없는 `claude -p`에 한 번 보내 의견을 받는다(D43, [보좌 세션](#보좌-세션)).

## 모듈

| 경로 | 하는 일 |
|---|---|
| `bin/centaur.js` | 명령줄 입구: `tower`, `demo`, `watch`, `cockpit`, `statusline`, `glance`, `brief`, `snapshot`, `hook`, `doctor`. 훅 분기 앞에서는 Node의 내장 모듈만 가져온다(`args.js`도 그 뒤에 가져온다). 훅의 모듈을 불러오지 못하면 그 실패를 `hook-errors.log`에 남기고 0으로 끝난다([자기 관찰](#자기-관찰-p9)) |
| `src/cli/args.js` | 명령마다 받는 옵션. 모르는 옵션과 남는 낱말은 오류다. `brief`의 옵션 이름 없는 첫 낱말만은 `bin/centaur.js`가 `--session`의 값으로 넘긴다 |
| `src/cli/tower.js` | 관제탑 시작과 정지, 하트비트, 한눈 파일 쓰기, `--open`의 일회용 주소 |
| `src/cli/statusline.js` · `glance.js` · `integrations.js` | Claude Code의 상태 줄 · 한눈 파일 만들기(`glanceFileOf`)와 `centaur glance` · `doctor --integrations` |
| `src/cli/watch.js` · `lines.js` · `term.js` | 정제된 터미널: 따라갈 세션 고르기와 그리기 · 피드의 박자를 줄로(`linesOf`), 세션 상세를 피드가 읽는 모양으로(`viewOf`). 관제 터미널도 쓴다 · 터미널에 안전한 글과 칸 폭 |
| `src/cli/scope.js` · `groups.js` · `browser.js` · `plugincache.js` | 파일 이름만으로 정하는 읽을 범위: 폴더의 프로젝트(`projectsOf`), id나 그 앞부분의 세션(`resolveSession`, `projectsHolding`), 읽을 세션 수와 바이트(`readingOf`) · 공유하는 말의 묶음(`web/js/words.js`의 `groupsOf`)을 한 줄에 맞추거나(`fitGroups`) 묶음째 줄을 바꾸기(`wrapGroups`) · 관제탑의 `--open`과 관제 터미널의 `o`가 함께 쓰는 브라우저 실행기(`openBrowser`) · 경로가 Claude Code의 플러그인 캐시 안인지(`inPluginCache`, doctor와 `--setup`이 함께 쓴다) |
| `src/cli/cockpit/` | 관제 터미널: 관제탑을 품거나 붙거나 읽기만 하는 세 포트(`port.js`), 떠 있는 관제탑 찾기와 에코를 끈 티켓 받기(`attach.js`), 꼬리말(`footer.js`), 확인 줄과 편집기의 말(`commands.js`), 겹쳐 보기 창(`overlays/`: 도움말, 세션 목록, 승인 창, 작업·흐름·대기열·파일·브리핑 창과 그 틀인 `frame.js`), 키 힌트 줄을 낱말째 맞추기(`hints.js`, 승인 창도 쓴다), 그것을 엮는 `app.js`([관제 터미널](#관제-터미널)) |
| `src/cli/tty/approve.js` | 터미널의 승인 창: 요청 하나를 정해진 알파벳으로 빠짐없이 그리고(`renderApproval`), 키를 받아 결정을 보낸다(`createApproveOverlay`) |
| `src/cli/tty/screen.js` · `input.js` · `editor.js` | 관제 터미널과 `watch`의 화면(흐름, 그 아래에서 제자리에 다시 그리는 꼬리말, 대체 화면의 겹쳐 보기) · raw 모드의 키 읽기(`brief`도 쓴다) · 꼬리말의 한 줄 편집기([화면과 키](#화면과-키)) |
| `src/cli/brief.js` | `centaur brief`: 터미널에서 보좌 세션을 부른다([보좌 세션의 터미널](#터미널)) |
| `src/cli/doctor.js` | 설치 점검. 훅의 모듈을 가져오지 않으므로 훅이 제 모듈을 불러오지 못할 때도 돈다 |
| `src/assist/run.js` · `locate.js` · `prompts/` | 보좌 세션 한 번: 가린 인덱스로 읽은 세션이나 함대의 미리보기(`maskedSession`, `maskedFleet`, `previewOf`), 고정된 명령줄(`assistArgv`), 띄우고 끝내고 치우기(`runAssist`, `assistOnce`, `killAll`) · 띄울 `claude` 찾기(`locateClaude`) · 종류와 언어마다의 시스템 프롬프트(`<종류>.<ko\|en>.md`)([보좌 세션](#보좌-세션)) |
| `src/core/intake.js` | 상태 줄의 입력(Claude Code가 주는 JSON)을 숫자와 짧은 말의 레코드로. 그 형식을 읽는 유일한 곳 |
| `src/core/normalize.js` | 트랜스크립트 레코드 하나를 정규 레코드로. 레코드의 원시 필드를 읽는 유일한 곳 |
| `src/core/session.js` | 정규 레코드를 접어 세션 모델을 만든다. Edit·Write와 셸 명령의 변경을 기록한다 |
| `src/core/shell.js` | 명령줄 해석: 무엇이 실제로 도는지, 검사인지, 종료 코드가 가려지는지, 파일을 바꾸는지, 어디서 도는지, 검사가 놓인 줄(`line`, 단순 명령마다 `lineOf`), 기계 밖으로 보낸 것(`outbound`) |
| `src/core/evidence.js` | 증거 상태 |
| `src/core/status.js` | 상태 추론 |
| `src/core/attention.js` | 주의 신호와 정렬 점수 |
| `src/core/story.js` | 턴 → 국면 → 스텝 |
| `src/core/feed.js` | 정제된 터미널이 말할 것: 지난번 본 뒤로 새로 생긴 일 |
| `src/core/fleet.js` | 한눈: 세션 하나를 숫자와 짧은 말로(`glanceOf`), 개요의 행들을 한눈으로(`glanceEntries`), 함대와 배지(`fleetOf`), 자리를 비운 동안의 요약(`awayDigest`), 벨(`chime`), 계정 띠(`accountBand`)와 상태 줄이 알린 계정 한도(`accountRate`). 한눈 파일과 관제 터미널이 쓴다 |
| `src/core/flow.js` | 페이지가 긴 세션을 다 받지 않고 읽는 가벼운 상세(`liteOf`, D38): 턴마다 한 줄(`turnIndex`), 둘 이상 이어진 자동 턴을 한 줄로(`foldAuto`: 깨운 종류마다 세고, 백그라운드 작업은 어떻게 끝났는지로 따로 센다. 키는 `story.js`의 `wakeKeyOf`), 사람과 세션이 내린 결정과 기계 밖으로 나간 것(`decisionsOf`), 턴 하나의 전부(`turnOf`, 첫 프롬프트 앞의 일인 턴 0 포함). 마지막으로 본 뒤의 수(`sinceBaseline`, `sinceOf`, 함대의 합 `fleetSince`) |
| `src/core/digest.js` | 보좌 세션에 보낼 다이제스트(`digestOf`, D43): 절, 표식, 울타리, 길이 한도, 다시 가리기. 답이 다이제스트에 없던 표식을 인용했는지(`citationsOf`) |
| `src/core/gate.js` | 게이트 규칙(`SHELL_RULES`, `MCP_RULE`) |
| `src/core/keymap.js` · `arming.js` | 관제 터미널의 키: 모드마다 키와 명령, 쉼·잠금·확인 숫자(`step()`) · 승인 창의 `a`·`d`와 세 자리 확인 숫자 |
| `src/core/redact.js` | 마스킹 |
| `src/core/release.js` · `northstar.js` | 턴 끝 지시를 내보내도 되는지(`releaseFor`, D35) · 고정한 것이 없을 때의 북극성(`northStarOf`, D18·D61), 다시 넣는 길이(`reinjected`), 트랜스크립트가 압축 뒤에서 시작하는지(`watchHead`), 모델에 가지 않은 슬래시 명령을 가리는 규칙(`runsLocally`, `slashAfter`, `LOCAL_COMMANDS`. 세션 모델과 `watchHead`가 함께 쓴다) |
| `src/core/cardnorth.js` | 승인 카드가 명령 곁에 말하는 북극성(`cardNorthStar`, D81): 이번 실행에서 확인한 고정, 아니면 헤드리스가 아닌 세션의 첫 요청. 관제탑만 쓰므로 훅이 읽는 `northstar.js`와 나눠 훅의 닫힘(D62) 밖에 둔다 |
| `src/core/jobs.js` | 백그라운드 일(워크플로 실행, 백그라운드 셸, 모니터)의 상태와 그 근거(`jobsOf`, D37) |
| `src/core/pathpolicy.js` | 작업 공간에서 열어도 되는 경로와 보이지 않을 이름. 디스크에 묻지 않는다(D40) |
| `src/core/tools.js` · `text.js` · `metrics.js` | 도구의 종류와 라벨, 경로와 글자 도우미(스크래치 판정, n번째 줄 `nthLine`, 빈 줄이 아닌 줄 수 `filledLines` 포함), 컨텍스트 사용량과 다음 압축까지의 거리(`compaction`) |
| `src/store/paths.js` | 설정 루트(`CLAUDE_CONFIG_DIR`, 없으면 `~/.claude`)와 상태 디렉터리(`CENTAUR_HOME`, 없으면 `~/.centaur`)의 자리 |
| `src/store/tail.js` | 쓰이는 중인 JSONL을 바이트 단위로 이어 읽기 |
| `src/store/index.js` | 탐색, 레지스트리, 세션별 요약과 상세 |
| `src/store/state.js` | 상태 디렉터리: 정책 읽기(`readPolicy`), `tower.json`, 텔레메트리(세션이 시작할 때 훅이 보고한 판 `hookStarts`), 세션별 작은 파일(북극성을 찾은 자리 `northStarAt`), 저널 |
| `src/store/desk.js` | 사람이 남긴 것(지시, 고정한 북극성, 승인 결정)과 관제 여부의 권위 |
| `src/store/notes.js` | 메모와 프롬프트 풀. 관제탑의 메모리에 있고, 파일은 다시 시작할 때 읽는 저널이다 |
| `src/store/jobs.js` | 워크플로의 실행 기록과 일지를 읽는다. 트랜스크립트가 아니라서 여기서 읽는다 |
| `src/store/workspace.js` | 작업 공간 읽기: 경로가 디스크에서 실제로 어디로 가는지 묻고, 연 파일을 판단한다(D40) |
| `src/store/assistlog.js` | 보좌 세션의 답(`assist/session-<id>.jsonl`, `fleet.jsonl`, 최근 20개), 한 시간 횟수(`assist/runs.json`), 실행 잠금(`assist/run.lock`, `judgeOwner`) |
| `src/store/glance.js` · `intake.js` | 보여 주기만 하는 두 파일: `glance.json`, `sessions/<id>/intake.json` |
| `src/store/proc.js` | 띄운 자식을 그것이 띄운 것까지 끈다(`stopTree`): Windows는 `taskkill.exe /T /F`를 5초 안에(`SystemRoot`, `windir`, `C:\Windows` 차례로 `System32`에 그것이 있는 첫 곳의 것. PATH와 상관없다. 어디에도 없거나 돌릴 수 없거나 시간을 넘기면 자식 하나만), 끝난 것을 이미 본 자식은 건드리지 않는다(그 pid가 이미 다른 프로세스의 것일 수 있다). 그 밖은 자식이 이끄는 프로세스 그룹이며, 자식이 끝난 뒤에도 그룹에 보낸다(D53) |
| `src/server/http.js` | 문: 부른 행위자를 정해 `routes/`의 경로나 그보다 앞서 있던 처리기로 넘긴다. 앞서 있던 처리기는 `/api`의 개요, 건강, 보관함(`archive`), 타임라인, 검색, SSE, 관제 신호(`presence`), 정책 확인(`policy/ack`), 세션 상세, 하위 에이전트, 원본(`raw`), 읽음(`seen`), 북극성과 그 확인(`northstar`, `northstar/confirm`), 그리고 `/hook`의 승인 조회(`approval/:id`)와 거두기(`approval/:id/withdraw`)다. 정적 파일 |
| `src/server/auth.js` | 행위자, 실행 토큰과 터미널 자격 증명, 일회용 티켓. 이 프로세스의 메모리에만 있다(D32) |
| `src/server/routes/` | 경로 모듈. 저마다 `routes()`로 경로와 범위, 부를 수 있는 행위자, 루프백 밖에서도 되는지를 밝힌다: `authority.js`(티켓, 터미널 목록과 끊기, 토큰 바꾸기), `desk.js`(지시, 메모, 풀, 승인 결정, 훅의 `/hook/context`·`/hook/approval`), `flow.js`(가벼운 상세, 턴, 명령, 에이전트), `workspace.js`(작업 공간), `jobs.js`(세션과 함대의 작업, 파일 편집 내역), `assist.js`(보좌 세션) |
| `src/hooks/hook.js` · `signals.js` | 훅 런타임(판 보고 `pluginVersion`, 트랜스크립트에서 북극성 찾기 `findNorthStar`) · 탭 진행 표시(`terminalSequence`) |
| `src/snapshot/snapshot.js` · `bundle.js` | 단일 HTML 내보내기, UI 모듈을 일반 스크립트 하나로 묶는 번들러 |
| `src/demo/fabricate.js` · `scenarios.js` | GROUND-TRUTH의 레코드 형태로 가짜 설정 트리를 쓴다(데모와 테스트 공용). 데모 함대 |
| `web/` | 빌드 없는 UI. `js/`는 ES 모듈, `vendor/`에 Preact·htm, `js/boot.js`는 첫 그리기 전에 도는 일반 스크립트, `dj/`에 dj-assets의 테마 다리(`scripts/dj-sync.js`가 들인다, D77), `cast/`에 dj-assets의 세션 얼굴 키트(같은 스크립트의 `--faces`, D83) |
| `web/js/faces.js` | 세션 얼굴(D83): 키트의 `classify`로 세션의 갈래를 읽고, 그 캐릭터의 정지 그림과 `title`을 낸다(`faceMaker`, `loadFaces`). 보는 사람이 얼굴을 켰을 때만 `main.js`가 `import()`로 부른다. 부팅 그래프와 스냅샷 번들 밖이다 |
| `web/js/i18n.js` · `js/strings/` | 페이지와 터미널의 문구. 한국어가 원문이고 영어가 키마다 따른다. `i18n.js`가 묶음을 합친다: `page.js`(`pg.`·`flow.`·`brief.away.`: 페이지의 틀, 승인 띠, 덱의 머리와 정보, 흐름·보고 탭, 키 시트의 화면 읽는 법(`pg.read.`)과 얼굴 스위치(`pg.faces`), 세션 얼굴의 갈래(`cast.role.`), 브리핑의 떠날 때 줄), `cockpit.js`(`ck.`: 관제 터미널), `glance.js`(`sl.`·`gl.`: 상태 줄과 `centaur glance`), `assist.js`(`as.`: 보좌 세션, `centaur brief`, doctor의 실행 잠금 줄, 다이제스트가 쓰는 종류 이름), `keys.js`(`key.`·`arm.`: 관제 터미널의 키와 승인 창), `feed.js`(`f.`·`wd.`·`fleet.`: 피드와 함께 쓰는 말), `desk.js`(전달 시점, 항목 상태, 메모, 풀), `auth.js`(문: 티켓, 터미널 자격 증명), `jobs.js`(백그라운드 일, 권한 모드), `md.js`(`md.`·`ws.`: 마크다운, 작업 공간), `panels.js`(`jb.`·`wsv.`: 덱의 작업 탭과 `#/jobs`, 작업 공간 보기), `notes.js`(`nt.`·`cl.`·`nf.`: 페이지의 메모·큐·풀, 연결 시트와 그 "자리를 비우면"(`cl.away.`), 알림, 기다리는 세션의 지시 칸 안내(`compose.waiting.`)와 사슬의 말(`compose.chain`)), `overlays.js`(`ov.`: 관제 터미널의 살펴보기 창과 보좌 세션의 답이 돌아온 줄), `tty.js`(이어 가기 줄, `watch`의 읽는 중과 놓은 세션의 줄), `info.js`(`since.`·`acct.`·`meta.`·`cmp.`·`hook.`·`basis.`: 모든 화면이 함께 쓰는 말, [함께 쓰는 말](#함께-쓰는-말)). 화면에 보일 거절 문구 `err.code.<code>`도 그 기능의 묶음에 있고, 여러 경로가 함께 내는 거절은 `server.js`에 있다 |
| `web/js/words.js` · `graphemes.js` | Node와 브라우저가 함께 쓰는 두 모듈: 세션을 말하는 문구(D46, D70), 길이에 비례하는 문자 묶음 분할(D51) |
| `hooks/hooks.json` · `skills/` · `agents/` · `.claude-plugin/` | Claude Code 플러그인 |

의존은 한 방향이다. `core`는 `core`만 가져오고(예외 하나: `digest.js`는 종류의 이름을 화면과 같게 쓰려고 데이터만 내보내는 `web/js/strings/assist.js`를 읽는다) 파일·네트워크·시계를 쓰지 않는다. 시각은 부르는 쪽이 넘긴다. `inferStatus`와 `attentionScore`는 시각을 받지 못하면 예외를 낸다. `store`는 `core`를, `server`는 `store`의 `state`·`desk`·`notes`·`workspace`·`assistlog`와 `core`의 `normalize`·`release`·`northstar`·`pathpolicy`·`flow`·`digest`·`redact`, `assist`의 `locate`·`run`을 가져오고 인덱스는 주입받는다. `assist`는 `store`의 `index`·`state`·`assistlog`·`proc`와 `core`의 `digest`·`redact`를 가져온다. `hooks`는 `store`의 `state`·`paths`와 `core`의 `normalize`·`gate`·`release`·`northstar`를 가져오고, `glance`와 `intake`는 가져오지 않는다. `cli`와 `snapshot`이 이것들과 `demo`를 엮는다. `snapshot`은 UI 디렉터리(`WEB_DIR`)와 세션 id의 앞부분 풀기(`resolveSession`) 때문에 `cli`의 `tower`·`scope`도 가져온다. `cli`의 터미널 표면(정제된 터미널 `watch.js`·`lines.js`, 관제 터미널 `cockpit/`와 화면 `tty/screen.js`, 승인 창 `tty/approve.js`, 상태 줄과 `centaur glance`, `centaur brief`)은 페이지와 같은 문구를 쓰려고 `web/js/i18n.js`를 가져오고, 상태·시각·사람의 글을 말하는 곳은 같은 말을 쓰려고 `web/js/words.js`도 가져온다. 관제 터미널은 이어 가기 줄을 페이지와 같게 적으려고 `web/js/shellquote.js`를, 편집기는 문자 묶음을 같게 세려고 `web/js/graphemes.js`를, doctor는 실행 잠금 줄을 쓰려고 `web/js/strings/assist.js`를 가져온다. 이 모듈들은 문서(DOM) 없이도 읽히고, 언어는 `setLang()`으로 정한다. `web`은 HTTP API만 알고, 스냅샷에서는 페이지에 담긴 데이터만 안다. 런타임 의존성은 없다(D1).

## 읽기

### 무엇을 읽나

설정 루트(`--root`)마다 아래를 읽는다. 형태와 근거 등급은 GROUND-TRUTH §1·§2에 있다.

| 파일 | 무엇 |
|---|---|
| `projects/<encoded-cwd>/<id>.jsonl` | 세션의 트랜스크립트 |
| 세션 폴더의 `subagents/agent-<a>.jsonl`, `subagents/workflows/<run>/agent-<a>.jsonl` | 서브에이전트와 워크플로 서브에이전트의 트랜스크립트 |
| 그 옆의 `agent-<a>.meta.json` | 종류, 설명, 모델, 띄운 호출의 id, 받은 워크트리 |
| `tasks/<id>/<n>.json` | 작업 목록(덱의 작업 탭) |
| `sessions/<pid>.json` | 레지스트리: 프로세스의 생존과 상태 |

워크플로의 실행 기록(`workflows/<run>.json`)과 일지(`subagents/workflows/<run>/journal.jsonl`)는 [작업](#작업)이 읽는다. 백그라운드 작업의 출력 파일은 관제탑의 임시 디렉터리 안에 있을 때 크기만 본다.

상태 디렉터리에서는 훅 텔레메트리(`events/<id>.jsonl`), 사람이 확인한 시점(`sessions/<id>/seen.json`), 상태 줄이 남긴 보고(`sessions/<id>/intake.json`, 살아 있는 세션만 스캔마다 `stat` 한 번)를 읽고, `hook-errors.log`는 시작 뒤로 자랐는지(다른 파일로 바뀌었으면 비지 않았는지. 파일 ID는 [이어 읽기](#인덱스)처럼 온전한 수로)만 본다.

### 원시 필드는 normalize만 읽는다

트랜스크립트 레코드의 필드 이름은 `normalize.js`만 다룬다(D3). `normalize`는 어떤 JSON 값을 받아도 예외를 내지 않고, 세션 모델이 기대하는 타입의 필드만 담은 정규 레코드를 낸다. 모르는 최상위 `type`은 `unknown`으로 내고 세션이 종류별로 센다(드리프트 센서). 도구 호출의 입력(`command`, `file_path` 같은 도구 자신의 인자)은 적힌 그대로 넘기고, `session.js`와 `tools.js`가 어떤 값도 믿지 않고 읽는다. 레지스트리, 서브에이전트 메타, 작업 파일은 트랜스크립트가 아니어서 `index.js`가 읽고, 쓰는 필드만 타입을 확인해 남긴다. 훅이 세션의 첫 프롬프트를 찾을 때도 `normalize`로 읽는다.

### 세션 모델

`session.js`는 정규 레코드를 차례로 접는 append-only 리듀서다. 트랜스크립트를 통째로 들고 있지 않고 요약과 줄 번호만 둔다. 글은 잘라 둔다: 프롬프트와 응답 4,000자, 명령 600자, 이름과 id 200자, 작업 id와 상태 64자. 잘린 글은 끝이 `…`이고, 응답은 잘렸으면 `cut`을 달아 둔다. 이야기는 그 표시를 턴의 보고(`final`, 보고 단계)로 옮긴다. 원본 레코드는 화면이 요청할 때 `Tail`이 기억한 줄의 바이트 위치로 디스크에서 다시 읽는다(한 번에 400줄까지). 레코드 하나를 접다가 예외가 나면 그 레코드만 세고(`recordErrors`) 읽기를 계속한다. 명령줄은 200,000자까지만 해석한다. 그보다 길거나 해석기가 예외를 낸 명령은 검사가 아니고 파일을 바꿨을 수 있는 명령으로 둔다. 셸 명령마다 그 명령을 친 셸(`PowerShell` 도구면 PowerShell)로, 잘리기 전의 글을 해석한 결과를 싣는다: 종류, 결과가 가려지는지, 바꾸는지, 다른 곳인지, 검사가 놓인 줄(`checkLine`, [무엇이 검사인가](#무엇이-검사인가)), 기계 밖으로 보낸 것(`outbound`, [밖으로 나간 것](#밖으로-나간-것)). 다른 모듈은 잘리고 가려진 `cmd`를 다시 해석하지 않는다.

2.1.337의 레코드(GROUND-TRUTH §2)에서는 다음을 둔다: 마지막 응답의 effort(`effort`), 이어진 PR(`prs`, 저장소와 번호마다 처음 본 하나, 최근 64개), 사람의 프롬프트가 모두 `claude -p`의 것인지(`headless`, `-p`가 아닌 사람의 프롬프트가 한 번이라도 오면 끝까지 거짓), 마지막 속도 제한 중단(`rateLimit`: 종류, 상태, 풀리는 시각, 본 시각), 압축마다 시각·`preTokens`·`postTokens`·계기(`compactions`, 최근 512개), 마지막 `/autocompact`의 시각(`autocompactAt`), 파일이 머리를 잃었는지(`headLost`). 모델에 가지 않은 슬래시 명령(이름으로 아는 로컬 명령, `rowSource: "local"`인 래퍼, 뒤에 로컬 출력이나 `system` `local_command`가 오는 것)은 의도도 턴도 아니고 마지막 프롬프트의 시각을 옮기지 않는다.

### 인덱스

`index.js`는 관제탑 메모리에 있는 세션 목록이다. 정제된 터미널과 스냅샷도 같은 인덱스를 저마다 만든다.

- **탐색**: `projects/` 아래의 `.jsonl`. 같은 세션 id의 파일이 두 프로젝트 폴더에 있으면 나중에 쓰인 파일을 읽는다(다른 디렉터리에서 다시 뜬 세션, GROUND-TRUTH §2).
- **보관**: `--days`보다 오래 움직이지 않았고 살아 있는 레지스트리 항목이 없는 세션은 읽지 않고 "보관된 세션"에만 둔다. 열면 읽고, 프로세스가 돌아오거나 파일이 바뀌면 다시 보드에 올린다.
- **주기**: 1초마다 최근 15분 안에 움직였거나, 프로세스가 살아 있거나, 승인 요청이 걸린 세션을 읽는다. 10초마다 디렉터리를 다시 훑는다. 식은 세션은 `stat` 한 번이고 크기나 수정 시각이 바뀌었을 때만 다시 읽는다. 아직 일하던 서브에이전트의 파일도 그렇게 본다. 1초의 틱은 끝난 서브에이전트를 다시 보지 않고(열린 워크플로 실행에 든 것은 본다) 10초의 전체 스캔이 본다. 그래서 끝난 서브에이전트가 다시 이어 쓰면 10초까지 늦게 보인다. 스캔이 도는 동안 스캔을 부르면, 도는 스캔이 그 전에 파일을 읽었을 수 있으므로 그것이 끝난 뒤의 스캔을 받는다. 그동안 부른 쪽은 모두 그 스캔 하나를 함께 기다리고, 그 가운데 하나라도 전체 스캔을 원했으면 전체 스캔이다. 주기의 틱은 다르다: 스캔이 도는 동안 온 틱은 스캔하지 않는다(다음 틱이 곧 온다). 그래서 스캔이 틱보다 느려도 틱이 스캔을 쌓지 않는다. 그 틱이 전체 스캔의 차례였다면 다음에 스캔하는 틱이 전체로 본다.
- **이어 읽기**: `Tail`은 새 바이트만 읽고 끝나지 않은 줄은 다음 읽기로 넘긴다. 파일이 줄어들거나 같은 경로에 다른 파일이 놓이면(장치와 inode가 바뀌면. Claude Code가 옛 트랜스크립트를 `.superseded-<시각>`으로 치우는 것, GROUND-TRUTH §1) 처음부터 다시 읽고 세션 모델을 새로 만든다. 제자리에서 더 크게 다시 쓴 파일과, 지운 파일의 inode를 바로 물려받은 새 파일은 가려내지 못한다. inode를 주지 않는 파일 시스템에서는 줄어든 것만 본다. 파일 ID는 온전한 수로 견준다. NTFS는 64비트 ID의 위 16비트에 그 레코드의 순번(레코드를 비울 때마다 1씩 는다)을 두므로, 순번이 32 이상이면 ID가 2^53 이상이 된다. Node가 수로 주는 ID는 그때 이웃한 ID와 같은 수가 될 수 있다. 그래서 수로 온전히 담기지 않는 ID일 때만 `bigint`로 다시 묻고, 그사이 파일이 사라졌으면 이번에는 읽지 않고 알던 ID를 지킨다. ID가 모든 비트가 1인 파일(ReFS가 128비트 ID를 64비트로 줄이지 못한 것. MS-FSCC 2.1.9는 0과 함께 무시하라고 한다)끼리는 바뀐 것을 가려내지 못한다.
- **한 번 만드는 것**(D68): 시계를 읽지 않는 결과는 입력이 그대로인 동안 한 번 만들어 두고 그대로 쓴다. 세션의 이야기, 정렬한 파일 목록, 서브에이전트들이 한 일, 그 일까지 넣어 셈한 증거, 행의 `since`가 그렇다. 입력이 그대로인지는 열쇠로 본다. 열쇠는 세션 모델과 그 리비전(레코드를 하나 읽을 때마다 오르는 수), 서브에이전트마다의 리비전과 메타이고, `since`의 열쇠에는 기준과 실행마다의 상태·끝난 때가 더 들어간다. 열쇠가 바뀌면 다시 만든다. 상세의 이야기와 파일 목록은 마지막으로 본 32개 세션 모델의 것만 둔다(`STORIES_KEPT`: 관제 터미널 하나가 따라가는 24개와 초점 하나, 그리고 페이지가 여는 세션보다 많게). 이 인덱스의 상세를 읽는 쪽은 셋이다. 페이지는 여는 세션의 것을(그 흐름·작업·작업 공간 경로도) 읽는다. 관제탑의 인덱스를 함께 쓰는 관제 터미널(관제탑을 품은 것과 관제탑에 붙은 것)은 따라가는 세션마다, 그 행이 바뀌거나 `change`가 오거나 자기 트랜스크립트로 일하는 서브에이전트가 있는 동안 10초마다 읽고([보기](#보기)), 겹쳐 보기 창은 포커스한 세션의 것을 읽는다. 스냅샷은 쓰는 세션마다 한 번 읽는다. 타임라인은 이야기를 읽기만 하고 두지 않는다. `watch`는 제 인덱스로 읽는다. 관제 터미널 둘이 서로 다른 세션들을 따라갈 때처럼 그보다 많은 세션을 돌아가며 보면, 볼 때마다 이야기를 다시 만든다. 이야기를 두는 데 드는 메모리는 [VERIFICATION](VERIFICATION.md#a2)에 있다. 모든 행이 쓰는 서브에이전트의 일, 증거, `since`는 세션마다 하나씩 둔다. 상태, 주의 신호, 작업, 데스크의 것은 시계를 읽으므로 볼 때마다 계산한다. 처음부터 다시 읽은 트랜스크립트는 새 세션 모델이라 옛 결과는 쓰지 않는다. `index.builds`가 종류마다 몇 번 만들었는지 세고, 테스트는 시간이 아니라 이 수를 본다.
- **서브에이전트**: 메타의 `toolUseId`로 부모의 `Agent` 호출에 잇는다. 어느 호출에도 이어지지 않는 트랜스크립트(워크플로 서브에이전트)는 그 워크플로 실행 아래에 둔다. 닫는 도구 호출(`SubagentHandback`, `StructuredOutput`)이 성공했거나 마지막 응답이 `end_turn`이면 완료, 2분 안에 기록했으면 실행 중, 그 밖에는 조용함이다. 에이전트 행에는 메타의 `workflowPhase`(단계), 끝나지 않은 동안 마지막 기록 뒤로 지난 시간(`quietMs`), 마지막으로 부른 도구와 그 시각(`lastTool`)이 붙는다.
- **실행 기록과 일지**: 세션 폴더의 `workflows/<run>.json`과 `subagents/workflows/<run>/journal.jsonl`(GROUND-TRUTH §1)은 트랜스크립트가 아니어서 `src/store/jobs.js`가 읽는다. 실행 id는 디렉터리 목록에서만 얻고 트랜스크립트가 말하는 id로 경로를 만들지 않는다. 실행 기록은 크기나 수정 시각이 바뀔 때만 다시 읽고, 링크를 따라가지 않고 FIFO에서 기다리지 않게 열어(`O_NONBLOCK`, `O_NOFOLLOW`) 열린 것이 일반 파일일 때만 읽는다. 일지는 `Tail`로 새 줄만 읽는다. 쓰는 필드만 타입을 확인해 남기고, 읽지 못한 파일과 줄, 모르는 일지 레코드는 드리프트로 센다. 상한: 실행 기록 4 MiB, 일지 32 MiB, 일지 한 줄 1 MiB, 실행 하나의 에이전트 256개와 단계 64개, 세션 하나의 실행 200개.
- **사람의 프롬프트와 데스크**: 새로 읽은 사람의 프롬프트(가장 새것 64개까지)를 데스크가 받으면(`observePrompts`) 넘긴다. 데스크는 사람이 복사해 간 보류 항목이 프롬프트로 돌아왔는지 본다(D35).
- **끝난 승인 요청**: 상세는 사람이 세션을 마지막으로 본 시각(`seenAt`)과 이 세션의 끝난 승인 요청 가운데 마지막 10개(`approvalsDecided`)를 싣는다. 승인 요청은 머리만 싣는다: id, 세션, 도구, 규칙과 그 이유(`why`), 결정(`allow`, `deny`, `withdrawn`, `expired`), 누가 정했나, 요청과 결정의 시각, 결정에 붙은 메모(`note`: 거부라면 사람이 쓴 말, 결정 없이 거둔 요청이라면 관제탑이나 훅이 적은 까닭. 보는 사람이 없어 `gate.whenUnwatched: "pass"`로 비켜선 것은 `passed`), 명령의 앞 200자와 명령의 길이·줄 수. 작업 디렉터리와 명령의 나머지는 싣지 않는다. 피드는 거부와 돌려줌의 까닭을 이 `note`에서 읽는다. 스냅샷은 이 머리에서 사람이 쓴 메모를 빼고 싣는다. 돌려준 요청의 까닭은 사람이 쓴 말이 아니므로 남긴다. 가리는 내보내기에서는 명령의 앞부분과 이유도 마스킹한다. 그래서 사람의 메모와 디렉터리는 이 기계를 떠나지 않는다.
- **열쇠 메타데이터**: 행은 마지막 사람 프롬프트의 권한 모드(`default`가 아니면), 그 시각(턴 도중에 친 메시지도 사람의 프롬프트다. 모델에 가지 않은 로컬 슬래시 명령은 아니다), Claude Code 버전, 진입점, 그리고 라벨을 싣는다. 라벨은 레지스트리가 준 세션 이름이고, 없으면 저장소 이름에 워크트리면 `⑂<이름>`을 붙인 것(`shop-api ⑂refund`, 지금 있는 디렉터리 기준)이다. 북극성은 고정한 것이 없으면 작업을 말하는 첫 사람 프롬프트다(`src/core/northstar.js`: 슬래시 명령, 턴 도중의 조정, "계속"·"ok"·"?" 같은 말은 건너뛰고, 글자나 숫자가 8개 이상인 것. 한글 음절 하나가 한 글자다). 세션의 제목은 붙은 제목(`custom-title`, `ai-title`, `summary`)이고, 없으면 그 규칙이 고르는 첫 프롬프트, 그것도 없으면 첫 프롬프트다(`sessionTitle`). `facts(id)`는 이야기를 만들지 않고 마지막 프롬프트의 시각과 권한 모드(적힌 그대로), 생존, 지금 디렉터리를 답한다.
- **행이 더 싣는 것**: `meta`는 effort(트랜스크립트의 것, 없으면 상태 줄의 것), 상태 줄이 알린 PR(`pr`)과 판(`version`), 워크트리(`{name, branch}`: 상태 줄이 알린 것, 없으면 `.claude/worktrees/<이름>` 디렉터리에서), Claude Code가 쓴 PR 링크(`prs`, 있을 때만)이고, 아는 것이 없으면 `null`이다. `headless`(D63), 마지막 속도 제한 중단(`rateLimit`: 종류, 상태, 풀리는 시각, 본 시각), 마지막으로 본 뒤의 수(`since`, [아래](#마지막으로-본-뒤)), `SessionStart` 텔레메트리가 말한 훅의 판(`hookVersion`), 상태 디렉터리의 `hook-errors.log`가 이 인덱스가 시작한 뒤 자랐는지(`hookErrorsGrew`)도 싣는다. 그 로그는 어느 세션의 오류인지 적지 않으므로 모든 행이 같은 값이고, 값이 바뀌면 모든 행을 바뀐 것으로 알린다. 자랐는지는 그 인덱스가 시작한 때와 견준다. 그래서 페이지와 관제탑을 품은 관제 터미널은 관제탑이 시작한 때부터, 관제탑 없이 도는 관제 터미널과 `watch`는 저마다 시작한 때부터 잰다. 상세는 행과 같은 `since`, 다음 압축까지의 거리(`compaction`), PR 링크(`prs`), 리비전 표시(`rev`)를 싣는다. 화면은 이것들을 [함께 쓰는 말](#함께-쓰는-말)로 말한다.
- **실패**: 한 세션을 읽다 난 오류는 그 세션에 적고 다음 세션으로 넘어간다. 오류가 남은 세션은 나이와 상관없이 30초에 한 번까지 다시 읽고, 읽기가 성공하면 오류를 지운다. 요약을 만들지 못한 세션도 이유를 단 빈 세션으로 목록에 남는다(스트립의 "읽지 못함"). 서브에이전트 하나나 실행 기록 하나를 읽지 못해도 나머지는 읽는다.
- **건강**: `/api/health`와 `doctor`는 같은 값을 쓴다. 루트마다 `projects/`와 레지스트리가 있는지, 세션과 보관 수, 훅 신호가 보인 세션 수, 깨진 줄, 해석하지 못한 레코드, 읽지 못한 세션과 그 이유, 드리프트(모르는 레코드 종류, 그리고 `workflow-record`, `workflow-journal`처럼 읽지 못한 실행 기록과 일지).

### 화면으로

`/api`는 개요, 세션 상세, 서브에이전트 상세, 원본 레코드, 타임라인, 검색, 보관된 세션, 건강, 승인 요청 목록을 JSON으로 낸다. `/api/stream`은 SSE로 바뀐 세션의 id(`change`), 새 승인 요청(`approval`), 관제탑 문의 경보(`alarm`), 메모와 프롬프트 풀의 변화(`notes`, `pool`), 보좌 세션 실행의 시작과 끝(`assist`, [보좌 세션](#보좌-세션)), 15초마다 `tick`을 보낸다.

`GET /api/overview?ids=a,b`는 그 세션들의 줄만 싣는다. 함께 싣는 것은 승인 요청 목록 전체와 보드 전체의 두 수(보관된 세션 수 `archived`, 읽지 못한 세션 수 `errors`)이고, 물은 id를 `only`로 되돌려 준다. 물은 줄이 없으면 그 세션은 보드에서 빠진 것이다. 계정 띠(`account`)와 함대 전체에서 마지막으로 본 뒤에 일어난 일의 합(`fleetSince`)은 `?ids=`로 물어도 함대 전체로 센다. 개요에는 상태별 수가 없다: 머리의 상태별 수는 페이지가 id로 갈아 끼운 줄들에서 센다. id가 없거나 64개를 넘으면 개요 전체다.

**가벼운 상세**(D38). 덱은 상세 전체가 아니라 `GET /api/sessions/<id>/lite`(`src/core/flow.js`의 `liteOf`, 경로는 `src/server/routes/flow.js`)를 읽는다. 상세에서 이야기, 명령, 파일, 의도, 증거의 명령 목록 같은 큰 목록을 빼고 다음을 싣는다. 데모의 60턴 세션에서 상세 전체의 20% 아래다.

- `story.index`: 턴마다 한 줄(`turnIndex`). 번호, 사람의 턴인지와 아니면 무엇이 깨웠는지(`wake`: PR·CI 알림 `ci_review`, 모니터의 사건 `monitor`, 컨테이너 재시작 `restart`, 작업이 끝난 알림 `task_done`, 다른 세션의 메시지 `peer`, 예약된 확인 `schedule`, 그 밖 `other`. GROUND-TRUTH §2), 프롬프트의 앞 300자, 시각, 도구 · 편집 · 오류 수, 바뀐 파일(8개까지), 그 턴에 끝난 검사와 결과(가려진 결과는 가려진 채로), 국면 이름, 보고의 앞 600자, 앞에 압축이 있었는지. 가장 최근 400턴까지 싣고, `?before=n`이 그 앞의 400턴을 준다(`story.more`).
- `story.folds`: 사람이 치지 않은 턴이 이어진 묶음과 종류별 수. `story.last`: 마지막 턴 전체. `story.total`: 턴 수.
- `evidence`: 증거의 상태, 종류별 결과, 마지막 실행, 그 뒤의 편집 수, 종류마다 가장 최근의 실행, 그리고 상태가 기대는 실행(`restsOn`). 결과가 가려진 상태(`unclear`)면 같은 실행을 `unclearRun`으로도 싣는다. 상태가 기대는 실행은 `evidenceFor`가 상태마다 정해 상세의 `evidenceDetail`에도 싣는다([증거 절](#여섯-상태)). 덱의 증거 칸(`deck.js`의 `restsOn`)은 그 실행을 적고 제 규칙을 두지 않는다. 스냅샷의 증거 칸은 `evidenceDetail`을 그대로 쓴다. 덱의 "파이프 없이 다시 검사"는 `unclearRun`을 다시 돌려 달라고 한다.
- `decisions`: 결정 장부(`decisionsOf`). 턴 도중의 조정, 지시와 결과와 보류 이유, 결정 없이 끝난 승인 요청과 그 까닭, 북극성 고정, 질문과 계획 검토, 기계 밖으로 나간 것(`push`, `pr`, [아래](#밖으로-나간-것)). 사람의 프롬프트는 색인의 줄로 대신한다.
- 세션 정보를 위해 트랜스크립트의 크기(`size`)와 세션 레지스트리의 프로세스(`process`: pid, 살아 있는지, 그 확인이 이 세션과 이어지는지).
- 리비전 표시(`rev`). 받은 `rev`를 다음 요청에 `?since=<rev>`로 넘기면, 가장 새 쪽의 줄 가운데 그 리비전 이후에 바뀐 줄만 싣고 넘긴 값을 `story.since`로 되돌려 준다. 이를 위해 경로는 마지막으로 물은 32개 세션의 가장 새 쪽 줄마다, 그 줄이 마지막으로 바뀐 리비전을 적어 둔다. 쓸 수 없는 `rev`(다른 관제탑의 것, 처음부터 다시 읽은 트랜스크립트의 것, 기록을 버린 세션의 것, 그 세션의 기록이 시작되기 전의 것, 지금보다 앞선 것)를 받으면 모든 줄을 싣고 `story.since`를 붙이지 않는다. 페이지가 받은 것을 합치는 법은 아래 "페이지가 다시 읽는 것"에 있다.

다른 턴은 `GET /api/sessions/<id>/turns/<n>`(없는 턴은 404 `turn_unknown`. 이어 간 세션에서 첫 프롬프트 앞의 일은 턴 0이다)으로, 명령 전체는 명령 탭을 열 때 `GET /api/sessions/<id>/commands`로(아래), 서브에이전트와 백그라운드 작업 목록은 에이전트·작업 탭을 열 때 `GET /api/sessions/<id>/agents`로 받는다. 결정 장부에서 사람의 프롬프트는 색인의 줄과 같은 턴 번호를 가리키고 잘린 두 글이 한쪽이 다른 쪽의 앞부분이면 같은 것으로 보아 한 번만 싣는다.

명령 목록은 쪽으로도 받는다. 답은 `{commands, total, older, newer, through}`이고 `through`는 마지막으로 읽은 줄이다. `?limit=`(기본 200, 1–1000)만 주면 가장 새 쪽, `?before=<줄>`을 더하면 그 줄 앞의 쪽, `?after=<줄>`을 더하면 그 줄 뒤의 쪽이다. 한 레코드의 명령은 쪽 사이에 나뉘지 않는다. `?after`의 쪽은 두 가지를 싣는다. 먼저, 기준 줄이나 그 앞에서 시작했지만 기준 줄 뒤에 결과나 백그라운드 알림을 받은 명령. 그다음, 기준 줄 뒤에 새로 시작한 명령. 그래서 가장 새 쪽(`newer` 0)을 가진 페이지가 `after=<through>`로 물으면 새 명령과 그사이 끝난 명령을 함께 받고, id로 합친다. `limit`·`before`·`after`가 정수가 아니거나, `limit`이 1–1000 밖이거나, `before`와 `after`를 함께 주면 400 `bad_page`다. 쪽 없이 물으면 목록 전체다. 스냅샷은 목록 전체로 답한다.

페이지가 다시 읽는 것(`web/js/main.js`). `change`(와 `approval`)가 오면 0.25초 동안 모은 세션의 개요 줄만 `?ids=`로 읽어 id로 갈아 끼우고(`mergeOverview`, 보드의 순서로 다시 정렬한다), 열린 세션이 그 안에 있을 때만 그 가벼운 상세를 다시 읽는다. 마지막 턴이 아닌 고른 턴은 색인에서 그 줄이 바뀌었을 때만 다시 받는다. 읽기는 하나씩, 청한 순서로 간다. 개요 전체와 열린 덱과 건강은 처음, 끊겼다 다시 이었을 때, 사람이 무언가를 바꾼 뒤, 그리고 `tick` 네 번(1분)마다 읽는다. 타임라인은 브리핑이 화면에 있을 때만 그때 함께 읽고, 브리핑으로 돌아올 때 한 번 더 읽는다. `alarm`, `assist`, `notes`, `pool`은 보드를 다시 읽지 않는다. 보드의 어느 줄도 그것을 보여 주지 않기 때문이다. 페이지는 마지막 `assist`를 보좌 세션 카드(레일의 `AssistCard`, 브리핑의 `FleetAssist`)에 `assisted`로 넘기고, `notes`(와 그 `scope`)와 `pool`은 센 수(`news`)로 넘긴다. 메모 카드는 제 세션의 `notes`에만 그 세션의 메모를, 풀(브리핑의 풀, 레일에서 연 풀)은 `pool`마다 `GET /api/pool`을 다시 읽는다. 끊겼다 다시 이으면 `assisted.gap`이 늘고, 실행을 기다리는 카드와 지난 답을 연 카드가 실행 목록을 다시 읽는다. 그 사이에 끝난 실행의 `assist`는 페이지에 오지 않았기 때문이다. 데모의 60턴 세션에서 소식 하나에 드는 것은 그 세션의 개요 줄과 가벼운 상세, 상세 전체의 약 18%다. 스냅샷은 같은 요청을 파일에 실린 데이터로 답한다.

- **가벼운 상세의 바뀐 줄**(`api.js`의 `mergeLite`, D68). 열린 덱을 다시 읽을 때는 가진 가벼운 상세의 `rev`를 `?since=`로 넘긴다. 답이 `story.since`로 그 값을 되돌려 주면 바뀐 줄만 온 것이다: 번호(`n`)가 같은 줄을 갈고 새 줄을 더하고 나머지는 두며, 가장 새 400줄(`LITE_PAGE`)을 지닌다. 되돌려 주지 않은 답(다른 관제탑, 처음부터 다시 읽은 트랜스크립트, 기록을 버린 세션)은 가벼운 상세 전체라 통째로 갈고, 줄 번호가 다시 시작했을 수 있으므로 명령 탭의 목록도 가장 새 쪽부터 다시 읽게 한다(`commandsEpoch`가 오른다).
- **명령 탭의 쪽**(`api.js`의 `commandsReader`와 `mergeCommands`, D68). 세션과 목록의 시작마다 읽는 쪽이 하나이고, 요청은 한 번에 하나다. 처음에 가장 새 쪽(`?limit=200`)을, 그 뒤로 세션의 리비전이 바뀔 때마다 마지막으로 읽은 줄 뒤(`?after=<through>`)를 묻는다. 사람이 청하는 앞 쪽(`?before=<첫 줄>`)도 같은 읽는 쪽을 거치고, 그사이 청한 앞 쪽은 그 뒤에 올 것보다 먼저 읽는다. 온 쪽은 그때 탭이 가진 목록에 합치고, 그사이 리비전이 움직였으면 다음 쪽을 곧바로 묻는다. 뒤 쪽에서는 가진 명령을 id로 갈고 `through` 뒤의 줄만 더한다. 가지지 않은 끝난 명령은 아직 읽지 않은 앞 쪽의 것이라, 그 쪽과 함께 제자리에 온다. 그래서 앞 쪽이 오는 동안 끝난 명령은 그 쪽이 온 뒤에 묻는 뒤 쪽과 함께 온다. 뒤 쪽의 `newer`가 0보다 크면 이어 붙일 수 없으므로 가장 새 쪽을 다시 읽는다. 앞 쪽이 거절되면 그렇다고 말하고 끝내되, 그 전에 와 있던 세션의 변화나 그동안 온 변화는 그대로 묻는다. 앞 쪽을 다 읽지 않은 동안 검증과 실패의 수는 읽은 것 가운데의 수라고 말한다("최근 중"). 탭을 닫거나 목록이 다시 시작되면 그 읽는 쪽은 멈추고, 오던 쪽은 합치지 않는다.
- **스트림과 관제 신호.** 페이지는 스트림이 40초(`STREAM_QUIET_MS`, 관제탑의 15초 틱 둘보다 길게) 동안 아무것도 싣지 않으면 그 스트림을 버리고 다시 잇는다. 관제 신호(`POST /api/presence`, 10초마다)는 10초(`PRESENCE_TIMEOUT_MS`) 안에 답이 없으면 답하지 않는 것으로 보고, 머리의 연결 표시와 오프라인 띠가 같은 판단(`offline`)을 따른다: 스트림은 열려 있는데 답이 없으면 "응답 없음", 스트림을 버렸으면 "연결 끊김"이다. 그래서 스트림을 연 채 멈춘 관제탑을 "실시간"이라 하지 않는다. 어떤 답이든 오면 다시 실시간이다.

페이지는 사람이 이 세션을 마지막으로 본 때를 관제탑의 `seenAt`과 이 브라우저가 덱을 연 때(`localStorage`의 `centaur.looked`, 최근 200개 세션) 가운데 늦은 것으로 잡고, 덱을 여는 동안 고정한다. 그 뒤에 끝난 턴이 "새 소식 n"이고 흐름 목록에 막대가 붙는다. `seenAt`은 사람이 "확인함으로 표시"를 누를 때만 바뀐다. 인덱스는 한 번 훑을 때마다 세션이 보여 줄 것(세션 모델, 레지스트리, 훅 신호, 지시의 상태, 승인 요청, 북극성 같은 것)을 한 줄로 접어 앞의 것과 비교하고, 달라진 세션만 `change`로 알린다. 페이지는 토큰을 헤더에 실어야 하므로 `EventSource` 대신 `fetch` 스트림으로 받고(D8), 끊기면 2.5초 뒤 다시 잇는다. 401이 오면 다시 잇지 않고 화면을 잠근다. 관제탑이 다시 시작해 토큰이 바뀐 것이다. 사람이 `/api`로 무언가를 바꾸면 관제탑은 그 세션을 바로 다시 읽고 알린다.

### 밖으로 나간 것

셸 명령이 기계 밖으로 보낸 것은 `analyzeCommand`의 `outbound`가 `splitCommand`의 argv에서만 읽는다(CLAUDE.md 규칙 11, D67).

- `git push`는 이름 댄 브랜치마다 `{kind: 'push', remote, branch, force}` 하나다. `remote`는 적힌 그대로이되 URL에서 자격 증명이 실릴 수 있는 곳을 뺀다(`withoutCredential`): 스킴 뒤 권한 부분(첫 `/`, `?`, `#` 앞)에서 마지막 `@`까지(사용자와 비밀번호. 비밀번호에 `@`가 들어 있어도 다 빠진다, `https://user:p@ss@host/…`는 `https://host/…`)와 쿼리·프래그먼트(`?…`, `#…`)다. scp 꼴 `git@host:path`는 그대로다. 브랜치는 refspec의 도착지(`refs/heads/`를 뗀 것, `tag v1`은 `refs/tags/v1`)이고, 이름 대지 않았거나(지금 브랜치, `--all`, `--mirror`, `--tags`) 여기서 읽지 않는 꼴(`HEAD`, `@`, 확장)이면 `null`이다. `force`는 git처럼 옵션을 적힌 차례대로 읽고 끝에 남은 것으로 정한다(`pushes`): `-f`, `--force`, `--mirror`가 한 깃발을 켜고 그 뒤의 `--no-force`나 `--no-mirror`가 그것을 끈다. `--force-with-lease`의 리스는 따로 켜지고 그 뒤의 `--no-force-with-lease`가 끈다. 둘 중 하나가 남아 있으면 강제다. refspec의 `+`는 옵션과 상관없이 그 refspec을 강제한다. `--force-if-includes`만으로는 강제가 아니다. 긴 옵션은 git처럼 접두어로도 읽는다.
- `gh pr create`는 `{kind: 'pr_create'}`다. `--web`과 `--dry-run`은 아무것도 보내지 않는다.
- `gh pr merge`는 `{kind: 'pr_merge', number}`다. 번호는 `12`, `#12`, `…/pull/12` 주소에서 읽고, 이름 대지 않았거나 브랜치로 댔으면 `null`이다. `--auto`면 `auto: true`가 붙는다. `--disable-auto`는 아무것도 보내지 않는다.
- 마른 실행, 삭제(`--delete`, `:branch`), 도움말은 아무것도 보내지 않는다.
- 체인, 조건, `$(…)`, `sh -c "…"`, 셸이 파이프나 제 히어독·히어스트링에서 읽는 스크립트, 줄이 정의하고 부르는 함수 안의 것까지 본다. 별칭(`git p`, 셸 별칭, `hub`), 스크립트 파일, `ssh`·`docker` 너머, `echo`로 셸에 넘긴 글, 정의만 하고 부르지 않은 함수는 보지 않는다. 그래서 이것은 본 푸시이지 모든 푸시가 아니다.

결정 장부(`decisionsOf`)는 세션 모델이 명령마다 실은 `outbound`로 줄을 만든다. 돌았고 실패하지 않은 명령만 센다. 푸시는 턴과 원격과 브랜치마다 한 줄이고(`kind: 'push'`, 글은 브랜치), 몇 번이었는지(`n`)와 한 번이라도 강제였는지(`force`)를 단다. PR(`kind: 'pr'`)은 번호마다 Claude Code가 처음 쓴 링크(세션 모델의 `prs`, GROUND-TRUTH §2의 `pr-link`)가 열림(`opened`)이고, 링크가 하나도 없는 세션에서만 `gh pr create`와 MCP 도구 `…__create_pull_request`가 열림이다. 합침(`merged`)은 `gh pr merge`와 MCP 도구 `…__merge_pull_request`이고 늘 센다. `--auto`로 건 병합도 합침으로 센다. 장부의 줄은 `auto`를 싣지 않는다. 결과가 오지 않았거나 오류인 MCP 호출은 세지 않는다. 세션 상세는 PR 링크(`prs`)와, 서브에이전트의 명령 가운데 무언가 보낸 것(`sentByAgents`: 시각, 성공, 거부, `outbound`, `agentId`. 자기 워크트리에서 일한 서브에이전트의 것도)을 싣는다. 상세로 장부를 만드는 세 곳(가벼운 상세, 관제 터미널의 `d`, 스냅샷)은 둘을 같이 넘긴다(D46). 서브에이전트의 명령은 제 트랜스크립트의 줄 번호를 가지므로 메인의 턴에 줄로 잇지 않고 시각으로 그때의 턴에 두며, 어느 서브에이전트인지(`agentId`)를 단다. 같은 턴과 원격과 브랜치의 푸시라도 서브에이전트마다 따로 센다. 화면은 이 줄들을 `web/js/words.js`의 `outboundWords` 하나로 말한다: 푸시는 간 곳(`→ origin`), 강제, 몇 번(`n`이 2 이상일 때), PR은 열림·합침과 번호(`#12`, 알 때).

### 마지막으로 본 뒤

`sinceOf(session, baseline)`(`src/core/flow.js`)는 사람이 마지막으로 본 뒤에 세션에 일어난 일을 수로만 센다(D65). 기준은 `sinceBaseline(seenAt, session)` 하나다: 관제탑의 `seenAt`과 사람이 마지막으로 말한 때(`lastPromptTs`, 턴 도중에 친 메시지 포함) 가운데 늦은 것. 둘 다 없으면 기준이 없고 모든 것을 센다.

- 기준 뒤에 시작한 턴: 사람의 것(`turns.human`)과 깨운 종류별(`turns.auto`의 `ci_review`, `monitor`, `restart`, `task_done`, `peer`, `other`. `schedule`은 `other`로 센다). 이 기준에서 사람의 턴은 늘 0이다. 기준이 사람의 마지막 프롬프트보다 이르지 않기 때문이다. `sinceOf`는 다른 기준도 받으므로 칸은 남아 있다.
- 압축 수(`compactions`).
- 끝난 때가 기준 뒤인 워크플로 실행, 끝난 방식별(`runsEnded`: `completed`, `failed`, `killed`(`stopped` 포함), `lost`).
- 검사 상태 그때와 지금(`checks.before`, `checks.now`). 그때는 기준까지의 명령과 변경으로 `evidenceFor`를 다시 부른 것이다.
- 바뀐 파일 수(`filesChanged`): 기준 뒤에 세션의 프로젝트 변경이 이름 지은 파일. 전체 경로로 세므로 `cd` 뒤에 같은 파일을 고쳐도 하나다. 스크래치 파일과 실패한 편집은 들지 않고, 셸 명령이 낸 변경은 파일을 이름 짓지 않아 세지 않는다.
- 기계 밖으로 나간 것(`outbound`): 푸시는 명령이 보낸 것마다 하나, PR은 [밖으로 나간 것](#밖으로-나간-것)의 장부와 같은 규칙이다. 서브에이전트의 명령이 보낸 것(`extra.sent`)도 센다.
- 기준 뒤에 속도 제한 중단이 있었는지(`rateLimited`, 0이나 1).

이벤트, 변경, 명령은 가장 새것부터 거꾸로 읽고 기준 이전의 것을 만나면 멈춘다. 트랜스크립트는 일어난 순서대로 쓰이기 때문이다([앞뒤](#앞뒤)). 시각이 뒤로 간 레코드가 있으면 일찍 멈출 수 있다. `fleetSince(rows)`는 행마다 제 기준으로 센 수를 더하고, 무엇이든 일어난 세션(수가 0보다 크거나 검사 상태가 바뀐 세션)의 수(`sessions`)를 센다. 인덱스는 행마다 `since`를(기준은 그 세션의 `seenAt`과 마지막 프롬프트, 작업과 증거와 서브에이전트의 일은 그 행의 것), 개요는 `fleetSince`를 싣는다. 화면은 이 수를 `sinceWords` 하나로 말한다([함께 쓰는 말](#함께-쓰는-말)). 페이지의 브리핑은 `fleetSince`가 0이 아닐 때 그것을 부제 자리에서 말한다(D80).

### 함께 쓰는 말

한 사실을 여러 화면이 말하면 `web/js/words.js`의 같은 함수와 `web/js/strings/info.js`의 같은 문자열을 쓴다(D46, D70). `sinceWords`, `accountWords`, `metaWords`, `compactionWords`, `hookErrorsWords`는 좁은 줄이 오래 남길 차례로 `[스타일, 글]` 조각을 내고, 묶음 사이에 구분 조각 `['dim', ' · ']` 하나를 둔다. 할 말이 없으면 `null`이다. `wakeGlyph`, `wakeLabel`, `branchWords`, `jobBasisWord`는 글 하나를 낸다. 수는 "<무엇> {n}"으로 읽는다. 추정의 표시는 말 안에 있다(D70). 한국어의 "(추정)"은 상태 근거의 표시(`wd.inferred`)와 같은 글이라, 줄에서 근거를 읽는 쪽(`test/fixtures/surfaces.js`)은 라벨 전체로 읽는다.

- **`sinceWords(since)`**: 마지막으로 본 뒤의 수([위](#마지막으로-본-뒤)). 차례는 검사 상태의 그때 → 지금(둘 다 알고 다를 때만, 지금의 것은 증거의 색), 사용 한도 멈춤, 끝난 워크플로(그 가운데 실패·잃음·중단), 푸시, PR, 바뀐 파일, 자동 턴(깨운 종류마다 기호와 수, 모르는 종류는 `other`로), 압축이다. 함대의 합(`fleetSince`)은 몇 세션에서인지를 앞에 단다. 사람의 턴은 말하지 않는다(D65). 머리말은 어느 화면이든 `since.h`("마지막으로 본 뒤")다.
- **`accountWords(account, now, { sessionId, head })`**: 계정 띠(D64). 풀릴 시각이 아직 앞인 멈춤이 먼저다. 그것을 본 세션과 세션을 이름 대지 않은 띠(계정 자신의 것)에는 신호의 말(`signalWords`, "사용 한도로 멈춤 · 14:20에 풀림") 그대로, 다른 세션에는 "(추정)"을 단 말(`acct.stop.est`)로 말하고, 이어 걸린 한도(5시간·7일)를 말한다. 그다음 상태 줄이 알린 한도마다 쓴 비율과 초기화 시각(`clockAt`)이다. 비율의 색은 상태 줄과 같다(`rateStyle`: 75%부터 노랑, 90%부터 빨강). 보일 때 이미 시각이 지난 창과 멈춤은 말하지 않는다. 알린 한도가 없으면 "한도 사용률 모름"이다. `head`는 띠가 줄을 시작한다는 뜻이고, 그때 영어는 대문자로 시작하는 `acct.unknown.head`를 쓴다.
- **`metaWords(meta)`**: 행의 `meta`. PR(상태 줄이 알린 것과 그 리뷰 상태, 없으면 트랜스크립트가 링크한 가장 새것), `⑂워크트리`(브랜치는 워크트리 이름을 품지 않을 때만. Claude Code는 브랜치를 `worktree-<이름>`으로 짓는다), effort, Claude Code 판. `meta`가 `null`이거나 아는 것이 없으면 `null`이다.
- **`branchWords(branch)`**: 브랜치를 제 표시와 함께 말하는 곳(관제 터미널의 세션 목록, 덱의 머리)의 말, `⎇ main`. 어느 화면에서든 `⑂`는 워크트리(`metaWords`, 행의 `label`)이고 `⎇`는 브랜치다. 덱의 머리는 이름이 `⑂워크트리`로 끝나면 그 뒤에 브랜치를 표시 없이 둔다(`metaWords`가 워크트리 이름 뒤에 브랜치를 두는 모양). 페이지의 덱 머리(`deck.js`의 `BranchText`)는 `⎇`를 `icons.js`의 `branch` 아이콘(`aria-hidden`)으로 그리고, 글자 `⎇`는 1px로 잘라 칠하지 않은 채 DOM에 둔다. 그래서 글과 복사와 화면 낭독기는 `⎇ <브랜치>`를 읽는다. 많은 글꼴이 `⎇`를 빗금처럼 그리기 때문이다(D72).
- **`compactionWords(compaction)`**: 다음 압축까지의 거리([주의 신호와 정렬](#주의-신호와-정렬) 끝의 `compaction`, D66). "다음 압축까지 {n}k (추정)"(천 토큰 단위. 천 아래면 노란 "곧 압축 (추정)"), 이어 "{t}마다 압축". 천장이나 거리가 없으면 `null`이다. 컨텍스트의 수치 곁에 서고 그것을 대신하지 않는다.
- **`hookErrorsWords(grew)`**: 행의 `hookErrorsGrew`가 참일 때 "⚠ 관제탑이 시작한 뒤 훅 오류 기록이 늘었습니다 · `centaur doctor`". 명령은 번역하지 않는 제 조각이다.
- **`WAKE_GLYPH`, `wakeGlyph(kind)`**: 사람이 치지 않은 턴의 기호. `ci_review` ✓, `monitor` ◎, `restart` ↻, `task_done` ⚙, `peer` ✉, `schedule` ◷, `other`와 모르는 종류 ⟲. 모두 터미널 한 칸이고 이모지로 그려지지 않는다. ⎇는 브랜치의 표시(`branchWords`)라 쓰지 않는다.
- **`wakeLabel(turn)`**: 사람이 치지 않은 턴의 말(`turn.wake.*`). 백그라운드 작업이 깨운 턴은 그 작업이 어떻게 끝났는지로 말한다: 턴·인덱스의 행·박자가 싣는 `status`, 없으면 관제탑이 프롬프트 자리에 쓴 대신 말(`isWakePrompt`), 그것도 없으면 끝남. `failed`는 "실패해"(`task_done.failed`), 끝남도 실패도 아닌 알림(`killed` 같은 것)은 "알림으로"(`task_done.update`)다. 대신 말은 화면에 보이지 않는다. `src/core/story.js`의 `wakeKeyOf`가 같은 규칙으로 키를 내고(`web/js`는 `src/core`를 불러오지 않으므로 규칙이 두 곳에 있다), `foldAuto`가 그 키로 센다.
- **`jobBasisWord(basis)`**: 작업의 근거([작업](#작업)). `notice`와 서브에이전트의 `transcript`는 "대화 기록"(`basis.transcript`)이다. 작업 알림과 세션 자신의 `TaskStop`을 다 덮는 말이고, 툴팁(`basis.transcript.tip`)이 둘을 이름 댄다. `record`·`restart`는 그 출처의 말, `inferred`는 "(추정)", `journal`처럼 읽어서 아는 출처는 그 말 곁에 "(추정)"이다.

화면마다 어디에 보이는지는 이렇다. 묶음은 `words.js`의 `groupsOf`가 구분 조각에서 가른다. 터미널은 자리가 없으면 오른쪽 묶음부터 통째로 빼고(`src/cli/groups.js`의 `fitGroups`), 흐름에서는 묶음째 줄을 바꾼다(`wrapGroups`). 페이지의 브리핑은 묶음마다 요소 하나를 두고, 한 줄 높이의 줄에서 넘친 묶음이 보이지 않는 둘째 줄로 가게 해(`styles.css`의 `.brief-since`: `flex-wrap`과 한 줄 높이, `overflow: hidden`) 같은 일을 CSS로 한다. 첫 묶음 하나가 줄보다 넓을 때만 말줄임표로 줄인다. 색은 `words.js`의 표 몇 개가 정한다(D78). `STATE_STYLE`은 상태의 스타일이다(값과 까닭은 D78). 한 줄 꼴은 dj-assets의 `tower_check`(`state-terminal-words`)가 읽으므로 그대로 둔다. 상태 기호(`STATE_GLYPH`)를 든 조각은 그 상태의 스타일로만 칠하고, 내 차례를 말하는 다른 조각(보고, 턴 아래 구분선, 함대의 "보고", 흐름 창의 새 턴과 보고, 보좌 세션의 답, 관제 터미널의 자리 비움 요약)도 `STATE_STYLE.your_turn`을 쓴다. `TAG_STYLES`는 여러 세션을 따라가는 watch와 관제 터미널의 줄 앞 꼬리표 색이고, 신호의 등급 색(`SIGNAL_STYLE`)과 컨텍스트 수치의 색(`CONTEXT_STYLE`)도 같은 파일에 있다. `test/unit/colours.test.js`가 상태 → 스타일, 꼬리표와 1단계가 상태와 경보의 색을 갖지 않음, 기호를 든 조각의 색, 작업 표시줄의 상태를 표로 본다. 페이지는 조각의 스타일을 클래스(`is-dim`, `is-red` …)로 그린다(`rack.js`의 `Pieces`). 상태가 없는 터미널 색(청록)은 상태의 잉크를 빌리지 않고 먹 그대로다. 지금 페이지가 그리는 조각에는 상태 스타일도 청록도 없다.

| 말 | `watch` | 관제 터미널 | 상태 줄 · `centaur glance` | 페이지 |
|---|---|---|---|---|
| `sinceWords` | 세션을 처음 보는 회차에 찍은 줄들 아래 | 첫 회차의 흐름 머리(`fleetSince`), 포커스를 옮긴 다시 보기 아래 | — | 스트립의 "+n"과 그 제목, 덱의 탭 곁, 브리핑의 부제 자리(`fleetSince`, 0이 아닐 때) |
| `accountWords` | — | 첫 회차의 흐름 머리, 멈춤이 시작되거나 옮겨질 때 다시 | 상태 줄의 둘째 줄(이 세션의 것), `glance`의 머리 다음 줄(계정의 것) | 페이지의 머리(계정의 것) |
| `metaWords` | `hello` 아래(머리는 그 줄이 말한 워크트리 폴더와 브랜치를 빼고 말한다) | 같은 줄 | 상태 줄의 PR과 워크트리 조각 | 덱의 머리(이름이 워크트리를 이미 말하면 그 묶음은 빼고, 메타가 말하지 않는 브랜치를 더한다) |
| `branchWords` | — | 세션 목록(`s`) | — | 덱의 머리(이름이 `⑂워크트리`로 끝나지 않을 때) |
| `compactionWords` | 맨 아래 줄의 컨텍스트 곁 | C 행의 컨텍스트 곁(`footer.js`의 `besideContext`) | — | 컨텍스트 칩에 첫 묶음, 세션 정보에 전체 |
| `hookErrorsWords` | — | 흐름 머리, 늘기 시작할 때 한 번 | — | 브리핑의 알림 |
| `wakeGlyph` | 깨운 턴의 줄(`▍⚙ …`, 한 줄로 접힌 턴 `⚙ …`), `sinceWords`의 자동 턴 | 같은 줄, 흐름 창(`h`)의 자동 턴 | — | 흐름 목록의 자동 턴(`flow.js`의 `kindIcon`) |
| `wakeLabel` | 깨운 턴의 줄과 접힌 턴의 줄, 기호 뒤 | 같은 줄, 흐름 창(`h`)의 자동 턴 | — | 흐름 목록의 자동 턴, 턴 창의 머리(대신 말 대신) |
| `jobBasisWord` | — | 작업 창(`g`) | — | 에이전트·작업 탭, `#/jobs` |

관제탑 없이 도는 관제 터미널과 `watch`의 `hookErrorsGrew`는 저 자신이 시작한 뒤의 것이다([인덱스](#인덱스)).

### 페이지의 배치

창 너비가 배치를 정한다(`main.js`: 1600px 이상 `xl`, 1200–1599 `l`, 981–1199 `m`, 그보다 좁으면 `s`). 사람이 보는 모습과 키는 [GUIDE](GUIDE.md#화면-읽는-법)에 있다. 여기는 어느 모듈이 무엇을 정하는지다.

- **이름 하나**(D70): 스트립, 덱의 머리, 브리핑의 대기열과 건강 목록, `#/jobs`, 승인 독, 활동 줄, 풀의 고르기와 "보낸 곳", 데스크톱 알림이 모두 `rack.js`의 `nameOf`(`SessionName`, 글로는 `nameText`)로 세션을 부른다: 행의 `label`, 그리고 그 이름이 품지 않을 때만 프로젝트. 관제탑의 타임라인 줄은 `label`을 싣지 않으므로 활동 줄은 보드의 행에서 id로 찾는다. `label`이 없는 행(옛 스냅샷, 함대 작업 경로)은 이름, 브랜치, 프로젝트 차례로 부른다.
- **스트립**: 상태 기호(`STATE_GLYPH`의 ⚑ ● ◆ ○)를 구역의 색으로 그리고, 머리의 구역별 수도 그 기호를 쓴다. `xl` · `l` · `m`에서는 이름(과 프로젝트)과 표식이 한 줄, 지금 줄과 나이가 한 줄이다(D79). 나이(`.strip-time`)는 마크업에 두 번 있고 CSS가 하나만 보인다. 이 세 꼴에서는 지금 줄의 줄(`.strip-nowline`, 그리드 칸 `now`의 flex 줄)에서 지금 줄(`.strip-now`, `flex: 1 1 auto; min-width: 0`, 한 줄에 말줄임표) 뒤 8px에 제 폭으로(`flex: none`, 지금 줄과 같은 글씨) 서고, 줄의 오른쪽 가장자리는 10px이다. 지금 줄이 비어 있어도(첫 도구나 말 전의 일하는 세션) 나이가 그 줄의 줄 상자를 준다. 그보다 좁은 꼴에서는 곁 칸의 나이가 보이고, 가장 넓은 꼬리표의 폭(한국어는 두 자리와 두 음절 `calc(2ch + 2em)`, "10시간". 영어는 두 자리와 한 글자 `calc(2ch + 1em)`, "59m")을 `min-width`로 미리 갖는다(오른쪽 맞춤). 그래서 시계는 꼬리표의 글자와, 981px부터는 지금 줄의 말줄임 자리만 바꾸고, 이름의 자리와 스트립의 높이는 바꾸지 않는다. `xl`과 `l`에서는 세션 제목이 그 아래이고 덱을 연 동안 감춘다(CSS만으로). `m`에서는 제목이 물러난다. 랙은 `xl`에서 `clamp(340px, 22vw, 460px)`로 자라고, `l`에서 280px(레일이 붙어도), `m`에서 240px이다. 이름(`.strip-call > b`)은 줄 끝에서 끊어 두 줄까지 쓰고(`word-break: break-all`, `-webkit-line-clamp: 2`) 그 뒤에 말줄임표다. 곁 칸(표식)은 이름의 첫 줄에 붙는다(`align-self: start`). `l`과 `m`에서 연료 막대는 곁을 떠난다: `.fuel`은 상자를 내지 않고(`display: contents`) 그 막대(`.fuel-bar`)가 스트립에 붙은 3px 선으로 아래 가장자리에 놓이며(`position: absolute`, 탭 뒤에서 오른쪽 끝까지, 선택 테두리 안), 70%부터의 숫자는 `l`에서 곁의 표식 곁에 남는다. `s`의 호출부호 칸은 `minmax(118px, 24%)`이다. 560px 이하는 제목 대신 이름과 지금 줄이고, 곁 칸(`minmax(58px, auto)`)은 두 줄에 걸쳐 시각과 표식만 둔다. 연료 막대와 `+n`(`.is-since`), `✎n`(`.is-directive`)은 물러나고, 랙 아래 표식 줄(`Legend`)도 ✎ 항목(`.legend-directive`)을 뺀다. 머리의 구역별 수(`main.js`의 `tally`)는 `l`과 `m`에서 구역 이름을 `.sr`로 옮기고 `title`에 둔다. 980px 이하에서는 머리에 없다(`.tally`가 `display: none`). "+n"(`SinceFlag`)은 마지막으로 본 뒤의 자동 턴, 끝난 워크플로, 푸시, PR, 압축, 사용 한도 멈춤을 센다(`sinceCount`). 바뀐 파일과 검사는 세지 않고 제목의 말에만 있다.
- **머리의 계정 띠**: 머리가 남긴 자리만 쓰고, 넘치면 오른쪽 묶음부터 통째로 덜어 낸다(D70). 띠는 한 줄 높이이고 묶음마다 제 flex 항목이라(`main.js`의 `bandGroups`, 묶음마다 앞의 ` · `를 품는다) 들지 않는 묶음은 보이지 않는 둘째 줄로 간다. 첫 묶음도 들지 않으면 아무것도 그리지 않는다. 띠 전체가 제목에 있다. 경고하는 띠(멈춤, 75% 이상의 한도: 노랑이나 빨강)는 1600px 아래에서 머리 밑의 제 줄을 받는다(`bandRow`). 1600px 이상에서는 같은 줄에 서되 경고까지의 말(`.band-kept`)은 통째로 지키고 나머지가 묶음째 물러난다. `.band-kept`는 그 앞의 틈을 제 안에 두어 띠가 그 틈과 말을 합친 폭보다 좁아지지 않는다. 띠는 제 칩이라 그 말이 줄을 시작한다(`head: true`). 아무것도 경고하지 않는 띠는 0px까지 줄 수 있다.
- **덱의 머리와 칩**(`deck.js`): 머리는 이름 곁에 `metaWords`를 둔다(`deckHead`). 980px보다 넓은 창에서 사실 줄(`.deck-meta`)은 한 줄이고 넘치면 끝부터 잘리므로, 느슨한 권한 모드(`LOOSE_MODES`: `acceptEdits`, `bypassPermissions`)의 빨간 표지는 그 줄의 첫 자식이다. 다른 모드는 진입점 뒤에 남는다. 칩은 숫자와 판정을 자르지 않는다. 칩 줄(`.meta-strip`)이 접히고, 말인 것(검증 칩의 검사 설명과 기대는 실행, 할 일의 지금 항목)이 말줄임표로 먼저 물러난다. 검증 칩은 이름과 판정만큼은 늘 넓다(`min-width: min-content`). 비용 칩은 그 값을 어디서 쟀는지 말한다(`costOf`): 상태 줄이 지금 세는 값(행의 `cost.live`), 트랜스크립트가 적은 그때의 값, 상태 줄이 마지막으로 알린 값의 차례다. 닫힌 작성란은 1600px 아래와, 1600px 이상에서 레일이 붙어 있을 때 칩 줄 끝의 연필과 `n` 키("✎ n")이다(`.app.w-xl .layout.has-rail`). 그 너비의 덱이 1366px의 덱과 비슷하게 좁기 때문이다. 탭 곁의 `sinceWords`는 제 줄을 차지하지 않는다. 첫 화면의 높이를 흐름에 남기기 위해서다.
- **끝난 턴의 보고는 한 번**(D72): 덱에서 보고의 말은 흐름 탭의 턴 창에만 있다. 턴 창은 마지막 턴을 열고 보고를 국면보다 먼저, 18줄까지 보인다. `deck.js`의 `reportTurn(d)`는 마지막 턴이 보고로 끝났고 세션이 내 차례나 쉬는 중일 때 그 턴이다. 그때 `statusRef(d, line)`(`{turn, named, beside}`)은 상태 줄이 그 턴을 가리키게 한다. 상태 줄의 글이 세션이 마지막으로 한 말이면(`rack.js`의 `stripNow`가 붙이는 `said`) 그 말 대신 가리키고(`beside: false`), 신호(검사 실패, 변경 없는 검사 실패, 사용 한도, 컨텍스트)를 말하면 신호의 글을 두고 그 뒤에 ` · `를 넣어 가리킨다(`beside: true`). 일하거나 기다리는 세션의 명령·질문에는 끝난 턴이 없어 가리킬 턴이 없다. 상태 줄의 꼬리표가 이미 "보고"이면(`report`) `턴 2`, 다른 꼬리표 뒤에는 `보고 턴 60`이다. 그 턴은 단추이고(`title`은 "전체 보기") 흐름 탭을 열어 그 턴을 고르고(`goTo`, 그 턴을 품은 접힘을 연다. 사람 턴만 보기가 그 턴을 숨기면 거르개를 끈다), 보고를 18줄로 자르지 않고(`reportWhole`) 화면에 들여와 포커스를 준다. 보고 구역(`section.report`)은 `role=region`이고 이름은 보고의 꼬리표(`report.label`, "AI의 보고")라서, 포커스가 오면 화면 낭독기가 그 이름으로 읽는다. 북극성 곁(`LatestCard`)은 일하거나 기다리는 세션에만 마지막 턴의 국면 제목(`LatestPhases`)을 두고, 끝난 세션에는 아무것도 두지 않아 북극성이 줄을 다 쓴다. "확인함으로 표시"는 머리의 `deck-actions`에만 있다. 머리의 단추들은 자리보다 넓으면 자기 칸 안에서 줄을 바꾸고 제목을 덮지 않는다. 셸 메뉴의 항목은 짧은 이름(`pg.shell.short.*`: `PS 7`, `PS 5.1`)이고 온전한 이름(`pg.shell.*`)은 메뉴와 항목의 `title`이다. 1024px에서 메뉴가 6em까지 줄어도 셸을 가르는 부분이 보인다.
- **흐름 탭**: 자동 턴은 `wakeGlyph`의 기호와 `wakeLabel`의 말이다. 접힌 줄은 번호 칸에 ⟲를 한 번 그리고, 깨운 종류마다의 수를 많은 것부터 셋까지 말한다(`foldAuto`의 `byKind`: "작업 실패 2 · 메시지 1"). 실패한 작업의 턴을 끝난 작업으로 세지 않는다. 긴 세션은 사람에게 새로운 첫 줄, 없으면 고른 턴(마지막 턴)에서 열린다. 목록은 창의 아래 끝에서 끝나고 그 줄을 가운데에 둔다(목록만 스크롤하고 페이지는 움직이지 않는다). 결정 장부는 최신부터이고(토글로 옛 차례), 사이에 결정이 없는 압축이 이어지면 "압축 ×n, from–to" 한 줄로 접는다.
- **작업**(`jobs.js`): 근거는 `jobBasisWord`로 말한다. `#/jobs`에서는 세션마다 볼 것(실행 중, 실패, 알 수 없음, 잃음, 멈춤)을 한 줄씩 먼저 두고, 끝난 것은 무엇인지로 묶어("끝남 9: e2e 실행 ×8 (모두 0) · 모니터 1 · export-review") 한 줄로 접는다.
- **타임라인의 이름 칸, 근거 표지, 작은 단추**: 레인과 축은 `.lanes`의 서브그리드라 이름 칸 하나를 나눠 쓴다. 칸은 가장 긴 이름만큼(`fit-content(34%)`, 560px 이하는 84px)이다. 작업 화면의 근거 표지(`.job-basis`)는 제 상자(`inline-block`)라, 칸이 좁으면 상자 안에서 줄을 바꾸고 옆 칸을 덮지 않는다. 덱과 브리핑의 작은 단추(`button.linkish`, 칩의 이름 `gauge-key`, 흐름 탭의 거르개)는 24px 이상이고, 그 줄의 높이는 그대로다: `linkish`는 음의 바깥 여백으로, 거르개는 안쪽 여백을 1px 늘린 만큼 바깥 여백을 1px 줄여서(24.75px). 거르개는 도구 줄의 위아래 가장자리에서 1px 떨어져, 눌린 거르개의 테두리가 목록의 윗줄에 닿지 않는다.
- **브리핑**(D80): 부제 자리는 `briefSub(overview, calm)`이 정한다. 함대의 since가 있으면 머리말과 그 묶음(`SinceLine`, 제목에 전체), 없으면 고정 부제다. 줄의 높이는 부제와 같다(1.5em). 그 아래 떠날 때의 줄은 `awayWhy({sessions, health, notice, live})`가 정한다: `headless`(일하거나 기다리는 헤드리스 행, 건강의 `gate.enabled`와 `gate.whenUnwatched: "ask"`) 아니면 `notify`(나를 기다리는 행, `notify.js`의 `notifyState()`가 꺼져 있고 권한이 `default`, 이 브라우저에서 줄을 닫지 않음(`notifyLineClosed()`), 스냅샷이 아님) 아니면 없음. `notify` 줄의 [알림 켜기]가 `setNotify(true)`를 부르고(권한 요청은 그 클릭에서), [닫기]가 `closeNotifyLine()`으로 `centaur.notify.line`을 남긴다(저장이 막혀도 그 화면에서는 닫힌다). `hookErrorsWords`를 알림에 한 번 둔다. 빈 프롬프트 풀은 한 줄로 접는다.
- **키 시트**(`main.js`의 `KeySheet`): 키 목록 아래 `rack.js`의 `ReadGuide`가 화면 읽는 법을 둔다. 구역의 기호는 그 상태의 잉크(`--state-ink`), 표식은 랙의 범례와 같은 그림(⊘은 `icons.js`의 `unchecked`. ✎ 곁에는 560px 이하에서 덱의 지시 칸에 있다는 말), `+n`은 스트립의 표(`.flag.is-since`), 이름 앞의 점은 스트립의 점과 한 규칙(`.read-dot`), 컨텍스트의 선은 3px 선(`.read-line`), 자동 턴의 기호는 `WAKE_GLYPH`마다 흐름 탭이 그 턴에 다는 말(`turn.wake.<kind>`)이다. 근거의 말은 덱의 근거 꼬리표와 같은 tip(`basis.<basis>.tip`), 터미널의 색은 `STATE_STYLE`의 조각과 굵지 않은 노랑(살펴볼 것)을 `Pieces`로 그린 것이다.
- **잠긴 화면**(`main.js`): 거절된 링크의 문구(`auth.claim.*`) 아래 `format.js`의 `lockedKeys({restarted, claim})`가 고른 줄들을 둔다: `err.locked`(이 화면이 전에 보드를 읽었으면 `err.restarted`: 이 화면의 토큰이 더 이상 통하지 않는다, 관제탑이 다시 시작했거나 토큰을 바꿨다. 페이지는 어느 쪽인지 모른다), 거절된 링크의 문구가 새 링크의 길을 말하지 않았을 때만 `err.locked.new`, 그리고 `err.locked.how`.
- **탭**(`main.js`, `favicon.js`, D82): 제목은 개요의 행 가운데 상태가 `needs_you`인 것의 수를 `(n) Centaur Tower`로 센다(잠긴 페이지는 세지 않는다). 그 수가 0이 아닌 동안 `showFavicon`이 `link[rel="icon"]`의 href를 `faviconHref(n)`(관제탑 아이콘에 깃발 배지를 더한 data: URI)으로 바꾸고, 0이면 `index.html`이 링크한 그림과 같은 글로 돌려놓는다. 이미 그 그림이면 건드리지 않는다. 스냅샷에서는 바꾸지 않는다. `favicon.js`는 브라우저 API를 함수 안에서만 읽는다(`test/unit`이 Node에서 읽는다).
- **테마와 대비**(D77): 색은 `styles.css`의 토큰 블록 셋(밝음, 시스템 어둠, 고른 어둠)이 정하고, 바로 뒤에 링크한 `dj/theme.css`(dj 테마의 다리)가 같은 블록에서 같은 이름의 값만 덮는다. 정보를 싣는 작은 글은 `--pencil`, `--faint`는 꾸밈이나 종이·안쪽 바탕의 글에만 쓴다. 공유하는 말의 빨강·노랑·초록은 저마다의 `-ink` 토큰이고, 머리의 구역 기호도 `-ink` 토큰이다. 호박색·회색 탭의 기호는 `--tab-ink-strong`이다. `test/unit/l7-contrast.test.js`가 `styles.css`만의 팔레트와 테마를 덧씌운 팔레트에서 대비를 계산한다(어둠 블록이 모든 `:root`를 이기고, 같은 블록끼리는 뒤 시트가 이긴다). 강제 색(Windows 고대비)에서 브라우저는 바탕을 모두 Canvas로 칠하고 그라디언트를 버리므로, 색 바탕으로만 그린 표시(브리핑 레인의 막대·프롬프트·오류 표시, 연료 막대)는 `@media (forced-colors: active)`에서 속성에 직접 시스템 색으로 그린다.
- **모달 시트**(`web/js/modal.js`의 `useModal`): 키 시트, 세션 정보, 연결 창, 원본 레코드 서랍이 키보드를 한 방법으로 붙든다. 열린 동안 Tab과 Shift+Tab은 시트 안을 돌고, Esc는 캡처 단계에서 시트를 닫으며(페이지의 Esc가 함께 돌지 않는다), 닫으면 포커스가 연 컨트롤로 돌아간다. 덱 머리의 세션 id를 누르면 복사했는지를, 클립보드를 쓸 수 없는 곳(다른 호스트의 http, 터널)에서는 복사하지 못했다는 것을 화면 낭독기가 읽는 상태(`role="status"`, `role="alert"`)로 말한다. 움직임을 줄이라는 설정(`prefers-reduced-motion`)에서는 작업 중 스트립의 기호가 돌지 않는다.
- **세션 얼굴**(D83): 스위치는 키 시트의 끝(`main.js`의 `KeySheet`, `localStorage`의 `centaur.faces`)이고 스냅샷에는 없다. 켜면 `main.js`가 `import('./faces.js')`로 모듈을 부른다. 줄 머리가 아닌 자리의 동적 import라 스냅샷의 번들러가 따라가지 않는다. `faces.js`는 키트의 `cast.js`를 가져오고 `cast/cast.json`을 받아 `faceMaker`를 돌려준다. 어느 것이 오지 않아도 null이고, 페이지는 얼굴 없이 그린다. `faces.of(row, alarm, state)`는 세션 id마다 갈래를 기억하고, 읽는 칸(이름, 제목, 북극성, 브랜치, 프로젝트, 바뀐 파일 · 에이전트 · 할 일의 수)이 바뀔 때만 `classify`를 다시 부른다. 키트가 기본으로 떨어지면 앞서 말이나 모양으로 읽은 갈래를 지키고(그 기억은 열린 페이지 안에만 있다), 표지는 곧바로 따른다. 캐릭터는 갈래의 `cast`에서 키트가 가진 첫째다. 표정은 `alarm`이면 경보, 아니면 `state`(주지 않으면 행의 상태)다. 키트의 자료나 규칙이 그리는 중에 실패해도 null이다. `rack.js`의 `Face`가 `<img>` 하나(`loading="lazy"`, `alt=""`, `data-motion="off"`, `title`은 갈래와 "(추정)")를 그린다. 자리는 그림이 아니라 스위치가 정한다. 켜면 `main.js`는 키트가 오는 동안 그림을 내지 않는 `faces`(`FACES_COMING`)를 넘기고, `Face`는 그림이 없는 자리를 빈 `<i aria-hidden="true">`로 그린다. 그래서 스트립의 칸과 덱 머리의 22px는 처음 그릴 때부터 있고, 그림이 와도 아무것도 움직이지 않는다. 받지 못한 그림(`onError`)도 그 자리를 빈 채로 남기고 브라우저의 깨진 그림을 그리지 않는다. 키트가 오지 않으면(`loadFaces`가 null) `faces`가 null이 되어 자리를 거둔다. 그림은 `loading="lazy"`라 `display: none`인 얼굴(1920px 아래나 덱을 연 동안의 스트립, 980px 이하의 덱 머리)의 그림은 받지 않는다. 스트립에서는 `.strip-call` 다음의 형제이고, 자리가 있는 스트립에는 `has-face`가 붙는다. 제목이 비었거나 공백뿐인 행(`/\S/`가 맞지 않는 `title`)은 얼굴도 `has-face`도 받지 않는다: 그 제목 줄은 안쪽 여백(6px)만 남아 22px 얼굴을 담을 높이가 없다(그렸다면 스트립 밖으로 나온다). 1920px 이상의 `.app.w-xl`에서 덱이 열려 있지 않으면(`.layout:not(.has-selection)`) 그 스트립의 그리드가 이름 첫머리 아래에 32px의 칸을 연다(`"tab call call side" "tab now now now" "tab face intent intent"`). 이름의 줄과 지금 줄의 줄(`.strip-nowline`, 끝의 나이까지)은 그 칸을 가로지르고, 얼굴은 그 칸의 영역을 담는 블록으로 삼은 절대 위치라 어느 줄의 높이도 정하지 않는다. 제목 줄은 그만큼 오른쪽에서 시작한다. 덱에서는 `.deck-meta`의 첫 자식(느슨한 권한 모드의 표지가 있으면 그 다음)이고, 사실 줄이 한 줄로 서는 `.app.w-xl` · `w-l` · `w-m`에서만 보인다. 덱은 보드의 행(없으면 상세)으로 갈래를 읽어 스트립과 같은 얼굴을 받고, 표정은 덱의 상태 줄(`d.status.state`, `stripNow(d)`의 `alarm`)을 따른다. 스트립의 문턱은 `test/measure/rack-widths.mjs --faces`가 얼굴을 끈 랙과 켠 랙을 같은 폭에서 견주어 정했다. `test/e2e/faces.test.js`가 29–40자 이름으로 스트립의 높이와 이름 · 프로젝트 · 지금 줄의 폭을, 1024 · 1366 · 1920px에서 덱 머리의 높이를 얼굴을 그린 채와 치운 채로 견주고, 덱의 레코드가 행과 다른 상태를 말할 때 덱의 얼굴이 덱의 것을 따르는지, 제목이 공백뿐인 스트립에 얼굴이 없는지 본다. 키트의 자료를 붙든 채 연 보드와 덱, 다시 켠 스위치에서 그림이 올 때 스트립과 덱 머리의 글이 움직이지 않는지, 그림을 404로 받으면 깨진 그림 없이 22px 자리가 남는지, 키트를 받지 못하면 자리를 거두는지, 1440px 보드와 900px에서 그림을 받지 않고 1440px 덱은 제 그림만 받는지, 느슨한 권한 모드의 표지가 981 · 1024 · 1366px(ko · en, 얼굴을 켜고 끈 채)에서 사실 줄 안에 온전한지도 본다.

## 압축 (P2)

| 단계 | 단위 | 경계 | 한 번에 보이는 것 |
|---|---|---|---|
| 함대 | 세션 | 트랜스크립트 파일 | 랙의 구역마다 스트립 7개, 나머지는 "n개 더 보기"로 접는다. 쉬는 중 구역은 접혀 있다 |
| 세션 | 턴 | 사람의 프롬프트, 또는 사람이 시작하지 않은 턴을 여는 레코드(백그라운드 작업의 알림, 원격 알림(CI, 리뷰), `Monitor`의 사건, 컨테이너 재시작, 다른 세션의 메시지, 예약된 확인). 이어 간 세션에서 첫 프롬프트 앞의 일은 턴 0이다 | 마지막 턴만 펼친다 |
| 턴 | 국면 | AI가 도구를 쓰기 직전에 한 말, 진행 중으로 바뀐 작업 항목, 턴 도중에 사람이 넣은 메시지(중간 지시), 컨텍스트 압축, 턴을 끝냈다가 이어진 보고 | 8개를 넘으면 앞 3개와 뒤 4개, 가운데는 접는다 |
| 국면 | 스텝 | 같은 종류의 도구 호출이 이어지는 구간 | 칩 한 줄. 라벨 4개, 호출 40개까지 |
| 스텝 | 레코드 | 원본 한 줄 | 요청할 때 디스크에서 다시 읽는다 |

국면 제목은 모델을 부르지 않고 세션이 이미 한 말로 짓는다(D5). 정제된 터미널은 같은 이야기를 국면 단위로 흘린다([정제된 터미널](#정제된-터미널)).

## 상태 추론

상태는 넷이다: 나를 기다림 · 작업 중 · 내 차례 · 쉬는 중(`needs_you`, `working`, `your_turn`, `idle`). 상태마다 이유와 근거가 붙는다. 근거는 **관측**(레지스트리, 훅, 대기 중인 질문처럼 직접 본 것)과 **추론**(트랜스크립트의 꼬리와 경과 시간)이다(D4, P1, P4). 아래에서 이유는 화면의 말 뒤에 `status.js`와 `i18n.js`(`reason.<코드>`)의 코드를 붙인다.

### 생존

"프로세스가 사라졌다"는 둘 중 하나다: 마지막 레코드 뒤에 `SessionEnd` 훅이 왔다, 또는 생존을 확인할 수 있는 설정 루트에 그 세션의 살아 있는 레지스트리 항목이 없다. 레지스트리 항목(GROUND-TRUTH §1)은 이렇게 읽는다.

- pid가 신호 0에 답하면(권한 거부도 답으로 본다) 살아 있다.
- 리눅스에서 항목에 `procStart`가 있으면 `/proc/<pid>/stat`의 시작 시각과 맞대 본다. 다르면 pid가 재사용된 것이라 죽은 것으로 본다.
- 맞대 볼 수 없으면(`/proc`가 없는 Windows와 macOS, `procStart`가 없는 항목) 답하는 pid를 세션에 묶지 못하므로 그 항목이 말하는 상태는 추론이다. 항목의 `startedAt`이 기계가 부팅한 때보다 1분 넘게 이르면 죽은 것으로 본다.
- 항목의 `pidDomain`이 이 프로세스와 다른 pid 네임스페이스를 가리키면 확인할 수 없다. `/proc`가 없는 곳에서는 리눅스에서 쓰인 항목이 모두 그렇다. 그 항목으로는 아무것도 단정하지 않고, 그런 항목이 있는 루트에서는 "항목 없음"도 죽었다는 뜻이 되지 않는다.
- 같은 세션 id의 항목이 여럿이면 확인된 생존, 확인되지 않은 생존, 알 수 없음, 죽음 순으로 고르고, 같으면 나중에 시작한 것을 고른다.

### 순서

위에서부터 처음 맞는 줄이 상태를 정한다.

| # | 조건 | 상태 · 이유 | 근거 |
|---|---|---|---|
| 1 | 답을 기다리는 `AskUserQuestion`·`ExitPlanMode` 호출이 있고, 프로세스가 사라졌다 | 쉬는 중 · 중단됨(`interrupted`) | 관측 |
| | … 살아 있는 레지스트리 항목 없이 6시간이 지났다 | 쉬는 중 · 멈춤(`abandoned`) | 추론 |
| | … 그 밖 | 나를 기다림 · 질문(`question`) / 계획 검토(`plan`) | 관측. 6시간이 지나 레지스트리만 살아 있다고 말하면 그 항목의 근거 |
| 2 | 데스크에 대기 중인 승인 요청이 있다 | 나를 기다림 · 승인 대기(`approval`) | 관측 |
| 3 | 살아 있는 레지스트리 항목이 `waiting` | 나를 기다림 · 권한 요청(`permission`, 훅이 연 프롬프트가 있으면) / 입력 대기(`waiting`) | 관측 / 항목의 근거 |
| | 항목이 `busy`·`idle`인데 훅이 권한 프롬프트를 본 뒤로 바뀌지 않았다 | 나를 기다림 · 권한 요청(`permission`) | 관측 |
| | 항목이 `busy` | 작업 중 · 실행 중(`busy`) | 항목의 근거 |
| | 항목이 `idle`이고 백그라운드 작업이 돈다 | 작업 중 · 백그라운드 작업 중(`background`) | 추론 |
| | 항목이 `idle` | 내 차례 · 보고(`turn_done`), API 오류로 끝났으면 오류로 끝남(`turn_failed`), 속도 제한으로 멈췄으면 사용 한도로 멈춤(`rate_limited`, 아래). 기록이 없으면 쉬는 중 · 비어 있음(`empty`) | 항목의 근거. 사용 한도로 멈춤은 관측 |
| 4 | 프로세스가 사라지지 않았고 훅이 본 권한 프롬프트가 열려 있다 | 나를 기다림 · 권한 요청(`permission`). 6시간이 지났으면 응답 없음(`maybe_blocked`) | 관측. 6시간이 지났으면 추론 |
| 5 | 꼬리가 열려 있다: 결과 없는 도구 호출, 또는 마지막 레코드가 프롬프트·깨우는 레코드·도구 결과·`tool_use`로 멈춘 응답 | 프로세스가 사라졌으면 쉬는 중 · 중단됨(`interrupted`). 2분 안에 활동이 있었으면 작업 중 · 실행 중(`recent_activity`). 결과 없는 호출이 있고 6시간이 안 됐으면 나를 기다림 · 응답 없음(`maybe_blocked`). 그 밖에는 쉬는 중 · 멈춤(`abandoned`) | 중단됨은 관측, 나머지는 추론 |
| 6 | 기록이 없다 | 쉬는 중 · 비어 있음(`empty`) | 프로세스가 사라진 것을 봤으면 관측, 아니면 추론 |
| 7 | 프로세스가 사라지지 않았고 백그라운드 작업이 돈다 | 작업 중 · 백그라운드 작업 중(`background`) | 추론 |
| 8 | 프로세스가 사라졌고 사람이 마지막 기록까지 확인했다 | 쉬는 중 · 확인함(`reviewed`) | 관측 |
| 9 | 마지막 활동이 12시간 전이다. 사용 한도로 멈춘 턴이 풀리는 시각을 말하면 그 시각부터 12시간(그 시각은 멈춘 기록에서 31일까지로 센다) | 쉬는 중 · 오래됨(`parked`) | 프로세스가 사라진 것을 봤으면 관측, 아니면 추론 |
| 10 | 프로세스가 사라졌고, 사람의 프롬프트가 모두 `claude -p`의 것이며(`headless`, GROUND-TRUTH §2), 마지막 응답이 API 오류가 아니다 | 쉬는 중 · -p 실행 끝남(`headless_done`) | 관측 |
| 11 | 그 밖 | 내 차례 · 보고(`turn_done`), API 오류로 끝났으면 오류로 끝남(`turn_failed`), 속도 제한으로 멈췄으면 사용 한도로 멈춤(`rate_limited`, 아래) | 프로세스가 사라진 것을 봤으면 관측, 아니면 추론. 사용 한도로 멈춤은 관측 |

- "항목의 근거"는 pid를 시작 시각으로 세션에 묶었으면 관측, 묶지 못했으면 추론이다.
- 2번의 시작 시각은 `inferStatus`가 가장 오래된 승인 요청의 시각(`ctx.approvalSince`)을 받으면 그것이고, 아니면 마지막 활동이다. 서브에이전트의 명령은 메인 트랜스크립트가 오래 조용한 동안에도 게이트에 걸린다. 인덱스는 그 세션의 기다리는 승인 요청 가운데 가장 이른 요청 시각을 넘긴다. 그래서 기다린 시간은 요청한 때부터 잰다.
- 사용 한도로 멈춤: 마지막 응답이 API가 속도 제한으로 거절한 응답(GROUND-TRUTH §2의 `quotaLimits`)이면, 오류로 끝남 대신 이것이다(D64). 그 레코드가 말하므로 근거는 관측이고, 풀리는 시각(`resetsAt`)을 `until`로 싣는다. 그 시각이 지났으면 더 기다리지 않으므로 오류로 끝남이고 `until`이 없다. 풀리는 시각이 앞이면 마지막 기록이 12시간 전이어도 접지 않는다(9번). 한도가 덮는 가장 긴 기간이 한 달이므로(지출 한도의 `monthly`, GROUND-TRUTH §5) 그보다 먼 시각은 멈춘 기록에서 31일로 센다. 접히는 때는 그렇게 센 풀림에서 12시간 뒤이고, 그때까지 풀리는 시각 전에는 사용 한도로 멈춤(`until`은 레코드가 말한 시각 그대로다), 뒤에는 오류로 끝남이다. 31일 하고 12시간보다 먼 시각을 말하는 중단은 오류로 끝남을 거치지 않고 쉬는 중 · 오래됨으로 접힌다. 풀리는 시각을 말하지 않는 중단은 다음 턴까지, 또는 여느 끝난 턴처럼 기록에서 12시간 뒤에 쉬는 중이 될 때까지 기다린다.
- 10번은 1–4번 뒤에 있으므로 질문, 계획 검토, 승인 요청, 권한 프롬프트는 접히지 않는다. API 오류나 속도 제한으로 끝난 `-p` 실행도 접히지 않고 11번으로 간다(D63). `-p`가 아닌 사람의 프롬프트가 한 번이라도 온 세션은 헤드리스가 아니다.
- 살아 있는 항목이 `waiting`·`busy`·`idle`이 아닌 상태를 말하면 3번 줄은 건너뛰고 4번 줄부터 본다.
- 사람이 다음 프롬프트를 넣거나 턴을 중단하면 답을 기다리던 호출은 대기에서 빠진다.
- 5번의 "활동"은 `Agent` 호출만 기다리는 동안이면 그 서브에이전트들의 기록도 센다. 포그라운드 서브에이전트는 세션의 트랜스크립트가 아니라 자기 트랜스크립트에 쓰기 때문이다.
- 권한 프롬프트는 훅 텔레메트리(`PreToolUse`, `PermissionRequest`, `Notification`)로 도구 호출마다, 세션과 서브에이전트를 나눠 추적한다. 훅 이벤트가 그 호출이나 턴이나 세션의 끝을 알리면(`PostToolBatch`, `UserPromptSubmit`, `Stop`, `SessionEnd`) 닫는다. 훅이 그것을 알리지 못했어도 프롬프트가 열린 트랜스크립트가 그 뒤로 이어지고 그보다 먼저 낸 호출이 모두 결과를 받았으면 닫힌 것으로 본다.
- 백그라운드 작업(백그라운드 에이전트와 워크플로 실행)은 완료 알림이 올 때까지 돈다고 본다. 그 트랜스크립트가 움직이는 동안은 늘 그렇다. 조용해진 뒤에는, 레지스트리가 살아 있는 프로세스를 보이면 그 프로세스가 시작한 뒤에 띄운 작업만, 레지스트리가 말해 주지 않으면 띄운 지 12시간까지다. 살아 있는 프로세스보다 먼저 띄운 작업은 끝난 이전 프로세스의 것이라 알림이 오지 않는다. 이렇게 세션을 일하게 하는 서브에이전트가 곧 모든 줄이 실행 중으로 세는 서브에이전트다(`src/core/jobs.js`의 `agentAtWork`, 인덱스가 행마다 `atWork`로 싣고 `agentCounts`가 센다). 그래서 조용해졌지만 아직 열린 백그라운드 에이전트 하나로 작업 중인 세션은 에이전트 1을 말하고, 에이전트 창은 그 행을 여전히 조용함으로 보인다. 세션의 프로세스가 사라졌으면 조용한 에이전트는 열려 있지 않다. 행의 상태도 세는 것과 같은 말을 한다. 여기에 자기 트랜스크립트가 없는 백그라운드 에이전트의 "실행 중"은 띄웠다는 기록만의 말이라, 그것을 보증하는 것(알림, 살아 있는 프로세스)이 없어 세지 않게 되면 행도 실행 중이 아니라 알 수 없음이 된다(`statusCtx`). 작업 탭과 g 창이 그 행을 그렇게 보이고, watch와 관제 터미널의 피드도 그렇게 말한다([무엇이 새 소식인가](#무엇이-새-소식인가)의 `agent`).

### 주의 신호와 정렬

`attention.js`가 세션마다 신호를 내고 등급을 매긴다. 스트립의 지금 줄에는 가장 급한 것 하나가 다른 화면과 같은 말로 올라간다(P1, D46): 나를 기다리면 무엇을 기다리는지, 작업 중이면 같은 실패, 내 차례이면 줄마다 말하는 신호(`toldSignal`: 오류로 끝난 턴, 풀리는 시각과 함께 사용 한도로 멈춘 턴, 바뀐 것 없이 실패한 검사)이고, 그것이 없고 검사가 실패 중이면 증거의 말("실패 중")이다. 그 신호를 말하는데 검사도 실패 중이면(실패한 검사 뒤 오류로 끝난 턴) 실패 중은 스트립의 ✕ 표식(`evidenceMarkOf`)이 되고, 덱의 상태 줄은 그 신호 곁에 "실패 중"을 적는다(`stripNow`의 `evidence`). 스트립 탭의 제목과 화면 낭독기가 읽는 상태에는 근거가 추론이면 "(추정)"이 붙는다(`stateWords`). 신호의 코드는 `i18n.js`의 `sig.<코드>`다.

| 등급 | 신호 |
|---|---|
| 3 | 근거가 관측인 나를 기다림. 코드는 상태의 이유 그대로다(`question`, `plan`, `permission`, `approval`, `waiting`) |
| 2 | 근거가 추론인 나를 기다림(응답 없음(`maybe_blocked`) 같은 것), 같은 실패 n회(`error_loop`: 이번 턴의 마지막 도구 호출들이 잇달아 3번 이상 실패), 컨텍스트 92% 이상(`context_high`), 오류로 턴이 끝남(`turn_failed`), 속도 제한으로 멈춤(`rate_limited`: 실패가 아니라 기다림이라 오류로 끝난 턴과 다른 신호다. 글 없이 풀리는 시각 `until`만 싣는다), 검사 실패 중(`failing`), 바뀐 것 없이 어느 종류의 마지막 검사가 실패함(`check_failed`: 이 세션이 만든 실패가 아니라서 "검사 실패 · 변경 없음"으로 말한다. 다른 트리에서 돈 검사는 세지 않는다) |
| 1 | 컨텍스트 80% 이상(`context_high`), 보고 도착(`review`: 내 차례이고 아직 확인하지 않음) |
| 0 | 수정 후 미검증(`unverified`: 증거가 검사 없음이나 수정 후 미검증), 검사 결과 가려짐(`unclear`), 중단됨(`interrupted`) |

같은 실패와 컨텍스트 신호는 작업 중이거나 나를 기다리는 세션에만, 보고와 검사 신호와 속도 제한은 내 차례인 세션에만 붙는다. 랙은 구역 순서(나를 기다림, 작업 중, 내 차례, 쉬는 중) 안에서 점수 순으로 늘어놓고, 같으면 최근 활동 순이다. 점수는 가장 급한 신호의 등급 × 1000에 그 상태로 기다린 분(999까지)을 더한 것이다. 컨텍스트 창 크기는 트랜스크립트에 없어서(GROUND-TRUTH §2) 200k로 가정하고, 세션이 스스로 200k를 넘겼거나 모델 id에 `[1m]`이 있으면 1M으로 본다.

압축한 적이 있는 세션의 컨텍스트(`contextInfo`, `src/core/metrics.js`)에는 다음 압축까지의 거리(`compaction`)가 붙는다(D66). 마지막 `/autocompact` 뒤의 자동 압축이 둘 이상이면 그 `preTokens`의 중앙값이 천장(`ceiling`)이고, 지금 토큰 수에서 천장까지가 거리(`distance`), 그 압축들 사이 간격의 중앙값이 주기(`cadenceMs`)다. 사람이 친 `/compact`와 문턱을 옮기기 전의 압축은 천장을 말하지 않는다. 압축 수(`count`)와 마지막 압축의 시각(`lastAt`)은 모든 압축으로 센다. 근거는 늘 세션 자신의 기록(`basis: 'history'`)이고 추정이다. 토큰 수를 모르면(Claude Code의 사용률과 어긋나 `tokens`가 `null`일 때) 거리도 없다. 컨텍스트 신호(`context_high`)는 이것으로 움직이지 않고 창의 백분율 그대로다. 압축한 적이 없는 세션에는 이 키가 없다. 화면은 이것을 `compactionWords`로 컨텍스트 곁에 말한다([함께 쓰는 말](#함께-쓰는-말)).

계정 띠는 `src/core/fleet.js`의 `accountBand(sessions, now)`가 정한다(D64). 세션마다의 마지막 속도 제한 중단 가운데 풀리는 시각이 아직 앞인 가장 최근 것(`stopped`: 종류, 풀리는 시각, 그것을 본 세션, 본 시각)과, 상태 줄이 알린 계정 한도(`intake`: `accountRate`. 한눈 파일의 사용량 한도가 이것이다, [관제탑이 쓴다](#관제탑이-쓴다))다. 중단은 그것을 본 세션에는 관측이고, 계정의 한도를 나눠 쓰는 다른 세션에는 추정이다. 수와 코드만 싣는다. 인덱스가 개요의 행들로 부르고(`Index#account`), 개요와 한눈 파일이 싣는다. 화면은 이것을 `accountWords`로 말한다([함께 쓰는 말](#함께-쓰는-말)). 관제 터미널의 포트는 `rows()`와 함께 계정 띠와 `fleetSince`를 넘긴다(`port.js`).

## 증거

증거 상태는 실제로 실행된 명령과 그 종료 코드에서만 나온다(P4, D9). "검증됨"은 검사가 통과했다는 뜻이지 코드가 옳다는 뜻이 아니다(CHARTER 4절).

### 여섯 상태

위에서부터 처음 맞는 것이다.

| 화면 | 코드 | 언제 |
|---|---|---|
| 변경 없음 | `na` | 관측된 변경이 없다. 검사가 실패했어도 이 상태다 |
| 검사 없음 | `none` | 변경은 있는데 상태를 정하는 검사가 없다 |
| 실패 중 | `failing` | 어느 한 종류라도 마지막 실행이 실패했다 |
| 검증됨 | `verified` | 한 종류 이상의 마지막 실행이 마지막 변경 뒤에 통과했다 |
| 결과 가려짐 | `unclear` | 마지막 변경 뒤에 통과한 종류는 없고, 마지막 변경 뒤에 돈 종류별 마지막 실행 가운데 결과가 가려진 것이 있다 |
| 수정 후 미검증 | `stale` | 그 밖. 검사는 마지막 변경 전에만 돌았다 |

검사의 종류는 테스트, 타입 검사, 린트, 빌드다. 종류마다 가장 늦게 돈 실행으로 판정한다(D12).

상태마다 그 상태가 기대는 실행이 하나 있다(`evidence.js`의 `restingRun`, `evidenceFor`가 내는 `restsOn`). 실패 중이면 마지막 실행이 실패한 종류, 검증됨이면 마지막 변경 뒤에 통과한 종류, 수정 후 미검증이면 마지막 실행이 통과한 종류, 결과 가려짐이면 마지막 실행의 결과가 가려진 종류의 그 실행이고, 그런 종류가 여럿이면 가장 늦게 돈 것이다. 가장 최근의 검사라고 그 실행인 것은 아니다: 린트가 실패한 뒤에 빌드가 돌았으면 실패 중이 기대는 실행은 린트다. 다른 트리에서 돈 실행(`cd ../other && npm test`)은 아무것도 정하지 않으므로 고르지 않는다. 변경 없음과 검사 없음에는 그런 실행이 없다. 주의 신호가 이름 붙이는 실행(`namedRun`)과 같은 규칙이다. 덱의 검증 칸은 종류별 결과와 이 실행, 그 뒤의 변경 수를 보여 준다. 관제탑은 변경을 가장 최근의 실행부터 세므로, 이 실행이 가장 최근의 실행이 아니면 그 수는 수정 후 미검증에서 "n건 이상"이 되고 다른 상태에서는 보이지 않는다.

### 앞뒤

변경과 검사, 검사와 검사의 앞뒤는 `evidence.js`가 이렇게 가린다(D12).

- 한 트랜스크립트 안에서는 줄 순서다. 트랜스크립트는 일어난 순서대로 쓰이므로, 시계가 뒤로 가거나 시계가 늦은 호스트에서 재개해도 줄이 정한다.
- 서로 다른 트랜스크립트 사이(세션과 서브에이전트, 서브에이전트끼리)는 기록 시각이다. 같은 밀리초이거나 어느 한쪽에 시각이 없으면 변경이 나중이다. 서브에이전트의 변경과 서브에이전트의 검사가 같은 시각이면 검사가 나중이다. 한 명령이 바꾸고 검사한 경우(`npm install && npm test`)다.
- 서브에이전트의 검사는 자기 트랜스크립트의 순서를 지킨다. 시각이 없거나 앞 검사보다 이르게 찍힌 검사는 앞 검사의 자리에 서고, 앞 검사가 없으면 맨 앞에 서서 가장 늦은 검사가 되지 못한다. 같은 시각이면 서브에이전트의 검사가 먼저다.
- 한 명령줄 안에서 검사 뒤에 파일을 바꾸면(`npm test && prettier --write .`) 그 변경은 검사 뒤에 놓인다(D29). `shell.js`의 `changedAfter(analyzeCommand(…))`가 그 줄의 마지막 검사(그 검사가 파이프로 넘기는 명령까지 함께 돈다고 본다) 뒤에 변경이 있는지 말하고, `session.js`가 그 변경을 명령의 줄과 다음 줄 사이에 놓는다. 서브에이전트의 명령이면 결과가 온 시각에, 결과가 오기 전에는 시작 1ms 뒤에 놓는다. 검사 앞의 변경과 검사 자신의 리다이렉트(`npm test > src/out.txt`)는 그 검사가 본 것이다.

### 무엇이 검사인가

`shell.js`의 `analyzeCommand`가 명령줄을 단순 명령으로 쪼개고, 명령마다 argv로 종류를 정한다. argv는 따옴표를 벗기고, 실행기와 리다이렉트를 건너뛰고, 명령 이름을 확장자 없는 소문자 기본 이름으로 줄인 실제 낱말이다. 줄의 글자는 보지 않는다. `git commit -m "npm test"`와 `echo "npm test"`는 검사가 아니다. 줄의 종류는 줄에 든 가장 앞선 종류(테스트, 타입 검사, 린트, 빌드 순)이고, 그 종류의 마지막 명령이 검사 자신이다(`checkOf(analyzeCommand(…))`: `cd app && npm test 2>&1 | tail -5`에서는 `npm test 2>&1`). 정제된 터미널은 통과한 검사를 그 명령으로 부른다. 실패했거나 결과가 가려진 검사는 그 명령이 시작하는 줄로 부른다. 줄의 어느 부분이 결과를 정했는지 모르기 때문이다. 그 줄은 `analyzeCommand`의 `line`이다: 검사 자신의 명령이 시작하는 명령 문자열의 줄(0부터)이고, 단순 명령마다 `lineOf(seg)`가 준다. 히어독 본문이나 주석이 검사를 말해도 그 줄이 아니고, `\`로 이은 줄은 시작한 줄이다. 명령줄 안의 글(백틱, 셸이 실행하는 히어독)에서 읽은 명령은 적힌 줄에 놓이고, 셸이 만든 글(`sh -c "…"`, 셸이 읽는 히어스트링)에서 읽은 명령은 그것을 넘긴 명령의 줄에 놓인다. 세션 모델이 그 줄을 명령에 `checkLine`으로 싣고 증거의 실행이 그것을 나른다. 싣지 않은 실행(지금은 인덱스가 더하는 서브에이전트의 실행)은 피드가 그 명령을 POSIX로 읽어 정하고, 잘려 남은 명령이 그 줄에 닿지 않으면 검사 자신의 명령으로 부른다.

- 실행기와 도구 자신의 옵션을 건너뛴 도구로 판단한다: `timeout 60 npm test`, `env CI=1 npx jest`, `pnpm --filter web test`, `python -m pytest`는 모두 테스트다. 도구별 규칙은 `shell.js`의 `KINDS`에 있다.
- 패키지 스크립트와 `make` 타깃은 이름으로만 판단한다. `test`·`e2e`·`check`, `typecheck` 계열, `lint`, `build`, 그 이름에 콜론으로 붙은 변형(`test:unit`, `build:prod`), 하이픈으로 붙은 실행 종류(`test-unit`, `lint-ci`)와 같은 일의 변형(`test-coverage`, `build-prod`)이 검사다. 다른 하이픈 이름(`check-updates`, `build-storybook`, `lint-staged`)은 검사가 아니다. `node`로 돌리는 스크립트는 `scripts/`, `script/`, `tools/` 바로 아래에 그런 이름으로 있을 때만 검사다.
- 린터는 검사만 하는 형태일 때 린트다: `ruff check`, `ruff format --check`, `prettier --check`, `golangci-lint run`, `golangci-lint fmt --diff`(`-d`, `--diff-colored`).
- Gradle의 `-x`(`--exclude-task`)는 Gradle처럼 읽는다. 테스트 작업을 이름, 경로, 대소문자, 약어 어느 쪽으로든 뺀 실행은 테스트가 아니다. `check`에서 테스트 작업만 빼면 남은 검증 작업이 돌므로 린트다. `-x :lib:test`처럼 프로젝트 경로를 단 제외는 그 프로젝트의 작업만 빼고, 경로 없는 이름은 모든 프로젝트에서 뺀다. 뿌리 경로 `:test`는 그 빌드의 유일한 프로젝트로 읽는다. `clean`으로 시작하는 작업은 검사가 아니다.
- 검사가 아닌 것:
  - `!`, `if`, `elif`, `while`, `until`이 종료 코드를 가져가는 실행.
  - 버전, 도움말, 테스트 목록, 설정만 내는 실행(`--version`, `--help`, `--listTests`, `--collect-only`, `--dry-run` 같은 것).
  - 보여 주기, 목록, 건드리기, 흉내만 하라고 시킨 빌드 도구: `gradle -m`, `mvn -v`, `make -n`·`-q`·`-t`(어떤 철자로든), `go test -c`·`-n`·`-list`, `dotnet test -t`, `swift test list`, `bazel --nobuild`, pytest의 `--fixtures`·`--setup-only` 같은 것. `make -t`는 변경으로 센다.
  - 고치라고 시킨 린터와 포매터(`--fix`, `--write`, `ruff format`, 이름에 `fix`·`format`·`fmt` 같은 말이 든 스크립트). 이것들은 변경으로 센다.
  - 다른 명령의 인자 안에서 돈 실행: `$(…)`, 백틱, 함수 본문, `sh -c`·`eval`로 넘긴 줄, 셸에 넘긴 스크립트.
- 상태를 정하는 것은 포그라운드에서 끝난 실행뿐이다. 백그라운드로 보낸 실행(`run_in_background`), 아직 결과가 없는 실행, 돌기 전에 거부된 호출은 세지 않는다. 거부된 호출은 사람이 거절했거나 `PreToolUse` 훅(관제탑의 게이트도)이 막았거나 자동 모드가 막은 것이다(세션 모델의 `denied`, [GROUND-TRUTH](GROUND-TRUTH.md) §2의 돌지 않은 호출). 그 오류 결과는 종료 코드가 아니다. 서브에이전트의 실행도 같고(인덱스가 `denied`를 실어 넘긴다), 턴 줄의 검사(`turnIndex`)도 같은 규칙으로 센다. 덱의 명령 표도 그런 호출을 실패가 아니라 "거부됨 (돌지 않음)"으로 보이고 "실패 n"에 세지 않는다(`deck.js`의 `commandResult`·`commandFailed`).

### make와 MAKEFLAGS

`make` 호출은 그 호출이 실제로 받는 `MAKEFLAGS`(`GNUMAKEFLAGS` 포함)도 본다. 값에 `t`가 있으면 대상을 건드리기만 하므로 변경이고 검사가 아니다. `n`, `q`처럼 레시피를 돌리지 않는 글자가 있으면 검사가 아니다. 호출이 받는 값은 실행 순서대로 셸마다 읽는다(D28).

- 그 호출이 도는 셸이나 그 셸을 띄운 셸에서 호출보다 먼저 한 정의, 호출을 띄우는 셸이나 운반 명령의 앞붙이, 호출 자신의 낱말(`make test MAKEFLAGS=q`)을 이 순서로 읽는다. 함수 본문 안의 정의와 PowerShell의 `$env:MAKEFLAGS = …`는 그 뒤의 모든 호출에 적용된다.
- 호출 뒤의 정의, 다른 서브셸·파이프라인의 다른 원소·백그라운드·따로 띄운 `bash -c` 안의 정의, 읽기만 하는 언급(`echo $MAKEFLAGS`)은 아무것도 정하지 않는다.
- 확실히 실행되는 `=`, `unset`, `export -n`은 앞의 값을 바꾼다. `&&`·`||` 뒤나 분기·반복·조건 안의 정의는 앞의 값에 더해질 뿐이다. 호출 자신의 앞붙이(`MAKEFLAGS=-k make test`)는 환경의 값을 바꾸고, `env -u MAKEFLAGS`와 `env -i`는 지운다.
- 값은 적힌 글자로 읽는다. `$X`, `${X}`, `$(…)`, 백틱은 아무 글자도 더하지 않는다. 그래서 `MAKEFLAGS="-j$(nproc)" make test`는 테스트다.
- 내보내지 않은 `MAKEFLAGS=t;`도 정의로 읽고, `sudo`는 정의를 그대로 넘긴다고 읽는다. 실제 make와 다르게 읽는 경우는 [VERIFICATION의 알려진 한계](VERIFICATION.md#알려진-한계)에 있다.

### 무엇이 변경인가

| 출처 | 변경으로 세는 것 |
|---|---|
| `Edit`, `MultiEdit`, `Write`, `NotebookEdit` | 스크래치가 아닌 파일(`session.js`). 세션이 시작한 디렉터리나 지금 있는 디렉터리 안의 파일은 그 안의 상대 경로로 판단하므로, `/tmp` 아래에 놓인 프로젝트의 파일도 변경이다. 호출할 때 세고, 결과가 오류면 되돌린다 |
| 셸 명령 | `analyzeCommand`의 `mutating`. 아래 |
| 서브에이전트 | [서브에이전트의 일](#서브에이전트의-일) |

셸 명령은 둘로 나뉜다.

- **대상을 적는 쓰기**는 대상이 모두 스크래치면 세지 않는다: 리다이렉트(`2>&1` 같은 디스크립터 이동은 쓰기가 아니다), 제자리 편집(`sed -i`, `perl -i`), `rm`·`mv`·`cp`·`ln`·`touch`·`tee`·`install`·`sponge`·`dd of=`, `rsync`의 대상(`--remove-source-files`면 원본도. `-n`, `--list-only`, 다른 호스트로 가는 것은 아니다), 내려받기와 압축 풀기(`curl -o`·`-O`, `wget`, `unzip`, `tar`의 풀기와 `-f`로 쓰는 묶기. 자리는 `--output-dir`, `-d`, `-C` 같은 옵션이 정한다), `find -delete`와 `-exec`로 부른 변경, PowerShell의 `Invoke-WebRequest -OutFile`과 `Expand-Archive`, .NET 파일 호출(`[IO.File]::WriteAllText` 같은 것), PowerShell의 파일 cmdlet(아래).
- **늘 세는 것**: 작업 트리를 바꾸는 `git`(`checkout`, `reset --hard`, `stash pop`, `merge`, `pull` 같은 것), `patch`, JavaScript 패키지 관리자의 설치·제거·갱신과 `version <버전>`, 포매터와 고치는 린터, 편집기(`vim`, `ex`, `ed`, `nano`, `emacs` 같은 것. 스크립트를 읽지 않으므로 무엇을 적었든 센다. `--version`, `--help`만 아니다), `make -t`(어떤 철자로든, `MAKEFLAGS`로도), 셸이나 인터프리터에 히어독으로 준 스크립트, 인라인 코드(`node -e`, `python -c`) 안의 파일 쓰기 호출.

PowerShell의 파일 cmdlet은 `Set-Content`·`Add-Content`·`Clear-Content`·`Out-File`·`New-Item`·`Remove-Item`·`Copy-Item`·`Move-Item`·`Rename-Item`과 그 별칭(`ac`, `clc`, `ni`, `ri`, `del`, `erase`, `rd`, `cpi`, `copy`, `mi`, `move`, `rni`, `ren`, 그리고 sc.exe의 동사를 받지 않은 `sc`)이다. cmd의 같은 이름 내장 명령도 이것으로 읽는다. 매개변수는 PowerShell이 묶는 대로 읽는다: 이름 붙은 것(온 이름, 별칭, 하나에만 맞는 접두어, `-Name:값`)이 먼저 자리를 차지하고, 이름 없는 낱말은 아직 비어 있는 첫 자리에 들어간다(`Set-Content -Path x 'hi'`의 `'hi'`는 `-Value`). `-LiteralPath`는 `-Path`의 자리를 차지하고, 쉼표 목록은 하나씩 읽는다. 쓰는 경로는 `Copy-Item`이면 도착지(없으면 지금 디렉터리), `Move-Item`이면 양 끝, `New-Item`이면 `-Path`에 이은 `-Name`, `Rename-Item`이면 옛 이름과 새 이름이고, 나머지는 `-Path`다. 그 경로가 모두 스크래치면 세지 않는다. 없는 매개변수, 두 번 준 매개변수, 자리 없는 낱말, `--%`, 경로를 이름 대지 않은 호출(파이프로 온 경로)은 센다.

변경으로 세는 것은 이것뿐이다. 트랜스크립트에 남지 않는 쓰기(사람이 편집기에서 고친 것, MCP 도구나 다른 프로세스가 쓴 것)는 보이지 않는다. 셸 명령도 명령줄이 쓰기를 드러내지 않으면 세지 않는다: 스크립트 파일을 돌린 것(`python gen.py`, `bash build.sh`)은 그 스크립트가 무엇을 쓰든 변경이 아니다. 그런 변경 뒤에도 검증됨이 남는다. 이 규칙이 놓치는 것으로 확인한 표기는 [VERIFICATION의 알려진 한계](VERIFICATION.md#알려진-한계)에 있다.

### 결과가 가려질 때

검사의 종료 코드가 줄 전체의 종료 코드가 되지 않으면 결과 가려짐이다(D9). 출력 텍스트는 해석하지 않는다. 다음 경우다.

- 검사 뒤의 `pipefail` 없는 파이프(`npm test | tail`). 검사 앞의 `set -o pipefail`, `set -euo pipefail`, `set -e -o pipefail`, `set +o pipefail`처럼 `set`이 어떻게 쓰든 읽는다.
- 검사 뒤의 `&&`가 아닌 연산자: `||`(`|| true` 포함), `;`, 줄바꿈.
- 줄 끝의 `&`.
- 검사를 `-w` 없는 `setsid`로 띄운 것. 기다리지 않고 0으로 끝날 수 있다.
- 검사보다 먼저 건 `trap`의 처리기가 줄의 종료 상태를 바꿀 수 있는 것. 처리기에 `exit`, `logout`, `return`, `exec`, `eval`, `source`, `.`, `trap`이나 알려진 프로그램이 아닌 명령(어딘가에 정의된 함수일 수 있다)이 있으면 그렇다. 처리기가 그 줄에서 정의한 함수를 부르면 그 본문으로 읽는다. 그 본문 안의 `return`은 함수만 끝내므로 상태를 지킨다. 본문마다 한 번만 읽는다. 맨 `exit`, 처음에 쓴 `exit $?`, `rc=$?` 뒤의 `exit $rc`는 상태를 지킨다. PowerShell의 `trap { }`은 읽지 않는다.

### 스크래치와 "다른 곳"

변경에서 빼는 스크래치 자리는 `text.js`의 `isScratchPath`가 정한다. `.`과 `..`을 푼 뒤의 경로로 판단한다.

- 임시 디렉터리: `/tmp`, `/var/tmp`, `/private/tmp`, `/dev/shm`, macOS의 `/var/folders/<x>/<y>/T`, Windows 사용자 프로필의 `AppData/Local/Temp`와 드라이브의 `Windows/Temp`.
- 홈 바로 아래의 캐시: `~/.cache`(`/home/<user>/.cache`, `/root/.cache`), macOS의 `/Users/<user>/Library/Caches`.
- 어디에 있든 `.claude/` 디렉터리. 프로젝트 자신의 `.claude/settings.json`도 여기에 든다. 그 안의 `.claude/worktrees/<name>/`은 체크아웃이라 스크래치가 아니다.
- 장치: `/dev/null`, `nul`, `$null` 같은 것.

쓰기가 스크래치에 떨어진다거나 검사가 세션의 트리 밖에서 돌았다는 판단은 같은 명령줄이 확실히 말할 때만 내린다(D14). 명령줄이 말할 수 있는 것은 다음이다.

- 그 줄이 리터럴 값을 넣은 변수. `||` 뒤, 조건·분기·반복 안, 파이프라인이나 백그라운드에서 넣은 값, `+=`, 다른 확장이 남은 값은 모르는 값이다.
- `$(mktemp …)`: 그 줄이 정한 `TMPDIR`, 없으면 임시 디렉터리 아래에 만든다고 본다. `-t` 없이 템플릿만 주면 현재 디렉터리이고, `-p`나 `--tmpdir=`로 자리를 주면 모른다.
- 임시 디렉터리 변수 `TMPDIR`, `TMP`, `TEMP`, `RUNNER_TEMP`. 그 줄이 값을 넣지 않았으면 임시 디렉터리로 읽고, `${TMPDIR:-x}`는 대체값 `x`로 판단한다. PowerShell에서는 `$env:TEMP`, `$env:TMP`, `$env:TMPDIR`(`${env:TEMP}` 꼴 포함)와 `[IO.Path]::GetTempPath()`(그 줄이 `TMP`·`TEMP`·`TMPDIR`에 값을 넣지 않았을 때)만 임시 디렉터리이고, 그 줄이 그 이름에 값을 넣으면 모른다. 그것에 따옴표 친 글을 `+`로 더한 것(`([IO.Path]::GetTempPath() + 'x.txt')`)과 `Join-Path`로 이은 것(`(Join-Path $env:TEMP x.txt)`)도 그 아래다. 확장할 것이 든 글은 따라가지 않는다. 게이트는 이 변수들을 믿지 않는다([재귀 삭제가 묻지 않고 지나가는 때](#재귀-삭제가-묻지-않고-지나가는-때)).
- 실행된 것이 확실한 `cd`. 피연산자가 하나이고 값을 알아야 한다. 서브셸 안의 `cd`는 그 서브셸에만 적용된다. `cd -`, 조건·반복 안이나 `||` 앞뒤의 `cd` 뒤에는 디렉터리를 모르고, 파이프라인이나 백그라운드에 놓인 `cd`로는 디렉터리가 정해지지 않는다. `pushd`, `popd`, `Set-Location` 뒤에도 모른다.
- 명령을 다른 디렉터리에서 띄우는 실행기: `env -C`·`--chdir`, `sudo -D`·`--chdir`은 `cd <dir> &&`처럼 그 명령을 옮기고, 그것이 띄운 셸도 거기서 돈다. `sudo -i`·`--login`은 대상 사용자의 홈에서 돌므로 다른 곳이다.
- 도구 자신의 디렉터리 옵션: `git -C`, `npm --prefix`, `pnpm -C`·`--dir`, `yarn --cwd`, `cargo --manifest-path`, `pytest --rootdir`, `make -C`.
- 그 줄이 정의하고 이름으로 부른 함수: 부르면 본문이 간 디렉터리가 적용되고, 본문이 값을 넣은 이름은 모르는 값이 된다. `( … )` 본문은 서브셸이라 아무것도 바꾸지 않는다. PowerShell의 `filter`도 함수다.

따라가지 않는 구문이 나오면 그 뒤의 명령은 따라간 읽기와 적힌 그대로의 읽기 둘 다 스크래치(또는 다른 곳)라고 할 때만 그렇게 본다. 따라가지 않는 구문은 `.`, `source`, 함수 정의, `trap`, 이름으로 대입하는 내장 명령(`read`, `mapfile`, `let`, `getopts`, `printf -v`, `declare -n`), 배열 원소 대입, 명령으로 쓴 산술 `(( ))`이다. 함수 본문은 어디서 불리든 돌므로 늘 두 읽기로 본다. 1,024자를 넘는 값과 디렉터리는 따라가지 않는다. 자리를 모르는 쓰기는 이 트리의 변경이고, 자리를 모르는 검사는 이 트리의 검사다. 그래서 `cd "$DIR" && npm test`는 이 트리의 검사로 센다.

검사가 다른 곳에서 돌았다는 것(`cd ../other && npm test`, `make -C ../other test`)은 그 줄이 세션의 디렉터리 밖(그 위 디렉터리 포함)으로 데려간 것이 확실할 때다. 줄의 종류에 드는 명령이 모두 다른 곳에서 돌아야 그 줄이 다른 곳이다(`make -C ../other test && npm test`는 이 트리의 검사다). 그런 실행은 목록에 보이기만 하고 상태도, 종류별 결과도, 마지막 검사도 정하지 않는다(D13).

### 히어독과 히어스트링

히어독 본문, `<<<` 히어스트링, PowerShell의 `@"…"@`는 명령이 아니라 그 명령이 읽는 글이다. 셸이 그것을 스크립트로 돌릴 때만 예외다.

- 따옴표 없는 구분자의 히어독에서 셸이 확장하는 `$(…)`와 백틱은 명령으로 읽는다.
- 히어독이나 히어스트링으로 시작한 파이프라인의 끝에 표준 입력에서 스크립트를 읽는 셸(`sh`, `bash`, `bash -s`, `bash -euo pipefail` 같은 것)이 있으면(`cat <<'EOF' | sh`) 본문은 그 셸의 스크립트다. 그 안의 변경은 세고, 그 안의 검사는 상태를 정하지 않는다.
- 셸이나 인터프리터(`bash`, `sh`, `python`, `node`, `ruby`, `perl`, `pwsh`)에 히어독을 직접 주면(`python <<'EOF'`) 무엇이 들었든 변경으로 센다.

### 서브에이전트의 일

서브에이전트의 변경과 검사는 서브에이전트 자신의 트랜스크립트에 있다. 인덱스가 그것을 세션의 증거에 더한다(`delegatedWork`, D13).

- 메타가 자기 워크트리를 받았다고 말하는 서브에이전트는 그 체크아웃에서 일한 것이다. 그 서브에이전트가 Edit·Write로 세션의 트리 안의 파일을 전체 경로로 고친 것만 센다.
- 그 밖의 서브에이전트는 레코드마다 그때의 작업 디렉터리로 자리를 정한다.
  - 변경은 다른 체크아웃(세션이 들어가 있지 않은 `.claude/worktrees/<name>`)이나 세션의 트리 밖 스크래치 디렉터리에 서 있을 때만 빼고 센다. 세션의 트리 안을 전체 경로로 가리킨 Edit·Write는 어디에 서 있었든 센다.
  - 검사는 세션의 트리 안이나 그 위 디렉터리에서 돌았을 때만 센다. 저장소 뿌리에서 돈 테스트는 세션이 일하는 패키지까지 덮는다.
  - 레코드에 작업 디렉터리가 없어 자리를 모르면 변경은 세고 검사는 세지 않는다.
- 서브에이전트의 변경은 시각만 넘어온다. 그래서 세션의 일과 시계로 앞뒤를 가린다([앞뒤](#앞뒤)).
- 덱의 검증 줄은 서브에이전트가 돌린 검사에 "서브에이전트가 실행"을 붙인다.
- 백그라운드로 간 명령은 세션의 것이든 서브에이전트의 것이든 검사로 세지 않는다. 호출이 `run_in_background`를 달았거나, 결과가 백그라운드 작업 id(`backgroundTaskId`)를 돌려준 명령이다. 결과는 띄웠다는 말뿐이고, 어떻게 끝났는지는 알림이 말한다([작업](#작업)).
- 워크플로 실행의 서브에이전트는 그 실행의 단계 아래에서도 보인다([작업](#작업)). 증거에 더하는 것은 위와 같다.

### 작업

세션이 백그라운드로 보낸 일 — 워크플로 실행, 백그라운드 명령, 모니터 — 을 `src/core/jobs.js`가 한 모양으로 읽는다(`detail.jobs`, D37). 모든 상태에 근거가 붙는다: `record`(실행 기록이 말함), `notice`(작업 알림, 또는 세션 자신의 `TaskStop`), `restart`(컨테이너 재시작의 리마인더나 알림이 그 작업을 이름 지음)는 관측, `journal`(일지나 그 에이전트의 트랜스크립트가 최근 2분 안에 움직임)과 `inferred`는 추론이다. 화면은 관측이면 그 출처를, `inferred`면 "(추정)"(`wd.inferred`)을, 일지면 출처 곁에 "(추정)"을 단다. 그 말은 `words.js`의 `jobBasisWord` 하나가 짓는다. `notice`는 작업 알림과 세션 자신의 `TaskStop`을 다 덮는 "대화 기록"이다([함께 쓰는 말](#함께-쓰는-말)). 관제 터미널의 작업 창(`g`), 덱의 에이전트·작업 탭, 작업 화면(`#/jobs`)이 같은 말이고, `test/e2e/coherence.test.js`가 맞춘다.

- **실행의 상태**: 실행 기록이 있으면 그 `status`(`completed`, `failed`, `killed`)다. 없고 알림이나 `TaskStop`이 닫았으면 그 상태다. 둘 다 없는데 컨테이너 재시작이 그 작업 id를 이름 지었으면 `lost`(근거 `restart`, 관측)다. 끝난 일이고 결과는 오지 않는다(GROUND-TRUTH §2). 끝난 때는 그 작업을 처음 이름 지은 재시작의 시각이다. 이름 짓지 않았는데 세션의 마지막 컨테이너 재시작보다 먼저 띄웠으면 `unknown`이다. 재시작은 그 일이 사라졌다고 말하고, 그 뒤에 움직이는 일지는 그 일의 것이 아니다(재시작 직전에 쓴 일지는 2분 동안 움직인 것처럼 보이고, 이어 띄운 실행은 같은 일지를 쓴다). 그 밖에는 일지나 에이전트가 움직이는 동안 실행 중(`journal`)이고, 그것도 아니면 띄운 프로세스가 살아 있을 때만 실행 중(`inferred`)이다. 살아 있다는 것은 레지스트리가 이 세션의 살아 있는 프로세스를 보이고, 그 일을 세션의 마지막 컨테이너 재시작보다 뒤에(트랜스크립트의 줄로, 줄이 없으면 시각으로) 띄웠고, 살아 있는 프로세스가 시작한 뒤에 띄웠다는 뜻이다. 셋 가운데 하나라도 아니면 `unknown`이다. "실행 중"이라고 말하지 않는다.
- **재시작**: 컨테이너가 다시 시작되면 Claude Code는 `<task-id>` 없이 끊긴 작업을 요약 문장으로만 이름 짓는(`(task <id>)`) 알림과 시스템 리마인더를 남긴다(GROUND-TRUTH §2). 재시작은 Claude Code가 그렇게 쓴 레코드에서만 읽는다: `origin` 없이 `rowSource: "harness"`인 `isMeta` 리마인더, 또는 `task-notification` 출처로 전달된 `stopped` 알림이다. 대기열의 사본은 출처를 남기지 않으므로(사람이 턴 도중 친 메시지도 거기 들어간다) 재시작으로 읽지 않는다. 사람의 메시지나 서브에이전트가 돌려준 글(`peer`)이 그 문구를 인용해도 재시작이 아니다. 세션 모델은 마지막 재시작을 처음 들은 줄과 시각을, 재시작이 이름 지은 작업 id마다 그것을 처음 이름 지은 재시작의 시각을(`restartLost`, 최근 1,024개) 기억한다. 재시작이 이름 지은 일은 `lost`이고, 그보다 먼저 띄워 아무 보고도 없는 나머지 일은 `unknown`이 된다. 재시작 하나는 리마인더로 한 번, 세션이 다음에 비었을 때 전달된 알림으로 또 한 번 들리고, 그 사이에 세션이 일을 다시 띄웠을 수 있다(GROUND-TRUTH §2). 두 사본은 끊긴 작업을 같은 작업 id(`(task <id>)`)로 이름 짓고, 작업 하나는 한 번만 끊기므로, 이미 들은 재시작들이 이름 지은 작업만 이름 짓는 재시작은 같은 재시작이다. 그 줄을 옮기지 않는다. 아무 작업도 이름 짓지 않는 재시작은 새 재시작과 가를 수 없어 새 재시작으로 읽는다. 그 줄보다 먼저 띄웠고 트랜스크립트가 멈춘 백그라운드 에이전트도 백그라운드 작업 중으로 세지 않는다.
- **이어 띄운 실행**: 재시작 뒤 `resumeFromRunId`로 이어 띄운 실행은 같은 실행 id를 새 작업 id로 받는다(GROUND-TRUTH §2). 띄운 호출마다 행이 하나이고, 디스크에는 실행 id의 파일이 하나뿐이라 나눠 준다. 일지와 에이전트의 트랜스크립트는 마지막으로 띄운 호출의 것이다. 실행 기록은 그 `taskId`가 가리키는 호출의 것이고, 이 트랜스크립트의 어느 호출도 가리키지 않으면 마지막 호출의 것이다. 그래서 재시작이 끊은 호출은 `lost`(재시작이 그 작업 id를 이름 지었을 때. 아니면 `unknown`), 이어 띄운 호출은 실행 중이거나 기록의 상태이고, 실행 하나가 두 번 세지지 않는다.
- **무엇이 알림인가**: 작업 알림은 글이 `<task-notification>`으로 시작할 때만 알림이다(앞의 공백은 괜찮다). 그런 대기열의 사본과, `task-notification` 출처로 전달된 사본(깨운 턴, 기록용 사본, `queued_command`)이 그 작업을 닫는다. 사람(`human`)이나 다른 에이전트(`peer`)의 출처로 온 글은 알림을 통째로 담아도 아무것도 닫지 않는다. 다만 대기열은 출처를 남기지 않아서, 사람이 턴 도중 친 메시지가 알림으로 시작하면 그 대기열 사본은 거기 적힌 작업을 닫는다(재시작은 아니다). 종료 코드는 요약의 마지막 `exit code N`이다. Windows의 NTSTATUS 값도 그대로 읽는다: 10자리까지의 십진수(앞에 `-`가 붙을 수 있다)나 8자리까지의 16진수(`0xC0000005`). 그보다 긴 숫자는 종료 코드로 읽지 않는다.
- **에이전트**: 실행 하나의 에이전트는 실행 기록(끝난 뒤), 일지(도는 동안), 에이전트 자신의 트랜스크립트 순서로 상태를 정한다. 기록의 `start`는 시작하지 않은 에이전트(`queued`), 일지의 `started`는 실행 중, `result`는 끝남, `failed`는 실패다. 트랜스크립트가 2분 넘게 멈췄으면 조용함(`quiet`)이다. 실행이 끝났으면 끝나지 않은 에이전트는 실행의 끝(`killed`나 `lost`면 중단, `failed`면 실패, 그 밖에는 끝남)을 따르고, 실행이 `unknown`이면 조용함이다. 단계는 실행 기록의 순서, 그다음 일지에서 시작한 순서다. 토큰은 지금의 컨텍스트 크기다(실행 기록의 `tokens`와 같은 뜻, GROUND-TRUTH §1).
- **백그라운드 명령**: 결과의 작업 id와 출력 파일 경로로 열리고, 알림의 상태와 요약의 종료 코드로 닫힌다(`completed`, `failed`, 시간 한도에 걸린 `killed`는 `stopped`). `TaskStop`으로 멈추면 `stopped`다. 닫히지 않았는데 재시작이 그 작업 id를 이름 지었으면 `lost`(관측)다. 닫힐 때 명령 탭의 그 행도 알림의 결과와 걸린 시간으로 바뀐다. 띄운 순간의 결과는 성공이 아니다.
- **모니터**: 결과의 작업 id로 열리고, 사건 알림마다 하나를 센다. 알림 하나는 대기열과 전달된 자리에 두 번 적히므로 대기열에서 본 같은 사건이 전달되면 다시 세지 않는다. 바쁜 세션은 사건 여럿을 대기열에 쌓았다가 한꺼번에 받으므로, 전달을 기다리는 사건은 글마다 센다. 서로 다른 글 256개까지 기다리고, 그보다 많이 쌓이면 가장 오래된 글의 전달된 사본이 한 번 더 세진다. 흐름이 끝났다는 알림이나 `TaskStop`이 닫는다. 닫히지 않았는데 재시작이 그 작업 id를 이름 지었으면 `lost`(관측)이고, 그것도 아닌데 결과가 말한 만료 시각이 지났으면 끝난 것으로 본다(추론).
- **세지 않는 것**: 트랜스크립트의 어떤 호출과도 이어지지 않는 알림(서브에이전트가 띄운 명령의 것)은 아무것도 닫지 않는다. 실행 기록과 일지는 있지만 이 트랜스크립트가 띄우지 않은 실행은 그 id로 따로 보인다.
- **행과 상태**: 행의 `jobs`는 실행 중·실패·`unknown`의 수다. `lost`인 일은 끝난 일이라 어느 수에도 들지 않는다. 돌아왔을 때의 요약(`sinceOf`의 `runsEnded.lost`, [마지막으로 본 뒤](#마지막으로-본-뒤))은 잃은 워크플로 실행만 세고, 잃은 백그라운드 명령과 모니터는 세지 않는다. 화면은 그것을 잃은 일로 보인다. 세션을 작업 중 · 백그라운드 작업 중(`background`)에 두는 것은 실행 중인 워크플로 실행과 백그라운드 에이전트뿐이다. `unknown`인 실행, 백그라운드 명령과 모니터(개발 서버처럼 끝없이 도는 것이 있다)는 세션을 작업 중으로 두지 않는다. 상세의 `background`도 같은 상태를 싣고, 덱은 그것을 `agent.<상태>` 문구로 보인다(`running`, `completed`, `failed`, `killed`, `lost`, `unknown` 모두 한국어와 영어가 있다).
- **경로**(`src/server/routes/jobs.js`): `GET /api/sessions/:id/jobs`는 상세의 `jobs`를 그대로 낸다(단계와 에이전트를 단 실행, 셸, 모니터, 수, 마지막 재시작). `GET /api/jobs?since=<밀리초>`는 함대의 작업이다(`Index#fleetJobs`): 실행 중이거나 `unknown`인 작업은 언제나, 끝난 작업은 끝난 때(없으면 시작한 때, 그것도 없으면 세션의 마지막 기록)가 `since` 뒤인 것만 싣는다. `since`가 없으면 지금부터 24시간 전이고, 정수 밀리초가 아니면 400 `bad_since`다. 실행 중이거나 `unknown`인 작업은 수와 상관없이 모두 싣는다. 한도는 끝난 작업에만 걸린다: 세션마다 종류별로 끝난 작업 최근 50개, 세션의 `more`는 그래서 빠진 끝난 작업의 수다. 세션은 200개까지다. 열린 작업(실행 중이거나 `unknown`)이 있는 세션과 끝난 작업만 있는 세션이 그 절반씩을 갖고, 한쪽이 남긴 자리는 다른 쪽이 쓴다. 그래서 세션이 끝날 때 남긴 `unknown` 작업이 몇 주 치 쌓여도 한 시간 전에 실패한 작업을 밀어내지 못한다. 실행 중인 작업이 있는 세션 먼저, 그다음 `unknown`인 작업이 있는 세션(그 시각은 시작한 때라 오래전일 수 있다), 그다음 끝난 작업만 있는 세션이고, 각각 최근 작업 순이다. 세션마다 `running`과 `unknown`이 그 여부다. 빠진 세션은 답의 `moreOf`가 종류별로(`open`, `ended`), 답의 `more`가 둘을 합쳐 센다. 실행은 머리와 단계의 이름·에이전트 수만, 셸은 출력 경로 없이 싣는다. 세션의 `counts`는 기간과 상관없이 보드와 같은 수다. 두 경로 모두 `read`, 페이지·관제 콘솔·터미널이 부른다. 같은 작업을 싣는 `/api/sessions/:id`(상세의 `jobs`)와 같은 규칙이라 루프백 밖에서도 답한다. 정책 `workspace.remote`는 파일의 글을 싣는 [이 세션이 이 파일에 한 일](#작업-공간과-마크다운)(`/files/edits`)에만 걸린다.
- **덱의 탭**(`web/js/jobs.js`의 `JobsTab`): 탭을 열 때 `/agents`와 `/jobs`를 읽고, 가벼운 상세의 서브에이전트 수, 작업의 수, 실행의 상태, 셸의 상태·종료 코드·출력 크기, 모니터의 상태·이벤트 수·마지막 이벤트 시각 가운데 하나가 움직이면 다시 읽는다(가벼운 상세의 모니터 머리는 이벤트 수와 마지막 이벤트 시각을 싣고, 이벤트의 글은 싣지 않는다). 셸의 출력은 트랜스크립트가 아니라 출력 파일에서만 자라므로, 상세를 만들 때마다 인덱스가 열린(실행 중이거나 알 수 없는) 셸 가운데 최근 16개의 출력 파일 크기를 디스크에 묻는다(`Index#sizeOutputs`, `outputBytes`). 글은 읽지 않고, [작업의 출력](#작업의-출력)의 `outputOf`가 받는 경로가 관제탑의 임시 디렉터리(`os.tmpdir()`, 적힌 대로와 실제 경로 둘 다. macOS의 `/var`는 `/private/var`다) 안에 있고(`insideDir`, `src/core/pathpolicy.js`: 두 경로를 `canonicalPath`의 철자로, Windows 경로는 대소문자를 접어 견주고, 네트워크·장치 철자와 뿌리 디렉터리는 받지 않는다), 가는 길에 링크가 없고 실제 경로가 그 경로 자신인 보통 파일일 때만 묻는다. 아무도 묻지 않은 일이라, 트랜스크립트가 그 밖에 둔 경로(찾기만 해도 마운트되는 autofs의 `/net/<호스트>/…` 같은 것)는 어떤 `fs` 호출에도 넘기지 않는다. 그 밖이거나 물을 수 없으면 `null`이고, 탭은 그 출력의 크기를 지켜보지 않는다. 사람이 누르는 "출력 보기"는 [작업의 출력](#작업의-출력)의 규칙 그대로다. 셸 머리가 그 크기(`outputBytes`)를 싣고, `/jobs`의 셸도 그렇다. 페이지는 세션의 소식이 올 때와 스트림의 느린 박자(1분)마다 가벼운 상세를 다시 읽으므로, 출력만 자라도 그때 탭이 다시 읽힌다. 펼친 출력은 그 크기가 움직이면 다시 읽는다. 전체 상세는 읽지 않는다. 실행 하나가 한 묶음(`tbody[data-run]`)이다. 머리에 상태(`agent.<상태>`), 근거(`jobBasisWord`, 툴팁은 그 근거가 무엇을 봤는지. `notice`의 툴팁은 `basis.transcript.tip`), 끝난 때와 걸린 시간(실행 중이면 시작한 때), 에이전트·토큰·도구 수, 그리고 상태만으로는 모를 까닭(재시작이 잃었다고 알림, 재시작 전에 띄움, 알 수 없음, `TaskStop`으로 멈춤)이 붙는다. 그 아래에 실행이 밝힌 차례대로 단계가 오고(이름 없는 단계 하나뿐이면 단계 줄 없이), 단계마다 에이전트가 온다. 트랜스크립트가 있는 에이전트는 `/agents`의 행(그 화면으로 가는 링크 하나)이고, 없는 에이전트(시작 전, 아직 쓰지 않음)는 실행이 말한 상태의 링크 없는 행이다. 그 행의 이름과 마지막 말은 `marked()`로 그린다. 단계가 이름 짓지 않은 그 실행의 에이전트는 끝에 붙는다. 같은 실행 id로 두 번 띄운 실행(이어 띄운 실행)은 띄운 호출마다 제 묶음이다(키와 `data-task`가 작업 id). 그 머리는 실행의 수 대신 제가 보이는 에이전트 행의 수를 센다(`jb.launch.agents`). 실행 기록은 한 호출의 것이지만 모든 호출의 에이전트를 세므로, 그 수(에이전트·토큰·도구)는 기록을 가진 호출(`recorded`)의 머리에 한 번, 실행 기록 전체의 것이라고 붙여 보인다(`jb.totals.record`). 실행 id의 파일이 하나라 어느 호출의 단계든 모든 에이전트를 이름 지을 수 있으므로, 에이전트는 시각으로 나눈다: 그 에이전트보다 먼저 띄운 가장 늦은 호출의 것이고, 시작 시각이 없으면 단계가 그를 이름 짓는 첫 호출, 그것도 없으면 마지막 호출의 것이다. 한 호출의 링크 없는 행에도 다른 호출에 속한 에이전트는 넣지 않는다. 요약과 오류가 마지막 줄이다. `/agents`가 모르는 실행(디스크에만 있는 것)도 제 머리로 나온다. 셸은 따로 한 표(`tbody[data-shell]`)로 설명·명령(`legible()`)·상태·근거·종료 코드·시간을 보이고, "출력 보기"가 [작업의 출력](#작업의-출력)을 읽는다. 모니터도 한 표(`tbody[data-monitor]`)로 이벤트 수와 마지막 이벤트, 실행 중이면 만료 시각을 보인다. 마지막 재시작은 표들 위에 한 번 말한다. `/jobs`가 거절되면 `/agents`가 준 것만 보이고 그 까닭을 적는다.
- **모든 세션의 작업**(`#/jobs`, `FleetJobs`): 고른 기간(최근 24시간 · 3일 · 7일, 이 브라우저가 기억한다)으로 `/api/jobs`를 읽고, 개요의 세션별 작업 수가 움직이면 다시 읽는다. 세션마다 한 절이고 머리는 그 세션의 이름이다([페이지의 배치](#페이지의-배치)). 볼 것(실행 중, 실패, 알 수 없음, 잃음, 멈춤, 그 안에서는 최근 것부터)은 작업마다 한 줄(종류, 무엇, 상태와 그 까닭, 근거, 결과(종료 코드, 이벤트 수, 에이전트 수), 시간)이고, 끝난 작업은 무엇인지로 묶은 한 줄로 접힌다: 실행은 라벨로, 셸은 설명(없으면 명령)으로 묶어 몇 번인지와 모두 같은 종료 코드를, 모니터는 함께 센다. 누르면 펼친다. 한도로 빠진 세션은 맨 아래에 답의 `moreOf`대로 종류별로 센다. 스냅샷이거나 거절되면 개요의 세션별 수(실행 중·실패·알 수 없음)를 보이고 그렇다고 말한다. 스냅샷은 아무것도 묻지 않는다.

## 개입 채널

사람이 세션에 닿는 길은 셋이다: 북극성(P3), 지시(P6), 승인 게이트(P5). 사람이 관제탑에 남긴 것은 셋 모두 훅이 관제탑에 물어서 받는다.

### 데스크와 상태 디렉터리

사람이 세션에 남긴 것(전달 시점이 붙은 지시, 메모, 프롬프트 풀, 고정한 북극성, 승인 결정)과 지금 누가 보고 있는지는 관제탑 프로세스의 **데스크**(`desk.js`, 메모와 풀은 `notes.js`)가 메모리에 들고 있다. 훅은 상태 디렉터리의 파일을 사람의 말로 받지 않고, 관제탑이 듣는 주소로 묻는다(D6). 파일은 화면과 재시작을 위한 저널이다. 데스크에 쓰는 요청은 모두 `src/server/routes/desk.js`의 경로를 지나고, 문(`http.js`)이 붙인 행위자의 이름이 기록의 `by`가 된다. 요청 본문의 `by`는 읽지 않는다.

| 상태 디렉터리의 파일 | 쓰는 쪽 | 읽는 쪽 |
|---|---|---|
| `tower.json` | 관제탑. 5초마다 pid, 포트, 주소, 하트비트 | 훅: 관제탑을 찾는다(묻는 주소는 [보안](#보안)의 표). 하트비트가 20초 넘게 끊겼으면 관제탑이 없다. 두 번째 관제탑: 이 디렉터리의 관제탑이 살아 있으면 시작하지 않는다 |
| `config.json` | 사람 | 훅(정책이 필요한 이벤트마다), 관제탑, `doctor` |
| `events/<id>.jsonl` | 훅. 이벤트마다 한 줄. 프롬프트, 명령, 어시스턴트 메시지의 본문은 넣지 않고 길이와 입력의 해시만 넣는다. `SessionStart` 줄에는 그 훅의 판(`v`)을 넣는다 | 인덱스. `doctor`는 최근에 바뀐 20개 파일의 마지막 `SessionStart`에서 판만 읽는다 |
| `sessions/<id>/meta.json` | 훅. 프롬프트 수, 재주입 예정, 트랜스크립트에서 첫 요청을 찾은 자리(`northStarAt`: 바이트 위치, 경로의 해시, 압축 뒤에 시작하는지. 글은 없다) | 훅 |
| `sessions/<id>/inbox.json` | 데스크. `{ pending, turnEnd }`: 다음 훅 지점에 갈 지금 지시의 수와, `Stop`이 내줄 수 있는 턴 끝 지시의 수(맨 앞의 턴 끝 지시가 사람을 기다리며 보류돼 있으면 0) | 훅. 수가 0이면 관제탑에 묻지 않는다. 수는 힌트일 뿐 무엇이 가는지는 데스크가 정한다 |
| `sessions/<id>/seen.json` | 관제탑. 사람이 확인한 시점 | 인덱스 |
| `sessions/<id>/northstar.json` | 데스크. 고정한 북극성 | 데스크가 시작할 때만 |
| `sessions/<id>/directives.json` | 데스크. 그 세션의 열린 지시(50개까지)와 끝난 지시 마지막 50개 | 데스크가 시작할 때만 |
| `sessions/<id>/notes.json` | 데스크. 그 세션의 메모(50개까지, 각 20,000자까지) | 데스크가 시작할 때만 |
| `notes.json` | 데스크. 모든 세션에 남긴 메모(200개까지) | 데스크가 시작할 때만 |
| `pool.json` | 데스크. 프롬프트 풀의 초안(200개까지, 각 4,000자까지) | 데스크가 시작할 때만 |
| `approvals.jsonl` | 데스크. 끝난 승인 요청 | 데스크가 시작할 때만(마지막 50줄) |
| `hook-errors.log` | 훅. `handleHook` 밖으로 나온 예외(안에서 잡은 연결 실패와 기록 실패는 남지 않는다). 훅의 모듈을 불러오지 못한 실패는 `bin/centaur.js`가 같은 자리에 남긴다(`paths.js` 없이 `CENTAUR_HOME`, 없으면 `~/.centaur`로 찾는다) | `doctor` |

저널은 모두 소유자만 읽고 쓰는 파일(0600)이다. 데스크와 훅은 상태 디렉터리의 파일을 일반 파일일 때만 열고 덧붙인다: 먼저 `lstat`으로 보아 FIFO, 장치, 심볼릭 링크는 열지 않고(`config.json`만 링크를 따라간다), 막히지 않게 열어 연 뒤에 다시 확인한다. 일반 파일이 아닌 저널은 없는 것으로 읽고, 그런 `config.json`은 기본값으로 읽으며 문제로 알린다. `doctor`도 `config.json`과 `hook-errors.log`를 같은 방법으로 읽어, 그 자리에 일반 파일이 아닌 것이 있으면 기다리지 않고 "읽을 수 없음"으로 알린다(정책은 실패, 훅 오류는 경고). 관제탑을 다시 시작하면 데스크는 저널을 읽되 사람의 말로 쓰지 않는다. 기다리던 지시(지금·턴 끝 지시 가운데 대기 중·전달 중·보류)는 초안(`draft`)으로 돌아와 사람이 다시 넣을 때까지 가지 않고("관제탑 재시작으로 대기열에서 빠짐 — 다시 넣으세요"), 디스크에서 읽은 지시·메모·풀의 초안에는 `fromDisk`가 붙어 사람이 이번 실행에서 고칠 때까지 "디스크에서 읽음"으로 보인다. 디스크에서 읽은 지시는 트랜스크립트에 표식이나 같은 글의 프롬프트가 보여도 저절로 "전달됨"이 되지 않는다. 복사 상태로 읽은 지시도 사람이 이번 실행에서 복사 표시를 다시 할 때까지 그대로다. 디스크의 고정 북극성은 사람이 이번 실행에서 확인할 때까지 보여 주기만 한다. 관제탑이 꺼져 있는 동안 누가 써 넣었을 수 있기 때문이다(D6). 저널이 받지 못한 쓰기는 메모리에도 남기지 않고 오류로 돌려준다. 정제된 터미널과 스냅샷의 데스크는 읽기 전용이라 저널을 읽어 보여 주기만 한다. 정제된 터미널의 것은 바뀐 저널을 다시 읽는다([무엇을 따라가나](#무엇을-따라가나)).

데스크가 메모리에 드는 목록은 모두 상한이 있다: 세션마다 열린 지시 50개(넘으면 429 `item_limit`)와 끝난 지시 50개, 세션마다 메모 50개와 모든 세션의 메모 200개(`memo_limit`, 20,000자를 넘는 메모는 `memo_too_long`), 풀 200개(`pool_limit`), 보는 행위자 32개, 그리고 [승인 요청](#승인-요청)의 상한.

### 북극성

북극성은 세션의 첫 프롬프트다. 사람이 덱에서 고쳐 고정할 수 있다(P3). 훅은 정해진 때에 북극성을 `additionalContext`로 다시 넣는다. 관제탑이 없어도 첫 프롬프트로 그렇게 한다(D18, D61).

| 훅 지점 | 언제 | 정책 키 |
|---|---|---|
| `SessionStart` | 재개 직후(`source: resume`), 압축 직후(`source: compact`) | `northStar.onResume`, `northStar.onCompact` |
| `PreCompact` → 다음 `UserPromptSubmit` | 압축 뒤에 `SessionStart(compact)`가 오지 않을 때를 위해 다음 프롬프트에 예약한다 | `northStar.onCompact` |
| `UserPromptSubmit` | N번째 프롬프트마다(첫 프롬프트는 빼고) | `northStar.everyPrompts` |

넣는 글은 관제탑이 내준 북극성이 있으면 그것이고, 없으면 훅이 트랜스크립트에서 찾은 것이다. 서브에이전트 안에서 발화한 훅은 넣지 않는다.

- **관제탑이 주는 것**(`/hook/context`, `routes/desk.js`의 `northStarFor`): 사람이 이번 실행에서 고정했거나 확인한 북극성이 있으면 그것(`source: 'human'`)이다. 없으면 인덱스가 트랜스크립트 전체에서 고른 첫 작업 프롬프트(`northStarOf`, 덱이 보이는 것)를 1,500자로 자른 `{ text, source: 'first-prompt', afterCompaction }`이고, `afterCompaction`은 세션 모델의 `headLost`다. 첫 요청은 판을 알리는 훅(`x-centaur-hook-version` 헤더)에게만, 그리고 관제탑이 이 기계에서만 닿을 때(`ctx.loopback`: 루프백에서만 듣고, `--allow-host`로 다른 이름을 받지 않았고, 요청이 루프백에서 왔다)만 준다. 판을 알리지 않는 이전 훅은 받은 북극성을 모두 고정한 것이라 부르고, 이 경로는 토큰이 없기 때문이다. 그 밖에는 고정한 것만 주고, 없으면 `null`이다(D61).
- **훅이 찾는 것**(`findNorthStar`): 관제탑이 없거나 준 것이 없으면 훅이 트랜스크립트를 한 줄씩 32 MiB까지 읽어 같은 규칙(`northStarOf`)으로 고른다. 일반 파일만 열고, 1 MiB를 넘는 줄은 파싱하지 않고 줄바꿈까지 건너뛰며, 줄바꿈이 아직 없는 마지막 줄은 파일의 끝일 때만 읽는다. 찾은 줄의 바이트 위치와 경로의 해시(글은 아니다)를 `meta.json`의 `northStarAt`에 둔다. 다음에는 그 줄만 다시 읽어 여전히 작업을 말하는 사람의 프롬프트일 때만 쓰고, 아니면 처음부터 다시 찾는다. 32 MiB 안에 그런 프롬프트가 없으면 넣지 않고, 없다는 것은 기억하지 않는다. 트랜스크립트가 압축 뒤에서 시작하는지는 `watchHead`가 같은 읽기에서 본다(GROUND-TRUTH §2). 모델에 가지 않은 슬래시 명령은 첫 사람 프롬프트로 세지 않는다: 이름으로 아는 로컬 명령이나 로컬로 적힌 래퍼(`runsLocally`)는 곧바로, 그 밖의 슬래시 명령은 뒤에 오는 레코드가 로컬 출력인지 대화가 이어졌는지(`slashAfter`)로 가린다. 세션 모델의 `headLost`와 같은 규칙이라(`src/core/northstar.js`), 머리를 잃은 파일에서 첫 압축 앞에 로컬로 돈 슬래시 명령(`/autocompact` 같은 것)만 있어도 관제탑이 있든 없든 시작을 잃었다고 같이 말한다.
- **주입문**: 관제탑이 `human`이라 한 것만 관제탑에서 고정한 것("pinned in Centaur Tower")이라 하고, 나머지는 이 세션의 첫 요청이라 한다. 트랜스크립트가 압축 뒤에서 시작하면 이 트랜스크립트의 첫 요청이고 시작은 압축으로 잃었으니 일이 그보다 먼저 시작됐을 수 있다고 말한다.

### 지시

지시(데스크의 항목, `directive`)에는 전달 시점(`when`)이 있다.

| `when` | 뜻 |
|---|---|
| `now` | 다음 훅 지점에서 세션 컨텍스트로 들어간다 |
| `turnEnd` | 턴이 끝날 때 `Stop`의 `decision: "block"`으로 세션의 다음 프롬프트가 된다. 한 `Stop`에 하나, 해제 가드를 지나야 간다 |
| `hold` | 훅이 내주지 않는다. 사람이 복사해 붙여 넣는다 |

항목은 `{ id, sessionId, text, when, status, origin, by, rev, queuedAt, … }`이다. `status`는 `pending`(대기), `claimed`(훅이 받아 감), `delivered`(트랜스크립트에서 확인), `held`(턴 끝 지시가 가드에 걸림, `heldWhy`), `copied`(사람이 복사함), `draft`(재시작으로 빠짐), `cancelled`, `undelivered`, 그리고 예전 저널의 `stale`이다. `origin`은 글이 어디서 왔는지(`typed`, `pool`, `memo`, `assistant`)를 보낸 뒤에도 그대로 적는다. 고침은 그것을 덜 사람다운 쪽으로만 바꾼다. `rev`는 항목이 바뀔 때마다 오른다. 만들기를 뺀 모든 쓰기(고침, 취소, 보내기 허용, 복사 표시, 메모와 풀의 고침·지우기·세션에 넣기)는 사람이 본 판(`rev`, 숫자 문자열도 읽는다)을 싣는다. 빼면 400 `no_rev`, 그사이에 바뀌었으면 409 `stale`과 지금 항목이 돌아온다. `turnEndAt`은 다른 전달 시점에서 턴 끝으로 바꾼 때다. 관제탑이 보여 주는 세션이라도 그 id가 관제탑이 파일 이름으로 쓰지 않는 꼴이면(트랜스크립트 파일의 이름이 그런 경우) 그 세션의 항목 만들기, 메모 읽기와 남기기, 풀의 초안을 그 세션에 넣기, 북극성 고정, 읽음 표시(`POST /api/sessions/<id>/seen`)는 400 `unsafe_id`다. 관제탑이 그 세션의 것을 그 id를 이름으로 적어 두기 때문이다. 보좌 세션의 미리보기와 실행도 같은 까닭으로 같다([보좌 세션](#보좌-세션)).

1. 사람이 지시를 남긴다(`POST /api/sessions/<id>/directives {text, when?, origin?}`, 기본 `now`). 데스크가 대기열에 넣고 `inbox.json`의 수를 고친다.
2. 훅은 지점마다 `inbox.json`을 보고, 받을 것이 있을 때만 관제탑에 묻는다(`POST /hook/context`). `UserPromptSubmit`과 `PostToolBatch`(`directives.midTurn`)는 `pending`이 있을 때, `Stop`(`directives.onStop`)은 사람의 턴 끝이면 `pending + turnEnd`가, `Stop` 훅 때문에 이어진 턴의 끝(`stop_hook_active`)이면 `turnEnd`가 0이 아닐 때다. 이어진 턴의 끝에서는 턴 끝 지시만 달라고 한다(`want.turnEnd`). 서브에이전트 안에서는 묻지 않는다. 답은 `{ directives, northStar, watching, held }`이고, `held`는 이번 물음에서 보류된 턴 끝 지시(`{ id, why }`)다. 없으면 빈 목록이고, 모르는 세션에도 같은 꼴의 빈 답이 간다.
3. 데스크는 다음 표대로만 내준다(`claim`).

| 훅 지점 | 내주는 것 |
|---|---|
| `PostToolBatch`, `UserPromptSubmit` | 대기 중인 `now` 지시를 오래된 것부터 9,000자 예산 안에서(적어도 하나는) |
| `Stop`, `stop_hook_active`가 아님 | `now` 지시가 있으면 같은 예산 안의 그것들. 없으면 첫 `turnEnd` 지시 하나를, 가드가 놓아줄 때 |
| `Stop`, `stop_hook_active` | `now` 지시는 내주지 않는다. 첫 `turnEnd` 지시 하나를, 가드가 놓아줄 때 |
| 어디서든 | `hold`, `draft`, `copied`는 내주지 않는다 |

   예산은 훅 컨텍스트가 10,000자를 넘으면 파일로 빠지는 것(GROUND-TRUTH §3)에 맞춘 것이다. 지시마다 그 글과, 훅이 그 앞에 붙이는 표식 줄(`[centaur:directive:<id>]`)과 뒤의 빈 줄을 센다. 지시들 앞의 머리말(많아야 329자)은 예산 밖의 1,000자에 든다. `UserPromptSubmit`에서 북극성을 함께 주면 `/hook/context`가 그 글(관제탑에 북극성이 없으면 훅이 트랜스크립트에서 읽는 몫인 `NORTH_STAR_KEEP` 1,500자)과 그 틀의 몫 300자(훅이 쓰는 가장 긴 틀은 283자)를 예산에서 뺀다. 그래서 훅이 한 번에 넣는 글은 많아야 약 9,330자다: 예산 9,000자와 머리말 329자, 북극성이 함께 가면 예산에서 뺀 만큼의 북극성과 그 틀. 지시도 고정한 북극성도 4,000자를 넘지 않으므로, 적어도 하나는 가는 지시도 이 예산 안에 든다.
4. **해제 가드**(`src/core/release.js`). 턴 끝 지시는 사람이 보지 않는 동안 사람 대신 하는 말이므로, 사람이 달리 말했을 이유가 없을 때만 간다. 훅은 `Stop` 입력의 `last_assistant_message`가 사람에게 묻는 말로 끝나는지만 계산해 그 참·거짓만 관제탑에 보낸다(`endsOnQuestion`, 메시지는 보내지 않는다). 메시지를 한 줄씩 읽어, 코드 밖에서 물음표(`?`·`？`와 작은 꼴·아랍 문자·겹친 꼴·이모지 ❓)를 말했고 마지막 물음표 뒤에 맨 바깥의 평문 산문으로 한 말이 짧으면 질문이다. 짧다는 것은 글자와 숫자가 240자 이하라는 뜻이다(`AFTER_QUESTION`, 영어로 세 문장·쉰 단어쯤. 공백·문장 부호·이모지는 세지 않는다). 그래서 맺음말("Let me know."), 따로 줄을 둔 답 힌트("(yes/no)", "Yes / No"), 평문 줄로 쓴 선택지, 이모티콘(":)", "ㅎㅎ"), 질문에 붙인 한두 문장이 뒤따라도 질문이다. 몇 마디로 스스로 답한 질문("Why did it fail? Because the cache was stale.")도 질문으로 읽는다. 그것과 사람에게 묻는 말은 뜻으로만 가려지고, 잘못 본 질문은 지시를 붙잡을 뿐 보내지 않기 때문이다. 질문 뒤에 한 말로 세는 것은 맨 바깥의 평문 산문뿐이고, 나머지는 아무리 길어도 세지 않는다: 깊이와 상관없는 목록 항목(질문이 든 항목의 하위 항목과 같은 목록의 뒤 항목도)과 그 이어지는 줄(들여 쓴 줄도, 들여 쓰지 않고 붙은 줄도), 표(바깥 `|`가 없는 표의 머리 줄도), 제목(밑줄 `===`·`---`을 단 문단도)과 질문 뒤 제목 아래의 것, 코드, 인용한 줄과 그에 붙은 줄, 구분선, 링크, 태그와 태그가 연 문단, 뒤의 것을 이끄는 줄(`:`나 `：`로 끝나는 줄), 이름표 줄("A: …")이나 굵은·기울인 글씨로 시작하는 문단. 목록 항목의 표식은 글머리표, 숫자(전각 숫자도, 아홉 자리까지)나 글자 하나 뒤의 `.`·`)`, 그것을 괄호로 묶은 것(`(1)`, `(a)`, `(가)`, `[1]`, `（１）`), 둘러싼 문자(①, ⑴, ⒜, ⓐ, ㈎, ㉮)다. 그래서 목록 항목 안에서 한 질문 아래에 선택지를 하위 항목으로 단 메시지는 질문이다. 대신 질문을 스스로 길게 답한 메시지도 목록·인용·표 안에서 답했으면 질문으로 읽는다. 잘못 본 질문은 지시를 붙잡을 뿐이다. 물음표는 항목·제목·인용 안의 것도 세고, 코드 안의 물음표, 웹 주소의 쿼리를 여는 물음표(주소 바로 뒤에 빈칸 없이 글자가 붙은 물음표), 따옴표로 이름만 든 물음표(`"?"`)는 세지 않는다. 한 번 훑으므로 메시지 길이에 비례해 끝난다. 입력에 메시지가 없으면 훅은 참·거짓을 보내지 않고, 관제탑은 질문과 따로 `unknown_end`로 보류한다.

   시각은 모두 관제탑의 시계로 잰다. 데스크는 세션마다 사람의 마지막 프롬프트를 처음 본 때를 자기 시계로 적어 두고(`notePrompt`), 트랜스크립트의 시각(`index.facts(id).lastPromptTs`)은 더 새 프롬프트인지 가리는 데만 쓴다. 그래서 Claude Code의 시계가 관제탑보다 앞서거나 뒤처져도 보류는 달라지지 않는다. 관제탑은 `Stop`, 승인 요청, 결정을 받을 때 그 세션을 먼저 다시 읽는다. 프롬프트를 본 적이 없으면 관제탑이 시작한 때부터 센다. 위에서 처음 맞는 이유로 보류한다.

| 보류 이유(`heldWhy`) | 언제 | 어떻게 풀리나 |
|---|---|---|
| `off` | `directives.chain`이 0 | 정책을 바꾸면 다음 `Stop`에서 다시 본다 |
| `chain` | 마지막 프롬프트 뒤로 내준 턴 끝 지시가 이미 `directives.chain`개 | 사람이 다음 프롬프트를 넣으면 그 턴 끝에서 다시 본다 |
| `question` | 턴이 질문으로 끝났다(`endsOnQuestion: true`) | 사람이 "보내기 허용"(`POST …/directives/<did>/release {rev}`)을 누르면 대기로 돌아가 다음 `Stop`에서 가드를 처음부터 다시 본다 |
| `unknown_end` | 훅이 턴이 어떻게 끝났는지 보내지 않았다(참·거짓이 아닌 값) | 같다 |
| `denied` | 마지막 프롬프트 뒤에 이 세션의 승인 요청을 사람이 거부했다 | 같다 |
| `withdrawn` | 마지막 프롬프트 뒤에 이 세션의 승인 요청이 결정 없이 터미널로 돌아갔다(시간 초과, 오류, 보는 사람 없음, 만료) | 같다 |
| `passed` | 마지막 프롬프트 뒤에 결정 없이 끝난 이 세션의 승인 요청이 모두 보는 사람이 없어 `gate.whenUnwatched: "pass"`로 게이트가 비켜선 것이다(사유 `passed`). 터미널로 돌아간 것이 아니라 Claude Code가 제 권한 규칙대로 묻거나 돌렸다. 하나라도 터미널로 돌아갔으면 `withdrawn` | 같다 |

   턴 끝 지시는 턴 끝 지시가 된 순서대로 간다(`turnEndAt`, 처음부터 턴 끝이었으면 `queuedAt`). 가드는 아직 기다리는 턴 끝 지시(대기·보류) 가운데 맨 앞의 것만 보고, 그것이 사람을 기다리며 보류돼 있으면(`question`·`unknown_end`·`denied`·`withdrawn`·`passed`) 뒤의 것도 가지 않는다. 사람이 그것을 복사하거나 취소하면 뒤의 것이 차례가 되고, 놓아준 것은 제자리에서 다음 `Stop`에 다시 가드를 본다. `chain`·`off`로 보류된 것은 자리를 지킨 채 다음 `Stop`에서 다시 가드를 본다.

   "보내기 허용"은 사람을 기다리며 보류된 항목을 다시 대기로 돌릴 뿐 어떤 이유도 넘기게 하지 않는다. 다음 `Stop`에서 모든 이유를 다시 보고, 그 턴도 질문으로 끝났거나 그사이 거부·회수가 있었으면 다시 보류되어 사람이 새 이유를 본다. 본 판(`rev`)을 실어야 하고, `chain`·`off` 보류에는 409 `not_releasable`, 보류되지 않은 항목에는 409 `not_held`다. Claude Code의 연속 차단 상한(8회)은 도구 호출마다 다시 세므로(GROUND-TRUTH §3) 상한이 되지 못하고, 연쇄는 Centaur가 센다. 이 판별이 질문으로 보지 못하는 것은 세 가지다: 물음표 없이 한 질문("진행할까요.", "Let me know if you want X."), 마지막 물음표 뒤에 맨 바깥의 평문 산문이 240자를 넘게 이어지는 질문, 그리고 웹 주소 바로 뒤에 붙고 그 뒤에 빈칸 없이 다른 글자(이모지 따위)가 붙은 물음표("…/pull/12?🙂")처럼 주소의 쿼리로 읽히는 물음표. 그런 턴 끝에는 한 지시가 지나갈 수 있다(연쇄 한도 안에서). 그 지시가 이끄는 위험한 명령은 게이트가 여전히 묻는다.
5. 훅은 지시마다 `[centaur:directive:<id>]` 표식을 지시 글 바로 앞에 붙여 넣는다. `UserPromptSubmit`과 `PostToolBatch`에서는 `additionalContext`, `Stop`에서는 `reason`이다. 지금 지시의 머리말은 사용자의 지시처럼 따르되 권한을 주지 않고, 파괴적이거나 되돌릴 수 없거나 세션의 일과 무관한 것은 대화에서 사용자에게 먼저 확인하라고 적는다. 턴 끝 지시의 머리말은 사람이 이 턴이 끝나기 전에 다음 프롬프트로 넣어 둔 것이고, 마지막 메시지가 사람에게 물은 것이었다면 답을 받은 것이 아니니 짐작하지 말고 다시 물으라고, 권한은 주지 않는다고 적는다. 훅은 이어진 턴의 끝에서 관제탑이 무엇을 주든 턴 끝 지시 하나만 쓴다.
6. 인덱스가 메인 트랜스크립트의 훅 레코드(`hook_` 종류 attachment의 `content`와 `blockingError`, GROUND-TRUTH §2·§3)에서 표식을 보면 "전달됨"이다(P4). 표식 뒤의 글은 다음 표식이나 관제탑의 다음 머리말(`\n\n[Centaur Tower] `) 가운데 먼저 오는 것까지 그 지시의 글로 읽는다. 데스크가 지시를 내주거나 보류할 때와 인덱스가 표식을 볼 때 관제탑은 그 세션을 SSE `change`로 알리고, 페이지가 다시 읽는다.
7. 2분 안에 표식이 보이지 않으면 다시 대기열로 돌리고, 세 번 내준 뒤에도 보이지 않으면 "전달 확인 실패"다.
8. 복사한 지시(`POST …/directives/<did>/copied {rev}`)는 훅이 내주지 않는다. 인덱스가 사람의 프롬프트를 넘기면(`observePrompts`) 복사한 뒤에 같은 글(공백은 하나로 본다)의 프롬프트가 있을 때 "전달됨"(`via: hand`)이 된다. 디스크에서 읽고 사람이 이번 실행에서 다루지 않은 지시는 그렇게 되지 않는다([데스크와 상태 디렉터리](#데스크와-상태-디렉터리)).

턴이 끝나 쉬는 세션에서는 훅이 돌지 않으므로 지금 지시는 다음 프롬프트까지 기다린다. 덱은 그렇게 말하고 재개 명령을 보여 준다(D2). 기다리는 지시는 고치고(`PATCH …/directives/<did> {text?, when?, origin?, rev}`. 새 `when`을 주면 초안이나 보류된 지시도 다시 대기열에 들어가고, 턴 끝 지시가 아니던 것을 턴 끝으로 바꾸면 그때가 순서의 자리다. `origin`은 만들기처럼 검사하고(모르는 값은 400), 데스크는 항목의 출처와 보낸 출처 가운데 덜 사람다운 쪽을 남긴다: 보좌 세션, 그다음 메모와 풀, 그다음 직접 씀. 보낸 출처가 항목을 더 사람답게 만들지는 못한다), 취소할 수 있다(`DELETE …/directives/<did>?rev=`). 이미 가는 중이거나 간 것은 409 `already_delivered`다. 끝난 것을 고치면 409 `not_editable`, 끝났거나 없는 것을 취소하면 예전과 같이 404(`{ ok: false }`, 코드 `not_editable`)다.

**메모와 프롬프트 풀**(`notes.js`). 메모(`/api/sessions/<id>/memos`, 모든 세션에는 `/api/memos`)는 어떤 길로도 세션에 가지 않는다. `/hook/context`의 답에는 메모와 풀이 실리지 않는다. 풀(`/api/pool`)의 초안은 세션이 없고, 사람이 세션에 넣을 때(`POST /api/pool/<pid>/assign {sessionId, when}`)만 그 세션의 지시가 된다. 그때 `origin`은 초안이 어디서 왔는지를 따른다(보좌 세션의 초안이면 `assistant`). 스니펫(`snippet: true`)은 써도 풀에 남고, 다른 초안은 옮겨 간다. 메모와 풀이 바뀌면 관제탑은 SSE `notes`(`{ scope }`)와 `pool`을 보낸다. 고침·지우기·세션에 넣기는 지시처럼 본 판(`rev`)을 싣는다(빼면 400 `no_rev`, 바뀌었으면 409 `stale`).

### 승인 요청

게이트 규칙에 걸린 호출은 이렇게 흘러간다. 무엇이 걸리는지는 [게이트](#게이트) 절에 있다.

```mermaid
sequenceDiagram
  participant CC as Claude Code
  participant H as 훅 (PreToolUse)
  participant T as 관제탑
  participant P as 페이지
  CC->>H: 도구 호출
  H->>H: gateCheck
  H->>T: POST /hook/approval
  T-->>P: SSE approval
  loop timeoutSec 동안
    H->>T: GET /hook/approval/:id?wait=
  end
  P->>T: POST /api/approvals/:id (허용·거부)
  T-->>H: 결정
  H-->>CC: deny · 출력 없음 · ask
```

훅의 분기는 다음과 같다. 위에서부터 처음 맞는 줄이 답이다.

| 경우 | 훅의 답 |
|---|---|
| 규칙에 걸리지 않았다, 또는 `gate.enabled`가 꺼져 있다 | 출력 없음. Claude Code의 평소 권한 흐름 |
| 관제탑이 없다(`tower.json`이 없거나 하트비트가 끊김) | 출력 없음(D7) |
| 정책을 적용하다 예외가 났다 | 정책 없이 내장 규칙만으로 다시 본다. 걸리면 `ask`, 걸리지 않으면 출력 없음. 내장 규칙을 보다가도 예외가 나면 `ask` |
| 명령이 60,000자를 넘는다 | `ask`. 관제탑이 통째로 보여 줄 수 없는 것은 관제탑에 묻지 않는다 |
| 관제탑이 거절했다: 모르는 세션(404), 너무 긴 명령(413), 대기 요청이 가득 참(429) | `ask` |
| 보는 사람이 없다 | 관제탑이 요청을 기록하고 바로 거둔다(사유 `unwatched`, 관제탑의 정책이 `gate.whenUnwatched: "pass"`면 `passed`). `ask`. `"pass"`면 출력 없음 |
| 사람이 거부했다 | `deny`. 사유에 규칙과 사람이 적은 이유가 실린다 |
| 사람이 허용했다 | 출력 없음. 브레이크만 풀리고 Claude Code의 권한 규칙이 그대로 적용된다. 요청을 낼 때 읽은 정책에서 `gate.approveGrants`가 켜져 있었을 때만 `allow`(D7). 그 값이 요청의 `grants`다 |
| 요청이 결정 없이 끝났다(만료, 다른 곳에서 거둠) | `ask` |
| `timeoutSec` 안에 결정이 없다 | 요청을 거두고(사유 `timeout`) `ask` |
| 관제탑에 닿지 않거나 오류로 답했다 | 올라간 요청이 있으면 거두고(사유 `error`) `ask` |
| 훅이 돌지 못했다(`node`가 없는 것 같은 경우), 또는 Claude Code가 훅을 시간 초과로 끊었다 | 답이 없다. Claude Code가 평소 권한 흐름으로 간다(GROUND-TRUTH §3) |

- **관제 여부**: 페이지는 탭이 화면에 보이는 동안 10초마다, 그리고 보이게 될 때 `POST /api/presence`를 보낸다. 데스크는 행위자마다 마지막 신호를 따로 기억하고(`watchers()`), 어느 행위자든 마지막 신호에서 30초 동안 보는 사람이 있다고 본다. 행위자를 대지 않은 신호는 페이지의 것이다. 머리글의 연결 표시("실시간")에 붙은 풀이가 이것을 알린다. 정제된 터미널은 이 신호를 보내지 않는다.
- **기다림**: 훅은 한 번에 25초까지 기다리는 요청을 되풀이한다. 관제탑은 한 요청을 30초 넘게 붙들지 않고, 기다리는 연결이 가득 차면 바로 지금 상태로 답한다. 그때 훅은 0.5초 쉬고 다시 묻는다. `gate.timeoutSec`의 상한은 기다림이 `hooks.json`이 `PreToolUse` 훅에 준 600초보다 먼저 끝나도록 정한 것이고(값은 GUIDE의 정책), 훅은 파일이 무엇이라 하든 그 상한으로 다시 자른다. 요청 기록의 `deadline`은 요청을 받은 때에 훅이 보낸 `timeoutSec`을 더한 것으로, 훅이 실제로 기다리는 끝이다. 관제탑은 그 값을 1초에서 600초 사이로만 자르고 늘리지 않는다. 화면의 남은 시간은 이것을 센다. 훅이 거두지 못하고 죽으면 데스크는 `deadline`에서 20초 뒤(`expiresAt`)에 그 요청을 만료시킨다.
- **허용이 하는 일**: 훅은 요청을 낼 때 그 호출이 읽은 정책의 `gate.approveGrants`를 `grants`(참·거짓)로 함께 보내고, 허용을 받으면 그 값대로 한다. 그 뒤에 정책이 바뀌어도 이 요청의 허용이 하는 일은 바뀌지 않는다. 관제탑은 참·거짓만 받고 그 밖의 값이나 빠진 값은 모름(`null`)으로 둔다. 요청 기록, 머리, 끝난 요청의 머리, 승인 저널, `approval` 사건, 한눈(`glance.json`) 항목의 승인이 이 값을 싣는다. 페이지의 카드와 터미널의 승인 창은 허용이 무엇을 하는지를 이 값으로 말한다. 모르는 요청(이전 판의 훅이 낸 것)은 지금 정책으로 말한다. 페이지에서 지금 정책은 마지막으로 읽은 상태(`GET /api/health`의 `gate`)다. 이 값은 말을 고르는 데만 쓴다. 관제탑은 이것을 훅에 돌려주지 않고, 무엇을 허락하거나 결정하지도 않는다(D6, D7).
- **머리와 전체**: 개요(`overviewApprovals()`)와 `GET /api/approvals`가 싣는 승인 요청은 머리(`approvalHeads()`: 명령의 앞 200자, 길이, 줄 수, 규칙, 이유, 도구, 경로, 요청 시각, `deadline`, `grants`)다. 명령 전체는 `GET /api/approvals/<id>`로 받는다(D41). 그래서 60,000자 명령이 기다려도 개요는 50KB 아래다. 그 답에는 카드가 명령 곁에 말하는 북극성(`northStar: {text, source}` 또는 `null`)이 함께 온다. `Index.approvalNorthStar`가 `cardNorthStar`의 규칙으로 고르고(이번 실행에서 확인한 고정, 없으면 헤드리스가 아닌 세션의 일을 말하는 첫 요청), 행의 북극성처럼 고정은 가리고 160자 머리로 자른다(D81).
- **본 것에만 결정**: 결정(`POST /api/approvals/<id> {decision, note, shownLength}`)은 화면에 보인 명령의 길이(JavaScript가 세는 UTF-16 단위)를 싣는다. 허용은 그 길이가 명령의 길이와 같을 때만, 거부는 0에서 명령의 길이 사이의 정수이면 받는다. 거부는 사람이 읽은 데까지만으로 할 수 있어야 하기 때문이다(브레이크는 보이는 것보다 당기기 어려우면 안 된다). 길이가 0에서 명령의 길이 사이의 정수가 아니면 409 `shown_unknown`, 허용인데 전체가 아니면 409 `not_shown`이다. 길이를 빼면 누구든 `shown_unknown`이다. 결정한 행위자는 `decidedBy`로 기록되고 저널에도 남는다. 이미 끝난 요청에 대한 결정은 409 `not_pending`이고, 그 요청이 어떻게 끝났는지(`decision`)와, 누가 결정했는지 알면 `decidedBy`를 함께 돌려준다. 터미널의 승인 창은 그것으로 "다른 곳에서 허용됨/거부됨"을 말한다.
- **승인 요청 영역**: 기다리는 요청은 어느 화면에서든 머리글 바로 아래의 띠("승인을 기다리는 명령")에 뜬다. 카드에는 걸린 규칙과 그 이유, 규칙에 걸린 부분, 실행하려는 명령 전체(길이와 함께), `deadline`까지 남은 시간이 있다. 허용·거부는 명령 전체가 카드에 온 뒤, 그리고 카드가 화면에 나타나거나 자리가 바뀐 뒤 0.8초 동안 눌리지 않는다. 컨트롤의 자리는 그릴 때마다 다시 재고, 그 전에 시작된 누름은 늦게 떼어도 결정이 되지 않는다(D19). 버튼이 준비된 모습도 페이지 시계로 0.8초가 지난 뒤에야 바뀐다. 허용과 거부는 띠 안에서 무게가 같다. 띠 범위의 CSS가 허용(`.btn.is-primary`)의 채움을 걷는다. 명령 전체와 함께 온 그 세션의 북극성과 출처의 말(`approvals.js`의 `NorthLine`, D81)은 제 줄을 갖지 않고, 카드가 이미 가진 줄의 남은 자리에 선다: 카드에서는 명령을 이름하는 줄(`.approval-labelline`)의 말 뒤, 한 줄 카드에서는 명령의 줄(`.approval-cmdline`)의 명령 뒤. 기준이 0인 flex 항목이고 앞의 여백도 줄의 간격이 아니라 그 항목의 들여쓰기(`text-indent`)라서, 줄을 바꾸지 않고 여백째 먼저 물러난다. 그래서 오고 바뀌는 것이 단추도 카드의 높이도 움직이지 않는다. 승인 id마다 처음 받은 값(`wholes`)을 지키고, 출처가 `human`·`first-prompt`가 아니면 그리지 않는다. 한 줄 카드는 출처를 짧은 말(`pg.ap.north.*`)로 말해 글에 자리를 남긴다. title은 줄 전체(`.approval-north`)에 있어 표지, 온전한 출처(`deck.north.*`), 머리를 말한다. 그 title에 세션의 글이 있으므로 줄은 `translate="no"`이고, 표지와 출처 말의 조각만 `translate="yes"`로 되돌린다. 숨은 문자와 방향 문자는 표식으로 그린다(글은 `marked()`, title은 `legibleText()`). 창이 1200px 이상이고 명령 전체가 한 줄에 들어가면 카드는 한 줄로 그려지고(명령 상자는 명령의 너비), 그 줄이 넘치면 보통 카드로 돌아간다. 다섯 개를 넘는 요청은 한 줄씩 목록에 있다가 누르면 카드가 된다. 열어 둔 세션의 요청이 결정 없이 끝나면(`withdrawn`, `expired`) 띠에 그 명령과 까닭이 10분 동안 남는다. 머리는 "터미널로 돌아간 요청"이고, 보는 사람이 없어 비켜선 것(`passed`)은 "관제탑이 결정하지 않은 요청"이다(`pending.js`의 `gaveBackHead`).
- **거둔 뒤의 누름**: 훅이 이미 거둔 요청(시간 초과, 보는 사람 없음, 오류)이나 만료된 요청에 누른 결정은 409로 돌아온다. 카드는 "이 요청은 더 이상 기다리고 있지 않습니다. 방금 누른 결정은 전달되지 않았습니다."라고 말하고, 거둬진 것이면 세션이 터미널의 권한 프롬프트로 돌아갔다고, 다른 곳에서 이미 결정했으면 그 결정과, 알면 누가 했는지(`decidedBy`)를 덧붙인다.

### 페이지에서 쓰기

페이지가 관제탑에 쓰는 것은 확인함으로 표시, 지시(남기기, 옮기기, 고치기, 다시 넣기, 보내기 허용, 복사 표시, 취소), 메모, 프롬프트 풀, 북극성 저장과 확인, 허용·거부, 정책 변경 알림의 "확인했음", 보좌 세션의 실행, 터미널 티켓과 끊기, 토큰 바꾸기, 그리고 관제 신호다.

- 누르는 동안 스스로 꺼지는 컨트롤(지시 남기기, 취소, 저장, 확인, 허용, 거부)의 쓰기는 그 컨트롤에 묶인다. `api.js`의 `byHand`가 요청을 시작할 때 포커스가 있던 요소를 기억한다. 그 쓰기가 나가 있는 동안 포커스가 그 컨트롤에 있거나 그 컨트롤에서 페이지로 떨어졌으면 한 글자 단축키가 물러선다. 그 사이에 친 키는 그 컨트롤을 향한 것이기 때문이다. 물러섬은 요청과 함께 시작해 답이나 실패와 함께 끝난다.
- 확인함으로 표시와 확인했음은 요청하는 동안에도 켜진 채 포커스를 지키므로 보통 요청이고, 단축키를 막지 않는다. 관제 신호처럼 페이지가 스스로 보내는 요청도 그렇다.
- 텍스트 칸에 포커스가 있거나 원본 레코드 창처럼 키보드를 가져가는 대화상자가 열려 있을 때도 단축키는 물러선다(`main.js`의 `keysAreTaken`). 키 목록은 GUIDE의 키보드 절에 있다.
- 커서를 칸에 두는 키(`n` 지시 칸, `m` 메모 칸, `b` 보좌 카드)는 그 칸이 둔 여는 함수(`openers`)를 부른다. 칸은 그 함수를 자기를 그린 렌더가 반영될 때 둔다(`notes.js`의 `useOpener`, 레이아웃 효과). 페이지의 효과보다 늦게 두면, 덱이 그려지는 바로 그 순간에 온 키가 아직 비어 있는 자리를 만나 사라진다.
- `j`/`k`는 랙에 그려진 스트립 요소의 목록에서 다음을 고른다. 세션 id로 선택자를 만들지 않는다. id는 파일 이름이라 어떤 글자든 담을 수 있기 때문이다.
- 검토 키 `0`과 `c`는 관제 터미널의 것과 같다(`u`는 페이지에만 있다). `0`은 가장 급한 세션을 연다(`rack.js`의 `urgentOf`: 관제 터미널의 `0`과 같은 함대의 차례이고, 단위 테스트가 둘을 맞춘다). `u`는 보드의 차례로 지금 세션 다음의, 확인하지 않은 보고가 있는 세션을 연다(`nextUnseen`, 끝에서는 처음으로 돈다). `c`는 연 덱의 보고를 확인함으로 표시한다. 어느 것도 결정하지 않는다(D19).
- `Esc`는 레일을 먼저 치운다. 서랍이면 닫고, 붙은 레일이면 지금 보는 덱에서만 치운다(`railShut`). 이것은 저장하지 않으므로 다음 덱은 저장된 선택대로 보인다. 치울 레일이 없으면 브리핑으로 간다. 레일이 치워진 동안 덱의 머리가 레일의 수("걸려 있는 것 n")를 보이고, 그것을 누르거나 `\`를 치면 레일이 돌아온다. 너비마다의 선택(`centaur.rail.<너비>`)을 바꾸는 것은 `\`와 레일의 닫기 단추뿐이다. 모달 시트가 열려 있으면 Esc는 시트를 닫는다([페이지의 배치](#페이지의-배치)).
- 단축키는 `keys.js`의 `keyOf(e)`로 읽는다. `e.key`가 `Process`이거나 `keyCode`가 229이면(입력기가 키를 가져간 때) `e.code`의 자리로, 두벌식 자모가 오면 그 자리의 영문자로 읽는다. 그래서 한글 입력 중에도 `j`는 `j`다. 어떤 키도 승인 요청을 결정하지 않는다(D19).
- 허용 · 거부(`POST /api/approvals/<id>`)는 화면에 보인 명령의 길이(`shownLength`)를 싣는다. 카드는 명령의 앞부분(개요의 머리)으로 먼저 그려지고 `GET /api/approvals/<id>`로 전체를 받는다. 허용은 전체가 카드에 온 뒤에만 눌린다. 전체를 받지 못한 카드는(오류이거나 명령이 빠진 답) 1초부터 두 배씩 30초까지 늘려 가며 다시 묻고, 그동안 거부만 받는다. 거부는 그때까지 보인 길이를 싣는다. 401이면 다시 묻지 않고, 404면 요청이 사라진 것이라 더 묻지 않는다(`approvals.js`의 `retryAfter`).
- 지시의 고침 · 취소 · 보내기 허용 · 복사 표시는 사람이 본 판(`rev`)을 함께 보낸다. 409가 오면 거절의 까닭을 `err.code.<code>`의 말로 보여 주고 지금 내용을 다시 읽는다. 코드를 그대로 보이지 않는다.
- 지시 칸(`notes.js`의 `QuickCompose`)은 칸 하나로 세 전달 시점을 보낸다(`POST …/directives {text, when, origin}`). 옮기기와 다시 넣기는 `PATCH {when, rev}`, 고치기는 같은 칸에 그 글을 올렸다가 `PATCH {text, rev, origin}`다. 고치는 동안 칸의 출처는 그 항목의 출처에서 시작해 들어온 글과 합쳐지고, 칸 위의 줄이 새 지시 때처럼 그것을 말한다. 고치는 칸을 비우면 그 항목의 출처로 돌아간다. 데스크는 고친 항목을 대기열로 되돌린다. 고치는 항목의 줄에서 데스크의 옛 글을 세션에 가게 하는 일(지금이나 턴 끝으로 옮기기, 다시 넣기, 보내기 허용)과 그 글의 복사는 고친 것을 저장하거나 고치기를 그만둘 때까지 꺼지고, 그 까닭(`nt.edit.goWait`, `nt.edit.copyWait`)을 말한다. 보류로 옮기기는 글을 붙잡아 두므로 남는다. 사람이 그 줄에서 보류로 옮긴 것은 다른 곳의 변경이 아니다: 고치기 시작한 판에서 했고 답의 글이 고치기 시작한 글 그대로면 고침은 답의 판에서 이어진다(`adopt`). 복사는 클립보드에 쓴 뒤에만 `copied`를 보낸다. 쓰던 글, 그 출처, 고치는 항목은 모듈의 `Map`에 세션마다 있다(페이지가 사는 동안만, `localStorage`가 아니다). 보내는 동안 칸에 더해진 글은 남는다(`afterSent`): 칸의 글이 보낸 글로 시작하면 그 앞부분만 지우므로, 다시 눌러도 보낸 글이 또 가지 않는다. 남은 글의 출처는 보내는 동안 `seedCompose`로 그 세션의 칸에 들어온 글 가운데 가장 덜 사람다운 출처이고, 들어온 것이 없거나 남은 글이 비었으면 직접 씀이다. 칸이 다르게 바뀌었으면 글도 출처도 그대로 둔다. 고친 것을 저장할 때도 같다: 저장한 글만 칸을 떠나고, 고치기 전에 칸에 있던 글이 돌아오며, 저장하는 동안 더해진 글(칸이 다르게 바뀌었으면 칸의 글 전부)은 그 뒤에 붙고 출처는 둘 가운데 덜 사람다운 쪽이다. 합쳐 지시 한도(4,000자)를 넘어도 자르지 않는다(아래의 넘침 줄). 나가 있는 지시와 저장은 세션마다 모듈의 `Map`(`sending`)에 있고, 돌아온 답은 그때 화면에 있는 그 세션의 칸(`composers`, 없으면 그 `Map`)에 위의 규칙을 쓴다. 그래서 보내는 사이 다른 세션을 보고 와 새로 그려진 칸도 그것이 들어갈 때까지 보내기를 끄고, 들어가면 보낸 글만 지운다. 메모 · 풀의 스니펫 · 보좌 세션의 답 · 증거 칸의 "파이프 없이 다시 검사"는 `seedCompose(sessionId, text, origin)`로 그 세션의 칸에 초안을 넣는다. 칸에 있던 글 뒤에 빈 줄을 두고 통째로 붙으며(메모도 미리 자르지 않는다), 칸이 화면에 있으면 거기에, 없으면 그 `Map`에 넣어 칸을 열 때 보인다. 지시 칸에는 `maxlength`가 없어, 어느 길로 든 글도(넣은 초안, 돌아온 저장, 붙여 넣기) 칸이 말없이 자르지 않는다. 칸의 글이 데스크가 재는 대로(라우트의 `itemText`처럼 앞뒤 공백을 뺀 `String.length`) 지시 한도를 넘으면, 칸 바로 아래 보내기 줄 위에 `role="status"`인 한 줄(`.compose-over`, `nt.compose.over`)이 몇 자 넘는지(`overBy`)와 한도를 말하고, 한도 안으로 돌아오면 사라진다. 보내기는 그대로 데스크에 가고, 데스크가 `too_long`으로 거절하면 칸 아래에 그 말이 뜨며 글은 칸에 남는다. 보내는 것은 언제나 칸의 버튼이다. 칸의 출처는 칸에 든 글의 가장 덜 사람다운 출처다: 보좌 세션, 그다음 메모와 풀, 그다음 직접 씀(`originAfter`). 빈 칸은 들어온 글의 출처를 받고, 글이 든 칸에 다른 글이 붙으면 둘 가운데 덜 사람다운 쪽이 된다. 풀의 초안은 제 출처를 지니고 들어간다(`poolOrigin`: 데스크가 초안을 세션에 넣을 때처럼 보좌 세션과 메모의 것은 그대로, 다른 것은 풀). 칸을 비우면 직접 씀으로 돌아간다. 보내는 지시는 그 출처를 싣고, 칸 위의 줄이 그것을 말한다. 풀의 초안, 대기열의 항목(지시 칸의 목록에서도, 레일의 "걸려 있는 것" 카드에서도, Flow 탭의 결정 장부에서도), 메모의 글은 `marked()`로 그린다. 칸은 표시를 그리지 못하므로, 칸(지시 칸, 메모 칸, 풀의 넣기·고치기 칸)의 글에 숨은 문자가 있으면 칸 아래 한 줄이 그 코드 포인트를 말한다(`format.js`의 `hiddenIn`). 다시 검사의 글은 가벼운 상세가 이름 붙인 실행(`evidence.unclearRun`)의 명령을 `legibleText`로 옮겨 400자까지 싣는다. 나를 기다리는 세션의 칸은 `compose.p` 대신 `waitingKey(d)`의 말(`compose.waiting.<cli|remote|other>[.if]`, `.headless`, `.approval`)을 둔다. 근거가 추정이면 `.if`다. 칸이 열려 있고 고치는 항목이 없을 때 `chainNote(d, directives)`가 보내기 줄 아래에 `role="status"`인 한 줄(`.compose-chain`)을 둔다. `directives`는 덱이 받은 건강의 `directives`(`{ chain, onStop }`)다. `onStop`이 거짓이면 턴 끝 지시가 정책이 바뀔 때까지 가지 않는다고(`compose.chain.onStop`), `chain`이 0이면 꺼져 보류된다고 말한다. 그 밖에는 사람의 마지막 프롬프트(`lastPromptTs`) 뒤에 나간(`claimedAt`) 턴 끝 항목과 대기 · 보류 중인 턴 끝 항목이 `chain`개 이상일 때 `chain + 1`번째부터 다음 프롬프트 뒤에 간다고 말한다. 건강에 `onStop`이 없으면 말하지 않는다.
- 메모(`NotesCard`)는 마지막 키에서 0.9초 뒤 저장한다. 처음이면 `POST`, 그다음부터 그 메모에 `PATCH {text, rev}`다. 칸이 쓰는 곳은 자리(`slot`) 하나이고, "새 메모"나 다른 메모의 "고치기"가 칸에 새 자리를 준다. 저장은 그 글을 친 자리를 지니고 가므로, 사람이 옮겨 간 뒤에 돌아온 저장은 제 메모에만 쓰고 칸을 다시 묶지 않는다. 옮기기 전에 기다리던 글은 옮기기 전에 제 메모로 저장한다. 저장은 한 번에 하나이고, 그사이 친 글은 자리마다 마지막 것만 기다렸다가 차례로 간다. 옮겨 간 뒤에 앞 메모의 저장이 거절되면 그렇다고 말한다. 칸이 쓰는 메모를 지우면 그 메모로 기다리던 글도 버린다. 카드가 사라지면 기다리던 저장을 바로 한다. 자리, 기다리는 저장, 나가 있는 저장은 카드가 아니라 세션의 것이다(모듈의 `memoField`, 페이지가 사는 동안). 다른 세션을 보고 와 새로 그려진 카드도 같은 자리에 쓰므로, 나가 있던 첫 저장이 돌아오면 칸은 그 메모에 묶이고 그사이 친 글은 그 메모를 고친다. 돌아온 저장이 하는 말은 그때 화면에 있는 카드가 한다. 409 `stale`이면 쓰던 글은 칸에 두고 지금 글을 읽어 사람이 고른다. 404면 메모가 다른 곳에서 지워진 것이고, 저절로 다시 만들지 않는다. 칸이 아직 그 메모에 쓰면 글은 칸에 두고 그렇다고 말하며 "새 메모로 남기기"를 내놓는다. 그동안 친 글은 저장하지 않는다. 칸에 글이 있는 동안은 "버리기"도 내놓고, 사람이 둘 가운데 하나를 고를 때까지 "새 메모"와 다른 메모의 "고치기"를 끄며 그 까닭을 칸 아래 줄과 버튼의 title로 말한다(`nt.memo.goneWait`). 칸에서 밀려난 그 글은 어디에도 남지 않기 때문이다. 칸이 다른 메모로 옮겨 갔으면 그 글을 저장하지 않았다고 말하고 새 메모로 남길지 버릴지 묻는다. 이 페이지에서 지운 메모로 가던 저장은 아무 말 없이 버린다. 디스크에서 읽은 메모의 "확인함"은 `rev`만 실은 `PATCH`다. 풀(`PoolBoard`, `PoolCard`)의 넣기 · 고침 · 지우기 · 세션에 넣기도 `rev`를 싣는다. 세션에 넣기는 데스크에 있는 글을 보내므로, 브리핑에서 고치는 초안의 줄은 세션에 넣기, 세션과 전달 시점 고르기, 지우기를 저장하거나 취소할 때까지 끈다. 세션 고르기의 이름은 `legibleText`로, 넣었다는 줄의 이름은 `marked()`로 그린다. 브리핑의 풀에서 고침은 사람이 고치기 시작한 판을 싣는다. 그사이 다른 곳에서 바뀌었으면 `stale`로 거절되고, 쓰던 글은 칸에 남고 바뀐 초안이 그 옆에 보인다. 사람은 내 글로 덮어쓰거나(지금 판으로) 바뀐 것을 받는다. 고치는 초안에 사람이 그 줄의 스니펫 단추를 누른 것은 다른 곳의 변경이 아니다: 고치기 시작한 판에서 눌렀고 답의 글이 고치기 시작한 글 그대로면, 고침은 답의 판에서 이어진다. 다른 곳에서 누른 것이나 글을 바꾼 변경은 여전히 `stale`로 거절된다. 고치는 초안이 풀에서 빠지면(다른 곳에서 지우거나 세션에 넣어서) 쓰던 글은 따로 놓인 칸에 남고, 보드가 그렇다고 말하며 새 초안으로 저장하거나(그 초안의 출처와 스니펫 여부 그대로) 복사하게 한다. 고치는 초안은 새 초안에 밀려 보이는 50개 밖으로 나가도 보드에 남는다.
- 연결 창(`clients.js`)은 `GET /api/clients`와 건강의 `you`·`watchers`·`gate`·`directives`를 읽는다. "자리를 비우면"(`awayFacts`)은 `gate`로 보는 사람 없을 때의 길(`cl.away.ask`·`.pass`·`.off`)을, `directives`로 턴 끝 지시가 어떻게 가는지(`onStop`이 거짓이면 `cl.away.onStop.off`, 참이면 `chain`의 사슬 `cl.away.chain`·`.chain.off`)를 늘 말한다. 건강에 없는 것은 말하지 않는다. 터미널 티켓은 그 창의 상태에만 두고 창을 닫으면 버린다. 토큰을 바꾸면 답의 새 토큰을 무엇보다 먼저, 같은 동기 구간에서 `centaur.token`에 넣는다. 다른 요청이 옛 토큰으로 나가 401로 화면을 잠그지 않게 하기 위해서다. 같은 주소로 연 다른 탭도 이 저장소를 함께 쓴다(아래 토큰 바꾸기).
- 데스크톱 알림(`notify.js`)은 연결 창의 스위치나 브리핑의 "알림 켜기"(D80)가 켤 때만(`setNotify(true)`) `Notification.requestPermission()`을 부른다. 페이지는 개요를 받을 때마다 수준 3 신호를 세션과 코드로 모아(`freshNeeds`) 앞의 것과 비교하고, 탭이 가려져 있으면(`document.visibilityState`) 새것마다 알림 하나를 낸다. 처음 읽은 개요는 비교의 기준일 뿐이다. 알림의 제목은 세션의 이름(`nf.title`)이고, 본문은 `notifyBody(a, s)`다: 신호의 말(`sig.<code>`)과, 질문 · 계획 검토 · 권한 요청 · 입력 대기일 때 상수 꼬리 `nf.answer`("답은 그 세션에서"), 세션의 행이 헤드리스면 `nf.answer.headless`("헤드리스 세션이라 답할 자리가 없음", 지시 칸의 `compose.waiting.headless`와 같은 뜻). 트랜스크립트의 글은 싣지 않는다(CLAUDE.md 규칙 7의 정신). `tag`가 세션마다 하나이고, 누르면 그 덱으로 간다. 알림은 관제 신호를 보내지 않는다. 모듈은 브라우저 API를 함수 안에서만 읽는다: `test/unit`이 같은 모듈을 Node에서 읽는다.
- 이 브라우저만 기억하는 것(`localStorage`): 언어와 밝기, 승인 띠를 접었는지(`centaur.band`), 너비별 레일(`centaur.rail.<너비>`), 레일 카드의 접힘(`centaur.card.<이름>`), 흐름 목록에서 펼친 접힘(`centaur.flow.opened`, 최근 200개 세션), 덱을 연 때(`centaur.looked`), 재개 명령의 셸(`centaur.shell.win`, `centaur.shell.posix`), 데스크톱 알림을 켰는지(`centaur.notify`), 브리핑의 알림 줄을 닫았는지(`centaur.notify.line`). 저장소를 쓸 수 없으면 기본값으로 돈다. 관제탑에 가는 것은 없다.

### 행위자와 경로

관제탑에서 무엇을 하는 길은 하나다. 요청마다 서버가 **행위자**를 붙이고, 등록된 **경로**가 그 행위자에게 그 일을 허락하는지 본다(D31). 누가 했는지는 이 행위자의 이름이고, 요청 본문에 적힌 `by`는 읽지 않는다.

| 행위자 (`kind`) | 무엇으로 | 이름 (`label`) |
|---|---|---|
| `page` | 실행 토큰, `x-centaur-token` | `page` |
| `console` | 관제탑을 품은 관제 터미널이 프로세스 안에서 받은 자격 증명(`auth.mintConsole`), `x-centaur-client` | 받을 때 준 이름(예: `관제 터미널`) |
| `terminal` | `terminal` 티켓을 내고 받은 자격 증명, `x-centaur-client` | 티켓을 만들 때 준 이름, 없으면 `terminal <n>` |
| `hook` | `/hook/*`. 자격 없이, `x-centaur-hook: 1`과 `Origin` 없음으로만(D16) | `hook` |
| `anonymous` | 자격이 없는 `/api` 요청. 이것을 받는 경로는 `POST /api/claim` 하나다 | — |

`--no-auth`면 모든 `/api` 요청이 `page`다. 이름은 화면에 나가므로 제어 문자와 방향 제어 문자를 빼고 40자로 자른다.

**경로.** `src/server/routes/`의 모듈마다 `routes()`가 경로 목록을 낸다. 경로 하나는 이름, 메서드와 경로(`:id` 같은 매개변수), 하는 일의 범위(`read`, `read-sensitive`, `act`, `decide`, `spend`, `admin`, `hook`), 부를 수 있는 행위자 종류, 그리고 관제탑이 루프백 밖에서도 닿을 때 돌아도 되는지(`remote`: `true`, `false`, 또는 `"workspace.remote"` 같은 정책 키)를 적는다. `createTower`가 파일 이름 순으로 모두 읽고, 같은 메서드와 경로를 둘이 가지면 관제탑이 시작하지 않는다(`runTower`가 `tower.ready`를 기다린다). 같은 자리에서는 매개변수보다 글자 그대로의 조각이 이긴다.

`/api` 요청은 이 순서로 걸러진다: `Host` 검사 → 행위자(없으면 401, 단 `anonymous`를 받는 경로는 통과) → 쓰기의 `Origin`(403) → 등록된 경로: 행위자 종류가 목록에 없으면 403 `not_allowed`, `remote`가 막는데 루프백 밖에서 닿을 수 있으면 403 `loopback_only` → 경로가 없으면 `http.js`의 예전 처리기. `/hook/*`는 훅 헤더 검사 → 등록된 경로 → 예전 처리기다. "루프백 밖에서 닿을 수 있다"는 관제탑이 루프백이 아닌 주소에서 듣거나, `--allow-host`로 루프백이 아닌 이름을 받거나(터널과 프록시의 요청은 로컬 소켓으로 들어온다), 요청한 쪽이 루프백이 아닐 때다. 경로는 `ctx`로 인덱스, 데스크, 상태, `auth`, 행위자, 정책, 본문 읽기, 변경 알림, SSE 방송을 받고, 거절은 `ctx.HttpError`에 `{ code }`를 붙여 던진다. 코드 없이 내는 거절은 세 가지뿐이다. 거절을 말로 옮기는 화면(페이지, 관제 터미널)이 만나지 않는 것(훅만 부르는 경로, 관제 터미널만 보내는 값, 화면의 컨트롤과 클라이언트가 보내지 않는 값·본문·경로), 두 화면이 상태 코드로 말하는 것(401, 하위 에이전트의 404), 그리고 `Host` 거절이다. `Host` 거절은 어떤 이름으로 연 페이지를 열어 둔 채 관제탑을 그 이름 없이 다시 띄웠을 때만 만나고, 그때는 그 이름과 그것을 받게 하는 `--allow-host`를 말하는 관제탑의 문장이 나온다. 그 목록과 저마다의 까닭은 경로 파일의 것과 `http.js`의 것 모두 `test/unit/routes.test.js`에 있고, 데스크가 코드 없이 넘기는 거절(`routes/desk.js`의 `UNCODED`)도 거기서 함께 맞춘다. 경로 파일이나 `http.js`에 목록에 없는 코드 없는 거절이 생기면 그 테스트가 실패한다. 예전 처리기도 같은 행위자를 받아 지시, 북극성, 확인함, 결정에 `{ by: 행위자 이름 }`을 넘기고, 관제 신호는 `markWatching(행위자)`로 받는다.

**티켓과 자격 증명**(`src/server/auth.js`, 모두 메모리, D32):

| | 만드는 쪽 | 수명 | 내면 |
|---|---|---|---|
| `page` 티켓 | 시작할 때의 관제탑(`--open`이면 브라우저 실행기에만), 관제탑 터미널의 `t`와 숫자, `page`나 `console`의 `POST /api/tickets` | 10분, `--open`의 것은 30초. 한 번 | `{ token }` |
| `terminal` 티켓 | 관제탑 터미널의 `t`와 숫자, `page`나 `console`의 `POST /api/tickets` | 10분. 한 번 | `{ id, credential, label }` |
| 자격 증명 | 티켓을 낸 터미널, 또는 관제 터미널(`mintConsole`) | 끊거나 토큰을 바꾸거나 관제탑을 다시 시작할 때까지 | SHA-256만 보관한다 |

- **티켓 내기**(`POST /api/claim`, 헤더 `x-centaur-ticket`): 모르는 티켓은 401 `ticket_unknown`, 만료된 티켓은 410 `ticket_expired`, 기다리는 티켓이 8개를 넘어 물러난 티켓은 410 `ticket_evicted`, 쓰인 티켓은 410 `ticket_used`이고 **경보**가 된다. 경보에는 처음 쓴 쪽과 다시 쓴 쪽(주소와 user agent)이 실린다. 같은 브라우저가 같은 링크를 두 번 열어도 경보가 되므로, 관제탑 터미널의 경보 문구는 그 경우(할 일 없음)와 다른 누가 링크를 가진 경우(처음 쓴 쪽이 토큰을 쥐었으니 토큰을 바꾸거나 관제탑을 멈춘다)를 함께 말한다. 쓰이거나 물러나거나 만료된 티켓은 그때부터 10분 동안 SHA-256 다이제스트로만 기억하므로, 그동안은 새 티켓이 몇 개 만들어져도 같은 답이 나온다. 기다리는 티켓과 기억하는 티켓이 합쳐 512개면 새 티켓은 429 `ticket_limit`이고 경보가 한 번 뜬다. 틀린 티켓이 1분에 20번 오면 1분 동안 모르는 티켓은 429 `throttled`이고, 살아 있는 티켓은 그동안에도 받는다. 추측하는 쪽이 사람의 링크를 막지 못하게 하려는 것이다. 브라우저가 `Origin`을 붙이면 `http://<Host>`나 `https://<Host>`여야 하고, 아니면 403 `origin_refused`다.
- **목록과 끊기**: `GET /api/clients`(`page`, `console`)는 자격 증명마다 종류, 이름, 만든 쪽, 붙은 때, 마지막으로 본 때, 스트림이 열려 있는지와 기다리는 티켓(티켓 자체는 빼고), 경보를 준다. `DELETE /api/clients/:id`로 끊으면 그 터미널의 다음 요청은 401이고 열린 스트림이 닫힌다. 터미널은 자기 자신만 끊을 수 있다.
- **토큰 바꾸기**(`POST /api/rotate`, `page`, `console`): 새 토큰을 부른 쪽에만 주고, 모든 자격 증명과 기다리는 티켓을 무효로 하고, 열린 SSE 스트림을 모두 닫는다. 다른 브라우저의 탭은 다시 연결하다 401을 받고 잠긴다. `centaur.token`은 브라우저 프로필 안에서도 주소(오리진)마다 따로 있다. 부른 탭과 같은 주소로 연 탭은 그것을 함께 두므로 다시 연결할 때 새 토큰을 싣고 잠기지 않는다. 같은 브라우저라도 다른 주소로 연 탭은(관제탑은 `localhost`, `127.0.0.1`, `[::1]`을 모두 받는다) 다른 브라우저의 탭처럼 잠긴다. 토큰을 바꾸는 창의 문구도 그렇게 말한다. 경보로 남는다.
- **경보**는 SSE `alarm`으로 페이지와 붙은 터미널에, `log`로 관제탑의 터미널에 간다. 페이지는 머리글 아래에 배너로 띄우고(같은 종류는 하나, 최근 셋까지) 연결 목록을 열 수 있게 한다. 경보에는 티켓이나 토큰이 없다.
- `GET /api/health`는 부른 쪽이 누구인지(`you`), 데스크가 행위자별 관제 신호를 갖고 있으면 그 목록(`watchers`), 정책의 `console.presenceMinutes`(없으면 2), 정책의 `directives.chain`과 `directives.onStop`(`directives: { chain, onStop }`, 읽은 정책 그대로이고 범위나 형이 틀리면 기본값 1과 참), 보좌 세션이 켜졌는지와 부른 쪽이 그 경로에 닿을 수 있는지(`assist: { enabled, reachable }`. 닿지 못하는 것은 관제탑이 루프백 밖에서도 열려 있고 `assist.remote`가 꺼진 때다)를 더 준다. 스냅샷의 건강에는 `gate`도 `directives`도 없다. 붙은 관제 터미널과 페이지가 미리보기를 묻기 전에 이것을 읽는다.

**관제탑의 터미널.** `centaur tower`와 `centaur demo`는 시작할 때 페이지 링크 하나를 만료 시각과 함께 찍는다. `--open`이면 그 대신 30초짜리 티켓을 브라우저 실행기에만 넘기고 티켓 없는 주소를 찍는다. 루프백 밖에서 들을 때 덧붙이는 `also` 주소에는 티켓이 없다. 찍히는 티켓은 모두 누가 청한 것이다. 표준 입력이 터미널이면 줄 단위로 읽는다(Ctrl-C는 그대로 시그널이다). `t`(`T`, 한글 자판의 `ㅅ`도)를 친 줄이 오면 2–9에서 무작위로 고른 서로 다른 숫자 둘을 페이지 링크용과 터미널 티켓용으로 보여 주고, 5초 안에 그 숫자 하나를 친 줄이 오면 그것을 만들어 만료 시각과 함께 찍는다. 페이지 링크는 이 기계의 주소와 `also` 주소들에 같은 티켓을 실어 찍으므로 어느 것을 열어도 한 번으로 끝난다. 숫자가 나와 있는 동안 다른 줄(빈 줄 포함)이 오면 취소하고, 5초가 지난 숫자에는 늦었다고만 알린다. 그 밖의 줄에는 키 안내만 다시 찍고 친 글은 되풀이하지 않는다. 그러니 Enter 하나나 키 하나로는 아무것도 생기지 않는다. 화면을 보지 못하고 밀어 넣은 키는 두 숫자 가운데 하나를 맞혀 한 번에 4분의 1 확률로 링크를 찍게 할 수 있지만, 그 링크는 화면에만 찍힌다. 입력은 관제탑이 그 터미널의 앞 프로세스 그룹일 때만 읽는다. 뒤에서(`&`, Ctrl-Z 뒤 `bg`) 터미널을 읽으면 SIGTTIN으로 멈춰 아무 요청에도 답하지 못하기 때문이다. 앞인지는 Linux에서 `/proc/self/stat`의 프로세스 그룹과 터미널의 앞 그룹을 견주어, 다른 POSIX에서 `ps -o pgid=,tpgid=`로 보고, 읽지 않는 동안 1초마다와 SIGCONT를 받을 때 다시 본다(bash의 `fg`는 이미 도는 작업에 SIGCONT를 보내지 않는다). Windows에서는 늘 읽는다. 관제탑을 조용히(`quiet`) 시작하는 쪽, 곧 관제탑을 품는 관제 터미널에서는 입력을 읽지 않는다. `--no-auth`면 키를 읽지 않고, 시작할 때 인증이 꺼졌다고 경고한다. `runTower()`가 돌려주는 `url`은 읽을 때마다 새 티켓 링크를 만들고, `token`은 이 프로세스 안에서만 읽힌다. 둘 다 열거되는 필드가 아니라서 그 객체를 출력해도 나오지 않는다.

## 게이트

게이트는 되돌리기 어려운 명령 앞에 사람을 세운다(P5). 알려진 위험한 표기의 목록이지 샌드박스가 아니다(D15, CHARTER 4절). 게이트 훅은 `Bash`, `PowerShell`, MCP 도구에서만 돈다(`hooks.json`의 `PreToolUse` 매처). 걸린 호출이 사람에게 가는 길(관제 여부, 기다림, 터미널로 넘기는 때)은 [승인 요청](#승인-요청)에 있다. `gateCheck(tool, input, cfg)`는 환경을 받지 않는다. 판단은 호출의 글자와 정책만으로 한다.

### 규칙

규칙은 `gate.js`의 `SHELL_RULES`(셸 명령)와 `MCP_RULE`이고, `GATE_RULE_IDS`는 그 id 목록이다(`state.js`가 `gate.disable`을 확인할 때, `doctor`가 규칙을 셀 때 쓴다). 한 id가 여러 줄을 가질 수 있다(`recursive-delete`는 두 줄). 규칙의 `why`는 영어이고 터미널의 권한 질문과 모델이 받는 거부 사유에 실린다. 승인 카드는 `i18n.js`의 `gate.why.<id>`를 화면의 언어로 보이고, 그 키가 없는 규칙(사용자가 정책에 적은 규칙)은 규칙의 `why`를 그대로 보인다. 내장 규칙을 더하면 그 키도 한국어와 영어로 더한다.

| id | 묻는 것 |
|---|---|
| `force-push` | `git push`의 `-f`, `--force`, `--force-with-lease`, `--mirror`, `+<ref>` |
| `delete-remote` | `git push --delete`, `-d`, `:<branch>`; `gh repo delete`, `gh release delete`, `gh api -X DELETE` |
| `discard-changes` | `git reset --hard`, `git clean -f`, `git checkout -- …`·`.`·`-f`, `git switch -f`·`--discard-changes`, 작업 트리를 건드리는 `git restore`, `git stash drop`·`clear`, `git branch -D` |
| `recursive-delete` | 재귀 삭제(`rm -r`·`--recursive`, `Remove-Item -Recurse`, `rd /s`, `rimraf`, `find -delete`·`-exec rm`, 재귀 목록을 받는 `Remove-Item`), `rsync --delete`, `aws s3 rb`·`rm --recursive`·`sync --delete`, `gsutil rm -r`·`rb`, `gcloud storage rm -r`, 디스크 장치로 가는 `dd of=`, `mkfs` |
| `merge-pr` | `gh pr merge` |
| `publish` | `npm`·`pnpm`·`yarn`·`cargo publish`, `yarn npm publish`, `twine upload`, `gh release create`, `docker push` |
| `infra-destroy` | `terraform`·`tofu`·`pulumi destroy`, `kubectl delete`, `helm uninstall`, `docker system prune`·`volume prune`, `gcloud`·`az`의 `delete`, `aws`의 `delete-*`·`terminate-instances` |
| `drop-data` | DB 클라이언트(`DB_CLIENTS`: `psql`, `mysql`, `mariadb`, `sqlite3`, `sqlcmd`, `mongosh`, `redis-cli`, `bq`, `clickhouse-client`, `duckdb` 같은 것)나 그것을 실어 보내는 명령(`docker`, `kubectl`, `ssh` 같은 것)이 받는 `DROP TABLE`·`DATABASE`·`SCHEMA`·`COLLECTION`, `drop()`, `TRUNCATE`, 자기 `WHERE`가 없는 `DELETE FROM`, `FLUSHALL`·`FLUSHDB`, `dropDatabase`. 읽는 법은 [데이터 삭제를 읽는 법](#데이터-삭제를-읽는-법) |
| `terminal-input` | 다른 터미널에 키를 넣는 명령. `tmux`의 `send-keys`·`send`·`send-prefix`·`paste-buffer`·`pasteb`와 tmux가 받아 주는 그 접두어(`send-k`, `send-p`, `pa`), 명령이 찍는 것을 창에 치는 `pipe-pane -I`. tmux가 명령으로 읽는 것까지 따라간다: 같은 tmux 호출에서 `;`로 이어진 명령(`\;` 앞에 빈칸이 없어도, `\; \;`처럼 사이에 빈 명령이 있어도), `if-shell`과 `run-shell -C`가 받은 명령, 표준 입력이나 넘겨받은 서술자를 읽는 `source-file`(`-`, `/dev/stdin`, `/dev/fd/3`, `/proc/self/fd/0`, 그리고 `<(…)`)과 제어 모드(`-C`)가 받는 명령, 훅(`set-hook`, 또는 훅 이름을 옵션으로 쓴 `set`·`setw`)과 `command-alias`가 이름 붙인 명령, 사람이 답하는 줄, 메뉴, 고르기 창이 사람이 누른 키로 돌릴 명령이나 틀(`confirm-before`, `command-prompt`, `display-menu`, `display-panes`, `choose-tree`, `choose-client`, `choose-buffer`. tmux 3.4의 매뉴얼과 `list-commands`에서 그런 명령은 이 일곱이다), 어느 표에든 묶은 키의 명령(`bind -n`, 기본인 접두어 표, `-T prefix`, `-T copy-mode`, `-T <다른 표>`). 틀 없는 `choose-buffer`는 그것만으로 묻는다: 기본 틀이 사람이 고른 버퍼를 붙여 넣는 `paste-buffer`다. 키 표도 사람의 것이다: `switch-client -T`는 어느 표로든(`root`도: 사람이 방금 누른 접두어 키를 버린다) 묻고, `key-table`을 `root` 아닌 표로 바꾸는 `set`도 그것만으로 묻는다(`set -g k …`처럼 옵션 이름의 접두어로 적어도): 사람이 다음에 치는 키나 모든 키가 그 표를 거친다. `run-shell`·`new-session`·`new-window`·`split-window`·`respawn-*`·`display-popup`·`pipe-pane`(`-I`가 없어도)·`detach-client -E`와 `tmux -c`가 셸로 돌리는 명령줄, tmux 명령의 낱말에 든 형식 작업 `#(…)`(상태 줄은 다시 그릴 때마다 그것을 셸로 돌린다. 작업 안의 `#(`는 줄에서 읽을 수 없어 묻는다), 옵션 값(`default-command`, `lock-command`, `#{@cmd}`로 불릴 `@` 옵션)도 셸 명령줄로 읽는다. `send-keys -X`는 복사 모드 명령을 돌릴 뿐 키를 넣지 않으므로(모드 밖이면 tmux가 거절한다) 묻지 않고, `copy-pipe-and-cancel` 같은 파이프 명령이 받는 셸 명령줄만 읽는다. 한 줄에서 표준 입력이 tmux에 넘기는 글은 그것을 읽는 `source-file -`가 몇이든 깊이마다 한 번 읽는다. 명령 이름은 tmux처럼 별칭과 다른 명령과 겹치지 않는 접두어로도 찾는다(`run`, `ru`, `pipep`, `so`, `bind`). tmux가 읽는 글에는 셸의 키워드도 앞에 붙는 실행기도 없으므로, 셸이라면 건너뛸 낱말도 명령으로 읽는다: `if`는 `if-shell`의 별칭이고 `command`는 `command-prompt`만의 접두어다. tmux 명령 안의 명령은 두 겹까지 읽는다. 그보다 깊은 곳에서 다른 명령을 넘겨받는 명령(`if-shell`, `run-shell`, `source-file`, 묶음, 훅, 옵션, 사람이 답하는 줄과 고르기 창, 셸 명령줄을 돌리는 명령, `#(`, `tmux -c`, 제어 모드)은 읽지 않고 묻는다(tmux 3.4 실측: 표준 입력·`run -C`·묶음·`\;` 뒤에서 `if true 'send-keys …'`, 두 겹 아래의 묶음, 세 겹의 `if-shell`, `run -C` 안의 `run -C`가 모두 키를 넣었다). shell.js는 `\;`에서 명령을 끊으므로, `\;`로 끝난 tmux 명령 바로 다음 명령과, 그것이 다시 `\;`로 끝나면 그다음까지만 같은 tmux 호출로 읽는다. `;`만, `&&`, 파이프, 새 줄 뒤의 명령은 셸의 것이다(tmux 3.4 실측: 접두어, `;` 낱말과 `;`로 끝나는 낱말, 빈칸 없는 `\;`과 빈 명령을 사이에 둔 `\;`, `if-shell`, `run-shell`과 `-C`, `new-window`의 명령, `pipe-pane -I`와 `-I` 없는 `pipe-pane`의 명령, `tmux -c`, 표준 입력과 `/dev/fd/3`의 `source-file`과 제어 모드, 훅, `command-alias`, 접두어를 고른 뒤의 `send-prefix`, 클라이언트가 붙은 상태 줄의 `#()`, `default-command`가 모두 키를 넣었고 `send-`는 모호해 아무것도 하지 않았다. `key-table`로 고른 표(`prefix`도)의 묶음, `confirm-before -c`, `command-prompt -1`, 메뉴, `bind -T` 뒤의 `switch-client -T`, 접두어 표의 묶음 뒤의 `switch-client -T prefix`, 사람의 창에 `copy-mode`를 건 뒤의 복사 모드 표(`copy-mode`, `copy-mode-vi`) 묶음은 사람이 친 `d`를 `a`로 바꿔 다른 창에 넣었다. `display-panes`의 틀은 사람이 친 `0`을, `choose-tree`·`choose-client`·`choose-buffer`의 틀은 Enter를 `a`로 바꿨고, 틀 없는 `choose-buffer`는 Enter에 고른 버퍼를 붙여 넣었다. `send-keys -X`는 모드 밖에서 거절되어 아무것도 넣지 않았고, `copy-pipe-and-cancel`이 받은 셸 명령은 키를 넣었다. `customize-mode`는 매뉴얼의 사용법에 적힌 틀을 받지 않았고 `find-window`는 틀이 없다. `display -p`의 `#()`와 `source-file <(…)`는 키를 넣지 않았지만 묻는다. 루트 표에 묶이는 것은 `list-keys`로 봤다). 터미널 장치에 쓰는 것도 묻는다: 리디렉션이나 `tee`·`Tee-Object`·`Out-File`·`Set-Content`·`Add-Content`, `cp`, `dd of=`로 `/dev/pts/*`, `/dev/tty*`, `/dev/console`, `/proc/<pid>/fd/*`, Windows의 `CONIN$`·`CONOUT$`(`\\.\CONOUT$`)에 쓰면 어떤 명령이든, 실려 가거나 tmux의 셸 명령 안에 있어도. 경로는 겹친 `/`, `.`, `..`를 풀어 읽는다(`//dev/pts/0`, `/dev/../dev/pts/1`). `screen … -X`의 `stuff`·`paste`·`process`와 `eval`·`at`이 싣는 그것들, `xdotool`의 `type`·`key`·`keydown`·`keyup`(명령을 잇는 줄 어디서든)과 `-`로 받는 스크립트, `ydotool type`·`key`, `wtype`, `kitty @`·`kitten @`의 `send-text`·`send-key`, `wezterm cli send-text`, `zellij action`(`ac`)의 `write`·`write-chars`, Windows의 `nircmd sendkey`·`sendkeypress`(이들은 문서로만 확인했다). PowerShell에서 SendKeys를 쓰는 첫 낱말(`$w.SendKeys(…)`, `$w."SendKeys"(…)`, `.SendKeys.Invoke(…)`, `[…SendKeys]::SendWait(…)`, `$r = …` 뒤도)과 이름이 `sendkeys`인 프로그램. 읽지 못하는 것: 파일에 든 명령(`tmux source-file <파일>`, `xdotool <스크립트 파일>`, `.vbs`·`.ahk`), 변수로 적은 장치 경로(`> "$TTY"`)와 `cp -t`로 적은 장치, 형식 수정자나 `#{E:…}`로, 또는 `set -a`로 값에 덧붙여 조각을 이어 만든 `#(`와 작업 안의 `#{…}` 변수, 다른 언어의 코드(`python -c`의 `TIOCSTI`나 장치 쓰기, `pyautogui`), 목록에 없는 도구(`xte`, `xvkbd`, `dotool`, AutoHotkey), `watch`·`script -c`·`find -exec`가 돌리는 명령, `Start-Process`로 띄운 도구, 인자로 넘긴 개체나 이름을 변수로 부른 메서드(`& { param($x) $x.SendKeys(…) } $w`, `$w.$m('y')`), `-EncodedCommand`. 끄려면 `gate.disable: ["terminal-input"]`. 협조하지만 실수하는 에이전트를 멈추는 브레이크이지 막는 장치가 아니다(D42) |
| `mcp-destructive` | 이름의 마지막 `__` 뒤를 `_`·`-`·`.`·공백과 camelCase 경계로 나눈 낱말 가운데 하나가 `MCP_VERBS`(delete, remove, destroy, drop, merge, force, publish, deploy, purge, truncate, wipe)인 MCP 도구. `delete_repository`, `removeItem`은 묻고 `deleted_items`, `undelete`는 묻지 않는다 |

git의 긴 옵션은 git처럼 어떤 접두어로든 읽는다(`--forc`, `reset --h`, `branch --d`). `--staged`의 접두어만은 읽지 않아 그런 `restore`는 계속 묻는다. 규칙마다 무엇을 할지 보고만 하는 호출(`--dry-run`, `git push -n`, `git clean -n`, PowerShell의 `-WhatIf`, 몇몇 도구의 `--help`)은 묻지 않는다. 한 줄에서 처음 걸린 규칙 하나가 답이 되고, 승인 카드에는 그 단순 명령과 명령 전체가 함께 간다.

### 명령을 읽는 법

셸 명령은 `shell.js`의 `splitCommand`가 셸이 읽는 대로 단순 명령으로 쪼개고, 규칙은 각 명령의 argv를 본다(D15). 정규식을 명령 텍스트에 대지 않는다. 명령마다 필드(`raw`, `argv`, `redirects`, `stdin`, `sep` 같은 것) 밖에 해석기가 본 것을 `shell.js`의 도우미로 꺼낸다: 히어독과 히어스트링 하나하나(`bodies`), 셸이 중괄호를 확장하는 낱말(`braced`), 명령 앞에 적힌 대입과 실행기(`stepped`), 그 명령의 낱말에서 꺼낸 명령(`holds`), 프로세스 대체로 들어오는 명령(`substituted`), 파이프로 넘기는 글(`printed`).

- 따옴표, 이스케이프, 주석, 히어독을 셸처럼 읽는다. `git push "--force"`는 강제 푸시이고 `git commit -m "git push --force"`와 `grep "DROP TABLE"`은 아무것도 아니다. bash의 `$'…'`는 bash처럼 이스케이프(`\n`, `\xHH`, `\NNN`, `\uHHHH`, `\cX` 등)를 풀어 읽는다. 그래서 `bash -c $'echo hi\ngit push -f'`는 명령 두 개이고 그 둘째가 강제 푸시다.
- 실행기(`sudo`, `doas`, `env`, `timeout`, `nice`, `nohup`, `xargs`, `npx`, `stdbuf`, `setsid` 같은 것. `shell.js`의 `LAUNCHERS`)를 자기 옵션과 함께 건너뛴다. `env -S`의 값은 GNU env처럼 쪼개 명령으로 읽는다. 명령 이름은 경로와 `.exe`·`.cmd`·`.bat`를 떼고 소문자로 본다.
- 조건 안의 명령(`if git push -f; then`), `case x in (x)`의 갈래, `coproc`, `$(…)`, 백틱, 함수 본문, PowerShell 스크립트 블록 안의 명령도 본다. 함수는 `name()`, `name(){`, `name ( ){`, `function name`, `function name(){`로 정의하고, 본문은 다음 줄에 와도 되며 그 사이의 빈 줄과 주석은 건너뛴다. 본문 뒤에 같은 줄로 이어지는 낱말은 따로 된 명령이다. PowerShell에서도 자기 스크립트 블록으로 끝나는 문장(`function`, `filter`, `if`, `foreach`, `try` 같은 것)은 거기서 끝나므로 `function f { ls } Remove-Item …`의 `Remove-Item`은 명령이다. PowerShell의 `$out = git push -f`는 `git push -f`다.
- `trap`의 처리기는 `sh -c`의 줄처럼 그 자리의 셸 스크립트로 읽는다.
- 다른 명령에 실려 가는 명령줄을 꺼내 같은 규칙으로 본다: `sh -c`·`bash -c`, `eval`, `cmd /c`, `pwsh -Command`, `Invoke-Expression`, 그리고 다른 호스트·컨테이너·사용자로 실어 가는 명령(`gate.js`의 `CARRIERS`와 `carried`): `ssh <host> <명령>`, `su -c`, `wsl`(두 가지 인용 방식으로 모두 읽는다)과 `wsl -e`, `docker`·`podman`의 `exec`와 `container exec`, `docker compose exec`·`run`, `kubectl exec … --`, `docker`·`podman run`의 이미지 뒤 명령. 운반은 세 겹까지 따라간다.
  - `run`의 이미지는 옵션이 가져가지 않는 첫 낱말이다. 표에 없는 옵션은 값을 받는 쪽과 받지 않는 쪽 두 가지로 읽고(이미지 자리 넷까지), `--entrypoint`는 명령 앞에 붙인다.
  - 셸 없이 낱말을 넘기는 운반 명령에서 이쪽 셸이 중괄호를 확장하는 낱말은 저쪽에서도 모르는 대상이다.
- 셸에 표준 입력으로 넘긴 스크립트도 그 셸의 명령줄로 읽는다(`gate.js`의 `STDIN_SHELLS`): 셸에 준 히어독이나 히어스트링(`bash <<'EOF'`, `bash <<< '…'`), 히어독으로 시작해 셸로 끝나는 파이프라인, `echo`·`printf`·`Write-Output`이나 PowerShell 문자열·히어스트링이 셸로 보내는 글, `bash -`·`sh -`, 명령 없는 `sudo -s`·`-i`·`--login`과 `doas -s`. 운반하는 명령이 저쪽 셸에 표준 입력을 넘길 때(명령 없는 `ssh`나 셸만 실은 `ssh`·`wsl`, 참으로 읽히는 `-i`를 준 `docker`·`podman exec`와 `kubectl exec`에 셸을 실은 것, `-i`를 준 `docker run`에 셸을 실었거나 명령이 없는 것, 셸을 실은 `compose exec`, `-c` 없는 `su`)도 그렇다.
- 프로세스 대체가 파이프 자리에 서면 파이프로 읽는다: `a > >(b)`와 `b < <(a)`는 `a | b`다.

### 데이터 삭제를 읽는 법

`drop-data`는 클라이언트가 실행할 수 있는 글을 모두 모아 SQL로 읽는다.

- 읽는 글: 클라이언트 명령 전체, 그것이 받는 표준 입력(히어독, 히어스트링), 그리고 파이프로 들어오는 글 전체. 여기에 조각을 더한다: 낱말 하나하나, 옵션에 붙여 쓴 값을 옵션 없이 읽은 것(`-c"…"`, `-1cDELETE…`, `-qX1c…`처럼 글자와 숫자 무리 뒤에 붙은 값, `--command=…`, `sqlcmd`의 `/Q`), 낱말을 이은 한 줄(`bq query DELETE FROM t`), 명령 앞의 대입(`Q="…" psql`), `<`의 대상, 히어독마다의 본문, `echo`·`printf`·`Write-Output`·PowerShell 문자열이 내는 글. 파이프로 넘기는 명령과, 이것들의 낱말에서 꺼낸 명령(`$(…)`, 백틱, `<(…)`)의 조각도 같이 읽는다.
- `DROP`, `TRUNCATE`, `FLUSHALL`, `FLUSHDB`, `dropDatabase`, `drop()`이 그 글 어디에든 있으면 묻는다.
- `DELETE FROM`은 문장마다 자기 `WHERE`가 있는지 본다. 주석과 따옴표 안을 지우는 법이 클라이언트마다 달라서, 평문으로 두 번(`\n` 같은 이스케이프를 공백으로 읽은 것과 적힌 그대로), PostgreSQL·DuckDB, MySQL·MariaDB, SQLite, SQL Server, BigQuery·ClickHouse의 방식으로 각각 읽고, 어느 읽기에서든 `WHERE` 없는 `DELETE`가 남으면 묻는다. 하위 질의나 CTE 안의 `WHERE`는 바깥 `DELETE`의 것이 아니다.
- `redis-cli`는 자기 명령 낱말로 본다(`redis-cli get flushall`은 읽기다). `EVAL`의 스크립트와 `--cluster call`은 통째로 읽는다.

### 재귀 삭제가 묻지 않고 지나가는 때

대상이 모두 다시 만들 수 있는 것일 때만이다(D25). `.`과 `..`을 먼저 푼다.

- 첫 성분이 빌드가 다시 만드는 디렉터리(`gate.js`의 `REBUILDABLE`)인 상대 경로: `node_modules`, `dist`, `build`, `out`, `target`, `coverage`, `.cache`, `.next`, `.nuxt`, `.turbo`, `.parcel-cache`, `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `.venv`, `venv`, `tmp`, `.tmp`.
- 임시 디렉터리 아래를 적어 쓴 경로: `/tmp`, `/var/tmp`, `/private/tmp`, `/private/var/tmp`, `/dev/shm`, macOS의 `/var/folders/<x>/<y>/T`, Windows의 `AppData/Local/Temp`와 `<드라이브>:/Windows/Temp`. 임시 디렉터리 자체와 그 바로 아래의 `*`는 아니다.

변수를 거친 대상은 늘 묻는다. 임시 디렉터리 변수도 어떻게 적었든 그렇다: `$TMPDIR/x`, `${TMPDIR:-/tmp}/x`, `${TMPDIR:?}/x`, `$RUNNER_TEMP/x`, PowerShell의 `$env:TEMP\x`. 줄을 읽는 쪽은 그 줄이 실행될 때 변수가 어떤 값인지 알 수 없다. `~`, `%VAR%`, 셸이 확장하는 중괄호(`node_modules/{,../src}`)가 든 대상도 묻는다.

### 읽지 못할 때

- 규칙이 아는 도구인데 대상을 알 수 없으면 묻는다: `rm -rf "$DIR"`, `rm -rf $(mktemp -d)`, 대상이 없는 `xargs rm -rf`. `tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT`도 묻는다.
- 읽지도 묻지도 못하는 것: 실행할 때에야 정해지는 명령 이름(`$x -rf src`), 다른 언어의 코드 안에서 일어나는 일(`python -c`, `node -e`), 세 겹을 넘는 운반, 파일의 내용(`psql -f drop.sql`, `psql < q.sql`, `cat q.sql | psql`), 앞 명령에서 넣은 변수의 값(`Q="DELETE …"; psql -c "$Q"`), 대체 안에서 `echo`·`printf`·`Write-Output`이 아닌 명령이 내는 글(`psql -c "$(cat q.sql)"`). 게이트는 세션의 작업 디렉터리를 모른다. 대상은 명령줄의 글자로만 판단하므로 `cd / && rm -rf build`는 빌드 산출물의 삭제로 읽는다([SEEDS](SEEDS.md) S11).
- 깨진 정책 파일은 `readPolicy`가 기본값으로 읽으므로 내장 규칙은 그대로 돈다. 정책을 적용하다 예외가 나면 훅은 정책 없이 내장 규칙만으로 다시 보고, 걸리면 묻는다. 내장 규칙을 보다가 예외가 나도 묻는다. 규칙에 걸린 뒤의 오류는 통과가 아니라 질문으로 끝난다(P8). 관제탑이 꺼져 있으면 어느 경우든 출력이 없다.

게이트가 놓치는 것으로 확인한 표기는 [VERIFICATION의 알려진 한계](VERIFICATION.md#알려진-한계)에 있다.

### 정책

정책은 `config.json`의 `gate`이고, 키와 값과 기본값은 [GUIDE의 정책](GUIDE.md#정책)에 있다. 파일을 읽고 형이 틀린 값을 고쳐 읽는 일은 `state.js`의 `readPolicy`가 한다. 게이트 쪽 동작은 이렇다.

- 훅이 `PreToolUse`마다 파일을 새로 읽으므로 바뀐 정책은 다음 호출부터 적용된다.
- `disable`의 id는 내장 규칙과 사용자 규칙을 모두 끈다.
- `extraRules`는 내장 규칙에 걸리지 않은 호출에만 적힌 차례로 댄다. `tool`은 도구 이름 전체에 맞추고, `pattern`은 셸 도구면 argv가 아닌 명령 텍스트에, 다른 도구면 입력의 JSON에 댄다(D15의 대가). 정규식이 깨진 규칙은 `readPolicy`가 빼고 알린다. 훅이 `Bash`, `PowerShell`, MCP 도구에서만 돌기 때문에 다른 도구를 겨냥한 규칙은 걸리지 않는다.

### 터미널에서 결정하기

관제 터미널은 다른 창 옆에 있다. 다른 창에 칠 글, 붙여 넣은 글, Claude Code에서 든 버릇(`1`, Enter, Ctrl+S)이 거기로 온다. 그래서 키 하나로는 관제 터미널 밖에서 아무 일도 일어나지 않는다(D33, D34). 키를 정하는 것은 `src/core/keymap.js`, 승인 결정은 `src/core/arming.js`, 승인 창은 `src/cli/tty/approve.js`이고, 문구는 `web/js/strings/keys.js`에 있다. 두 코어 모듈은 순수하다: 키마다 그 시각(`at`)이 따라오고 숫자는 넘겨받은 `rand`에서 나온다.

키맵:

- `KEYMAP`이 모드(관제 화면 `normal`, 편집기 `edit`, 승인 창 `approval`, 다른 들여다보기 창 `overlay`)마다 키와 명령 id를 잇고, `COMMANDS`가 명령마다 갈래를 정한다: 보기(`view`), 쓰기 시작(`open`, 아무것도 보내지 않는다), 바깥으로(`outward`), 결정(`decide`). `step()`은 키마다 할 일 하나를 돌려준다: 지금 할 명령, 열린 것(편집기, 다른 창, 숫자를 기다리는 승인 창)에 넘길 키, 확인 줄, 확인된 행동, 알림, 잠금. 도움말은 `bindings()`가 `KEYMAP`에서 만들고, 명령마다 `key.<id>` 문구가 한국어와 영어로 있다.
- 쉼: 글자나 숫자 키는 직전의 글자 키나 Enter에서 보기는 1.0초, 쓰기 시작과 바깥으로는 1.5초가 지나야 받는다. Tab, Shift+Tab, Ctrl+L, Ctrl+C처럼 글자를 치지 않는 키는 기다리지 않는다.
- 확인 숫자: 바깥으로 가는 명령(`c` 읽음 표시, `o` 페이지, `b` 브리핑, `P` 정책 변경 확인, `T` 터미널 티켓, `q`·Ctrl+C 끝내기)과 편집기의 보내기는 확인 줄을 연다. 줄은 2.5초(`CONFIRM_QUIET_MS`) 동안 아무 키도 오지 않아야 세 자리 숫자(자리마다 2–9, 무작위)를 보이고, 그 세 숫자가 바로 다음 키들로, 숫자가 보인 뒤 10초(`CONFIRM_MAX_MS`) 안에, 연달아 들어온 키나 붙여 넣은 글이 아닌 채로 와야 행동한다. 숫자가 보이기 전에 온 키는 줄을 닫고 그렇다고 알린다(`key.hint.early`). 다른 키도 취소다. 편집기에서는 취소한 그 키가 글로 들어간다(Esc와 검토 키는 빼고). 1은 쓰지 않는다(Claude Code 권한 창의 "예"). 그래서 끝내기는 `q`, 2.5초, 숫자 셋이다. 들여다보기 창의 쓰기도 `ask()`로 같은 줄을 연다.
- 편집기: Enter와 Ctrl+J는 줄바꿈이고 아무것도 보내지 않는다. 검토 키(`KEYMAP.chords.review`, 기본 Ctrl+S)는 글이 있을 때 확인 줄을 연다. Tab은 전달 시점(지금 → 턴 끝 → 보류)을 바꾸고 Esc는 초안을 남긴 채 닫는다. 편집기에서는 잠금이 걸리지 않는다.
- 잠금: 관제 화면과 승인 창에서 명령이 아닌 글자 키, 쉼 안에 온 명령 키, 연달아 들어온 키, 붙여 넣은 글, 한글 음절은 빗나간 키다. 다른 들여다보기 창(대기열, 바뀐 파일, 작업, 흐름, 브리핑, 도움말)도 같다. 창의 키는 창이 정하므로 키맵은 어느 글자가 무엇을 하는지 모른다. 그래서 창에서는 글자 키가 무엇이든 앞의 글자 키나 Enter에서 1.5초(`QUIET_ACT_MS`)가 지나야 창에 가고, 그 안에 오면 빗나간 키다. 움직이는 키(`j`·`k`, 화살표, 쪽 키, Home·End, Ctrl+N·Ctrl+P)와 닫는 키(Esc, `q`)는 기다리지 않는다. 연달아 들어오거나 붙여 넣은 `q`는 닫지 않는다. 2초 안에 두 번이면 Esc 말고 모든 키가 잠기고("입력 잠김 — 다른 창에 칠 글이 여기로 왔습니다 · Esc로 풀기"), Esc가 푼다. 창에서 잠금을 푼 Esc는 창을 닫지 않는다. 세션 목록은 예외다. 그 글자 키는 명령이 아니라 목록을 좁히는 찾기 글이므로(키맵의 `SEARCH`) 편집기에서처럼 쉼 없이 창에 가고, 한글 음절도 찾기 글로 간다. 찾기 글이 있는 동안(창의 `searching()`, `step()`의 `searching`)은 `q`도 찾기 글이고 Esc만 닫는다. 찾기 글이 없으면 `q`는 다른 창에서처럼 닫는다. 그 글은 목록을 좁힐 뿐 밖으로 아무것도 하지 않는다. 연달아 들어온 키와 붙여 넣은 글은 거기서도 빗나간 키이고, 잠금도 같다. 한글 입력기가 넘기는 것만 다르다: 입력기는 확정한 음절과 그것을 확정한 키를 함께 넘기므로, 찾기의 마지막 음절과 그것을 확정한 Enter는 한 조각으로 오거나 Enter가 15 ms 안에 따로 와서 둘 다 연달아 들어온 키다. 그래서 찾기에서는 한글 음절로만 된 연달음이 찾기 글로 가고, 그 끝에서 음절 바로 뒤 15 ms 안(`IME_COMMIT_MS`, 디코더의 `BURST_MS`와 같음을 테스트가 확인한다)에 온 Enter가 세션을 고른다. 연달음에 음절 아닌 키가 섞였으면 그 키부터 빗나간 키이고, 그 뒤의 Enter도 고르지 않는다. 괄호 붙여넣기는 무엇을 담았든 빗나간 키다.
- 한글: 한글 음절은 "한글 입력 상태 — 명령 키는 영문(한/영)으로"를 띄운다(편집기와 세션 목록의 찾기에서는 글이다). 홀로 온 자모(`ㅍ`)는 두벌식에서 그 자리의 키(`v`)로 읽지만 보기와 쓰기 시작에만 쓴다. 바깥으로와 결정은 자모를 받지 않는다.
- Enter, Space, `y`, `1`은 어느 모드에서도 결정하거나 확인하지 않는다.

승인 창:

- 기다리는 요청 하나를 그린다: 누가, 어떤 규칙에 왜, 어디서, 서브에이전트인지, 세션이 얼마나 더 기다리는지(`deadline`까지, 오른쪽 끝에 두고 자르지 않는다), 그리고 명령 전체. 명령은 페이지처럼 LF와 CRLF에서 줄을 나눠 줄마다 번호를 달고, 긴 줄은 다음 행으로 접어(`┆`, 되도록 빈칸 뒤에서) 자르지 않으며, 규칙에 걸린 부분은 명령에 한 번만 나올 때 노란색이다. 여러 번 나오면 제자리에 표시하지 않고 그렇다고 적는다(`arm.part.repeated`).
- 그리는 글자는 정해진 알파벳이다: 인쇄 가능한 ASCII, 한글 음절, 호환 자모(채움 문자 U+3164는 빼고), CJK 통합 한자와 확장 A, 가나(결합 탁점 U+3099·309A는 빼고), 전각 U+FF01–FF60은 그대로, 나머지 모든 코드 포인트는 탭, 제어 문자(홀로 선 CR 포함), 결합 문자, 조합형 자모(U+1100–11FF), 이모지, 글의 차례를 바꾸는 문자까지 `⟨U+XXXX⟩`로 보인다. 카드에서 온 글(이름, 도구, 규칙, 사유, 위치, 서브에이전트, 결정한 이, 거부 사유)도 같다. 이 글자들은 어느 터미널에서나 폭이 하나(1칸 또는 2칸)라서 "명령 전체를 보았다"와 `shownLength`는 그린 것으로 센다. 창 자신의 문구는 이 알파벳 밖의 글자를 2칸으로 세어(모호한 폭을 넓게 그리는 터미널), 8칸 이상의 어느 폭에서도 행이 `cols − 1`을 넘지 않는다. 그래서 명령의 어떤 바이트도 터미널을 조종하지 못하고 명령은 실행되는 차례대로 읽힌다(D26). 머리만 있고 명령 전체가 아직 오지 않은 요청에는 아무것도 결정할 수 없다(D41).
- `a`(허용)나 `d`(거부)는 카드가 그려지거나 바뀐 지 0.8초 뒤, 어떤 키든 마지막 키에서 1.5초 뒤, 혼자 친 키일 때(연달아 들어온 키, 붙여 넣은 글, Alt 조합이 아닐 때), 터미널이 초점을 알려 주면 초점이 있을 때만 준비된다. 허용은 명령의 모든 부분이 한 번씩 화면에 나온 뒤에만 준비된다. 끝으로 건너뛴 것은 읽은 것이 아니다. 2.5초(`CODE_QUIET_MS`) 동안 키가 없어야 창이 세 자리 숫자(자리마다 2–9)를 보이고, 그 세 숫자가 바로 다음 키들로 5초(`CODE_MAX_MS`) 안에 와야 결정된다. 그 전에 온 키, 다른 키, 초점 잃음, 시각 없는 키는 준비를 푼다. 그래서 허용은 `a`, 2.5초, 숫자 셋이다. 숫자가 셋인 까닭은 아래 시뮬레이션의 상한이다.
- 결정은 준비된 카드의 것이다. 준비할 때 그려진 카드의 id, 명령 글(문자열), 온전한지를 적어 두고(`armedCard`, `armedCommand`, `armedWhole`), 숫자는 그때 화면의 카드가 셋 모두 같을 때만 받는다. 목록이 바뀌어 그 카드가 자리를 옮기거나 사라지면 준비가 풀린다. 같은 개체가 제자리에서 바뀌어도(다른 명령, 머리로 돌아감) 결정되지 않는다. 목록이 다시 오거나 창이 다시 그려지기 전이라도 그렇다. 그려진 것과 다른 명령에는 `a`·`d`도 준비되지 않는다. 거부 사유는 `n`으로 편집기에 쓰고 그 사유는 `n`을 누른 카드의 것이다. 검토 키를 누르면 그 카드가 화면에 있을 때만 거부가 준비된 채 창으로 돌아온다. 편집기에 친 키도 쉼을 다시 센다(`typed()`).
- 카드가 바뀌거나, 목록에서 자리가 바뀌거나, 같은 id 아래 명령이 바뀌거나, 명령 전체가 머리 대신 들어오거나, 창이 다시 열리거나 크기가 바뀌면 다시 0.8초를 기다린다. 같은 id 아래 명령이 바뀌면 본 범위도 처음부터 다시 센다. 보던 요청이 목록에서 사라지면 그렇다고 말한다.
- 결정이 준비될 때와 보내기 바로 전에 창 전체를 지우고 다시 그린다(`repaint`). 그래서 다른 프로세스가 그 전에 창에 한 번 써 둔 가짜 화면은 숫자가 나오기 전에 지워지고, 보내는 순간 화면에는 실제 카드가 있다. 창에 계속 다시 쓰는 프로세스와, 이미 가짜 화면을 보고 내린 결정은 막지 못한다.
- 결정은 거부 사유와 보인 명령의 길이(`shownLength`)를 싣고 관제 터미널의 포트로 간다. 보인 길이는 창이 그린 쪽들이 덮은 글자 수다. 허용은 전체를 본 뒤에만 무장하므로 명령의 길이이고, 첫 쪽만 보고 한 거부는 그 쪽까지다. 같은 카드의 명령이 바뀌면 그 전에 본 것은 세지 않는다. 문이 409로 이미 결정됐다고 답하면 창은 누가 결정했는지 보이고 더는 받지 않는다. 다른 거절은 그 코드의 문구로 보인다.

잘못 친 글의 시뮬레이션(`test/unit/wrongpane.test.js`)이 이 규칙을 실제 `step()`, `press()`, 승인 창으로 몬다. 글 모음은 저장소의 README, `docs/`, CLAUDE.md, `i18n.js`와 16진 해시, `a5ee4` 같은 짧은 토큰이다. 그 안에서 무작위로 고른 200자를 키 사이 평균 120·150·400·800ms(로그 정규, σ 0.45)로 치고, 끝에 버릇(없음, Enter, Ctrl+S 한 번·두 번, Ctrl+C 두 번)을 붙인 에피소드를 조건마다 1,000개(`WRONGPANE_EPISODES`), 승인 창을 연 채로 둔 조건까지 28,000개 돌려 행동이 0인지 본다. 난수는 배정밀도에서 정확한 생성기(mulberry32)라 짧은 주기로 같은 에피소드를 되풀이하지 않는다. 확인 숫자를 뺀 같은 모델은 행동해서(400ms·Ctrl+S 두 번에서 1,000개 가운데 100개 남짓. 글 모음은 문서를 따라 바뀌므로 수도 바뀐다), 이 시험은 실패할 수 있다. 조건마다 35,715개, 모두 1,000,020개를 돌려도 행동은 0이었다(실측, Linux, Node 22). 같은 파일이 표본 없이 글의 모든 시작점에서 행동할 확률의 상한도 계산한다. 글 모음, 해시만, 무작위 16진(시드 둘)을 따로 세고, 네 속도 모두에서 버스트 하나에 1e-6 아래여야 한다. 가장 나쁜 글은 무작위 16진이다: 버스트의 첫 키는 언제나 쉼 뒤에 온 키라서, `a`–`d` 다음에 2–9가 이어지는 자리마다 결정이 시작될 수 있다. 800ms에서 글 모음은 2.7e-8(글 모음은 문서라서 문서와 함께 조금씩 움직인다), 해시만은 3.0e-7, 무작위 16진은 5.0e-7(다른 시드 4.9e-7)이고, 400ms 이하는 그보다 두 자리 넘게 작다. 숫자가 둘이면 무작위 16진이 800ms에서 7.8e-6으로 넘으므로 숫자는 셋이다. 상한이 실패할 수 있다는 것도 같은 시험이 보인다: 숫자 하나를 키 0.4초 뒤에 받는 규칙은 글 모음 800ms에서 1.5e-3이다. 한계: 자모, 화살표, 편집기의 Tab은 글 모음에 없다.

## 정제된 터미널

`centaur watch`는 Claude Code 터미널 옆 창에서 세션을 따라가며 사람이 읽을 크기로 흘려 보인다(D30). 관제탑과 같은 인덱스와 코어로 같은 트랜스크립트를 읽고, 상태 디렉터리에 아무것도 쓰지 않는다. 무엇이 새 소식인지는 `src/core/feed.js`가 데이터로 정하고(입출력도 시계도 없다), `src/cli/lines.js`가 박자를 줄로 옮기고, `src/cli/watch.js`가 그린다. 상태·증거·신호·시간과 사람의 글을 한 줄로 말하는 법은 모든 화면이 함께 쓰는 `web/js/words.js`에, 문구는 페이지와 같은 `web/js/i18n.js`(와 그것이 가져오는 `web/js/strings/feed.js`)에 있다. 옵션과 줄마다의 표식은 [GUIDE](GUIDE.md#정제된-터미널-centaur-watch)에 있다.

### 무엇을 따라가나

- **읽는 범위**(D69, `src/cli/scope.js`): 인덱스에 프로젝트 폴더의 거르개(`projects`)를 준다. `--all`이면 거르개가 없고, `--session`이면 그 id이거나 그 글자로 시작하는 트랜스크립트를 가진 폴더(`projectsHolding`, 아직 없으면 거르개 없음)다. 그 밖에는 `projectsOf(roots, cwd)`다. 선 폴더를 Claude Code처럼 이름 지어(영문자(ASCII)와 숫자가 아닌 문자는 모두 `-`, GROUND-TRUTH §1) 그 이름이거나 그 이름 뒤에 `-`가 붙은 프로젝트 폴더를 받는다. 그래서 그 아래 폴더와 워크트리(`<저장소>/.claude/worktrees/<이름>`)의 것도 든다. 200자 이상인 이름은 Claude Code가 자른 앞 200자로 견주고, Windows 경로는 대소문자를 가리지 않는다. 받는 폴더가 없으면 위 폴더로 올라가며 받는 것이 있는 가장 가까운 폴더의 거르개를 쓴다. 걸음은 루트(드라이브의 `C:\`, 공유 폴더의 `\\server\share\`, POSIX의 `/`)에 닿기 전에 멈춘다. 루트의 거르개는 제 이름(`C--`) 하나만 받아 아래 폴더의 프로젝트를 받지 못하기 때문이다. 끝내 없으면 거르개가 없고 모두 읽는다. 선 폴더는 지금 디렉터리다. 절대 경로는 적힌 그대로 쓴다(`watchFolder`): Windows에서 `/work/shop-api`를 다시 풀면 드라이브가 붙어 다른 프로젝트 이름이 된다. 영문자와 숫자가 아닌 문자가 모두 `-`라서 이름으로는 아래 폴더와 형제를 가르지 못한다: 경로 뒤에 영문자나 숫자가 아닌 문자(한글도 그렇다)로 이어지는 형제(`/work/shop-api`의 `/work/shop-api-v2`, `/work/shop-api.old`)도 걸리고, 이름 길이가 같은 비ASCII 폴더(`/work/결제`와 `/work/中文`)는 같은 이름이 되며 그 형제(`/work/서비스`)도 앞부분으로 걸린다. 읽기는 그만큼 늘고, 따라가기는 아래의 폴더 규칙이 거른다. 이 판단은 디렉터리 목록만 보고 트랜스크립트를 열지 않는다. 출력이 터미널이고 `--once`가 아니면 처음 읽는 동안 맨 아래 줄이 무엇을 읽는지 말한다("세션 n개를 읽는 중 (x MB)…", `readingOf`: `--days` 안에 움직인 세션과 그 서브에이전트 파일의 바이트).
- 프로세스 안에 자기 인덱스를 만들고 관제탑과 같은 주기로 읽는다: 1초마다 최근 세션, 10번째마다 디렉터리 전체. 데스크는 읽기 전용이라 저널만 읽는다. 회차마다 따라가는 세션의 지시·북극성 파일과 승인 저널을 `State.stamp`(시각·크기·장치·파일 ID, 모두 온전한 수로. [이어 읽기](#인덱스)의 까닭)로 보고, 바뀐 것만 다시 읽는다(`Desk.reread`). 다시 읽은 세션은 상세도 다시 읽는다. 그래서 옆에서 도는 관제탑이 넣고 전달하고 보류한 지시와 결정한 승인은 1초 안에 보인다. 관제탑의 메모리에만 있는 기다리는 승인 요청은 관제탑이 쓴 `glance.json`(`readGlance`, 아래)에서 세션과 규칙과 시각(`since`, `deadline`)만 읽는다. 따라가는 세션의 요청은 아래처럼 그 세션의 것으로 말하고, 따라가지 않는 세션의 요청은 그 세션을 나를 기다리는 다른 세션으로 센다(아래). 명령은 그 파일에 없다(D6, D30, D44). 요청마다(세션, `since`, 규칙) 한 번 "⚑ 관제탑이 승인을 기다립니다" 줄을 찍고, 기다리는 동안 맨 아래 줄 앞에 그 수와 첫 요청의 규칙과 남은 시간을 붙인다. 요청이 기다리는 세션은 머리줄, 실시간 줄, 여러 세션의 상태별 수에서 나를 기다림이다: 관제 터미널의 꼬리말과 같은 함수(`footer.js`의 `waitingOf`: 코어의 `approvalStatus`와 그 상태에 서는 신호 `needsYouSignal`)로 그 세션의 가장 이른 요청부터 말하므로, 승인 줄 곁에 "작업 중"이 서지 않는다. 파일이 없거나 오래됐으면 아무것도 보이지 않고, 세션은 트랜스크립트가 말하는 상태로 보인다.
- 따라갈 세션:
  - 기본: 시작한 디렉터리나 지금 있는 디렉터리가 이 폴더 안이고, 프로세스가 살아 있거나 12시간 안에 움직인 세션. 이 폴더의 가장 최근 세션은 오래됐어도 넣는다.
  - `--session <id>`: 그 id이거나 그 글자로 시작하는 세션.
  - `--all`: 프로세스가 살아 있거나 12시간 안에 움직인 모든 세션.
  - `--session`이 아니면 기록이 없는 세션과 보관된 세션은 넣지 않는다. 새로 범위에 든 세션은 그 회차부터 따라간다. 범위를 벗어난 세션(살아 있지도 12시간 안에 움직이지도 않았고, 폴더의 가장 최근 세션도 `--session`의 세션도 아닌 것)은 기억과 함께 놓고 흐린 한 줄(`w.dropped`, "… 따라가기를 멈춤 · 12시간 넘게 움직이지 않음")을 찍는다. 다시 움직이면 `hello`부터 다시 따라간다.
- 회차마다 세션 모델이 바뀐 횟수(`rev`), 상태와 이유와 그 시작, 증거, 맨 아래 줄이 말하는 수(실행 중·실패한 서브에이전트, 실행 중·상태를 모르는 작업: `liveCountsKey`, 관제 터미널의 열쇠도 같다. 작업은 트랜스크립트에 새것이 없어도 시계만으로 상태를 모름이 된다), 대기 중인 지시 수, 주의 신호를 한 열쇠로 접어 앞의 것과 비교한다. 같으면 맨 아래 줄만 시계와 레지스트리로 고친다. 다르거나, 가진 상세에 자기 트랜스크립트로 일하는 서브에이전트가 있고 마지막으로 읽은 지 10초(`AT_WORK_EVERY_MS`)가 지났으면 세션 상세를 다시 읽어 `viewOf`로 `observe`에 넘긴다. 그런 서브에이전트는 시계만으로 조용해지는데(기록이 없어 열쇠가 바뀌지 않는다) 행은 조용한 백그라운드 서브에이전트도 일하는 것으로 세므로(`agentAtWork`), 상세만이 그것을 말한다. 트랜스크립트가 없는 서브에이전트(결과가 아직 없는 포그라운드 호출, 파일이 아직 없는 백그라운드 호출)는 시계로 바뀌지 않고, 바뀌면 부모의 트랜스크립트가 말해 열쇠가 바뀌므로 그 때문에 다시 읽지 않는다(`lines.js`의 `clockMovesAgents`). 관제 터미널도 같은 규칙이다.
- 따라가지 않는 세션 가운데 살아 있거나 12시간 안에 움직인 것도 회차마다 상태만 본다. 세션 모델이나 레지스트리가 바뀌었을 때, 그리고 10회차마다(조용히 시작되는 기다림이 있다) 요약을 다시 만든다. 그 요약이 나를 기다림이거나 관제탑의 한눈이 요청이 기다린다고 말하는 세션(읽기 전용 인덱스의 행은 관제탑의 요청을 보지 못한다, D30)이 나를 기다리는 다른 세션이다. 관제탑의 한눈은 이 창이 읽지 않는 프로젝트의 세션도 알므로, 거기서 요청이 기다리거나 나를 기다리는 세션도 센다. 한 세션은 한 번만 센다. 그런 세션이 하나 새로 생기면 한 줄을 찍는다: "⚑ 다른 세션 n개가 나를 기다림: refund-api 질문 9분 · release-cleanup 승인 대기 force-push 5분". 세션마다 이름(행이나 한눈의 `label`), 까닭(관제탑의 요청이면 "승인 대기"와 그 규칙, 아니면 가장 급한 신호의 말), 기다린 시간이고, 오래 기다린 것부터다. n은 지금 나를 기다리는 그런 세션의 수다. 좁으면 끝에서부터 자르고 ⚑는 남긴다.
- `--demo`는 임시 디렉터리에 데모 함대를 쓰고 한 세션을 4초마다 움직인다. 끝날 때 그 디렉터리를 지운다.

### 무엇이 새 소식인가

`observe(mem, view, { depth, checks, extraRules })`는 세션마다 부르는 쪽이 들고 있는 기억(`newMemory()`)과 지금의 세션을 비교해, 그 사이에 생긴 일을 박자(beat)의 목록으로 낸다. `view`는 인덱스의 세션 상세를 `src/cli/lines.js`의 `viewOf`가 옮긴 것이다. 상태·주의·스토리·증거에 더해 서브에이전트 행(`agents`), 작업(`jobs`), 데스크의 지시(`directives`), 승인 요청(`approvals`)과 끝난 승인(`approvalsDecided`), 사람이 붙인 이름(`name`, `nameSource`), 세션의 셸 명령(`commands`: `shell.js`가 판정한 대로, 트리를 바꾸는지 `mutating`을, 600자를 넘어 잘렸는지 `cut`을 단 것)을 싣는다. 이 가운데 인덱스나 데스크가 아직 내지 않는 필드는 없는 채로 오고, 그러면 그 박자도 없다.

| 박자 | 언제, 무엇 |
|---|---|
| `hello` | 세션을 처음 볼 때. 이름(`labelOf`), 제목, 프로젝트, 브랜치, 상태, 북극성(글자가 넷 이상일 때만) |
| `turn` | 턴이 열릴 때. 사람의 프롬프트(글 전체. 줄로 옮길 때 첫 줄과 `↵+n`), 사람이 시작하지 않은 턴이면 그 종류(백그라운드 작업이 깨웠으면 그 작업이 끝난 모양 `status`도), 이전 대화에서 이어진 작업 |
| `wake` | 사람이 시작하지 않은 작은 턴이 끝났을 때, 그 턴 대신 하나. 작은 턴은 아무것도 바꾸지도 실패하지도 않은 턴이다: 도구 호출이 둘 이하이고 그중 오류가 없고, 성공한 Edit·Write가 없고, `analyzeCommand`가 트리를 바꾼다고 본 셸 명령(`commands`의 `mutating`), 게이트의 기본 규칙이 묻는 셸 명령(`gateCheck`를 Bash로도 PowerShell로도 본다. 정책이 끈 규칙도 본다), 게이트의 MCP 규칙(`mcp-destructive`)이 이름으로 묻는 도구, 정책이 더한 규칙(`gate.extraRules`, `observe`의 `extraRules`)이 묻는 셸 명령이나 이름을 대는 셸 아닌 도구(세션 모델은 그런 도구의 입력을 갖지 않아 규칙의 패턴을 읽을 수 없으므로, 이름을 대면 묻는 것으로 본다), 세션 모델이 다 담지 못하고 자른 셸 명령(`cut`, 600자 넘음)이 그 턴의 줄 안에 없고(`commands`가 없는 view에서는 셸 명령이 하나라도 있으면 작은 턴이 아니다), 그 턴의 줄 안에서(서브에이전트의 것은 그 턴의 시간 안에서) 이 세션의 트리에서 돈 검사가 결과와 상관없이 없다. 마지막 턴이면 증거(상태와 그 뒤 변경 수)가 사람이 마지막으로 본 것, 곧 마지막 `end` 줄이 말한 것(아직 없으면 처음 볼 때의 것)과 같아야 하고(서브에이전트의 변경은 증거로만 보인다), 실패로 끝나거나 사용 한도로 멈추지 않았어야 하며(`turn_failed`, `rate_limited`), 답을 기다리는 질문도, 사람을 부르는 신호나 등급 2 이상의 경고도 없어야 한다. 하나라도 어기면 `turn`부터 다 말하고 끝 줄이 접혔을 것을 말한다. 처음 볼 때의 마지막 턴은 접지 않는다: 사람이 와서 보는 턴이고, 그 증거와 견줄 앞의 것이 없다. 끝나기 전에는 아무것도 말하지 않고, 그 사이 커지면 `turn`부터 다 말한다. 깨운 것(`ci_review`, `monitor`, `restart`, `task_done`, `peer`, `schedule`, `other`. `task_done`이면 `status`도), 보고의 첫 문장, 걸린 시간, 그리고 마지막 턴이 사람에게 차례를 넘겼으면 `end`처럼 `yourTurn` |
| `phase` | 의도가 정해졌을 때: 그 아래에서 작업이 시작됐거나, 다음 국면이 이어졌거나, 턴이 끝났을 때. 사람의 말(턴 도중에 넣은 메시지 `steer`, 턴 끝에 넣어 둔 말이 훅으로 들어간 `directive`)과 컨텍스트 압축은 곧바로, 깊이와 상관없이. 사람의 말에는 글 전체(`text`)가 붙는다. 같은 턴에서 바로 앞 국면과 제목이 같은 국면은 말하지 않고, 그 국면의 `done`이 `times`(몇 번째인지)를 싣는다 |
| `done` | 국면이 끝났을 때(다음 국면이 시작됐거나 턴이 끝남). 도구 종류별 호출 수, 고친 파일 이름 셋까지, 오류 수, 걸린 시간, `quiet: { masked, elsewhere }`(그 국면 사이에 돈, 아무것도 증명하지 못한 검사의 수. `checks: 'all'`이면 없음), `times` |
| `check` | 증거의 실행 하나가 처음 보일 때. 기본(`checks: 'proof'`)으로는 이 세션의 트리에서 통과하거나 실패한 것만 말하고, 결과가 가려졌거나 다른 트리에서 돈 것은 기억만 하고 `done.quiet`에서 센다. `checks: 'all'`이면 모두 말한다. 통과했으면 검사 자신의 명령(`checkOf`)으로, 실패했거나 가려졌으면 그 명령이 시작하는 줄(`run.checkLine`, [무엇이 검사인가](#무엇이-검사인가))로 부르고, 결과, 다른 곳인지, 서브에이전트가 돌렸는지를 붙인다 |
| `agent` | 서브에이전트가 시작했을 때(`start`), 조용해졌을 때(`quiet`, 한 번만), 아무도 보증하지 않게 됐을 때(`unknown`), 끝났을 때(`end`: 완료, 실패, 중지). 한 회차의 시작, 상태 모름, 끝은 각각 한 박자에 모인다. 에이전트마다 id, 맡긴 일, 종류, 백그라운드인지, 속한 실행과 단계, 상태, 걸린 시간, 도구·오류 수, 마지막 말. 피드가 모르는 상태는 `run`처럼 `unknown`이다: 인덱스의 `unknown`(`statusCtx`가 자기 트랜스크립트가 여기 없는 백그라운드 에이전트를 아무것도 보증하지 않을 때 그렇게 둔다)과 다른 버전이 쓰는 말. 결코 실행 중이라고 말하지 않는다: 실행 중이거나 조용하던 것이 `unknown`이 되면 한 번 말하고, 처음 볼 때부터 `unknown`이면 `start`가 아니라 `unknown`으로 말한다. `unknown`에서 다시 실행 중이 되는 것은 말하지 않는다(다시 `unknown`이 되면 또 말한다). `basis`는 시작, 조용함, 상태 모름이 `inferred`(실행 중·조용함은 서브에이전트 트랜스크립트가 움직이는지로 추정한다), 끝이 `observed`다. 그래서 시작과 조용함의 줄에는 `(추정)`이 붙고, 상태 모름의 줄에는 끝난 기록도 도는 프로세스도 없다는 말이 붙는다. 상태 모름에는 시각이 없다. 턴 깊이에서는 백그라운드 에이전트만 |
| `run` | 워크플로 실행(`jobs.runs`)이 처음 보일 때(`start`), 한 단계의 에이전트가 모두 끝났을 때(`phase`), 끝났을 때(`end`). 상태는 작업이 읽은 그대로(`jobsOf`)이고, `basis`는 기록·알림·재시작 알림에서 본 것이면 `observed`, 일지나 살아 있는 프로세스로 짐작한 것이면 `inferred`다(`observedBasis`). 아무도 보증하지 않는 실행은 `unknown`으로 오고, 결코 실행 중이라고 말하지 않는다. 실행 중이던 것이 `unknown`이 되면 `end`로 그렇게 말한다. 재시작이 이름 지은 실행은 `lost`로 끝나고, 처음 보일 때 이미 잃은 것이면 시작이 아니라 끝으로 한 번 말한다. 모름으로 끝을 말한 실행을 뒤의 재시작 알림이 이름 지으면 잃음으로 한 번 더 말한다. 이어 띄운 실행은 띄운 호출마다 따로 따라간다(실행 id와 작업 id): 끊긴 호출과 이어 띄운 호출이 한 실행 id로 섞여 지난 끝을 첫 화면이나 매번 다시 말하지 않는다 |
| `directive` | 데스크의 지시가 한 단계 옮겨 갈 때마다 한 번: `queued`(대기·전달 중), `delivered`(어느 훅 지점에서), `held`(왜), `draft`(관제탑 재시작으로 디스크에서 돌아온 것이면 `fromDisk`), `stale`, `undelivered`, `failed`. 언제 전달할지(`when`), 어디서 왔는지(`origin`), 누가 넣었는지(`by`), 사람의 글 |
| `approval` | 이 세션의 승인 요청이 들어왔을 때(`requested`: 규칙과 명령의 앞 200자), 그리고 끝났을 때 한 번: `allowed`·`denied`(누가, 거부 사유), `withdrawn`(터미널로 넘어간 이유), `passed`(보는 사람이 없어 `gate.whenUnwatched: "pass"`로 비켜선 것. "관제탑이 결정하지 않음"과 그 까닭), `expired`. 기다림 하나는 먼저 보인 쪽이 한 번 말한다: 요청이 보이면 요청의 줄이, 보이는 요청 없이 `approval` 신호(이 세션의 요청 하나가 기다린다는 것만 말한다)가 먼저 오면 그 신호가. 보이는 요청이 기다리는 동안에는 신호를 따로 말하지 않는다. 세션이 그동안 레코드를 써서(백그라운드 서브에이전트의 명령이 기다릴 때처럼) 신호의 시작 시각이 바뀌어도 그렇다. 먼저 말한 신호가 이어지는 동안에는 그 신호를 다시 말하지 않고, 그 뒤 처음으로 요청을 보는 회차의 기다리는 요청도 다시 말하지 않는다. 끝은 어느 쪽이든 말한다 |
| `signal` | 사람을 부르는 신호(`question`, `plan`, `permission`, `approval`, `waiting`, `maybe_blocked`), 같은 실패(`error_loop`), 컨텍스트(`context_high`), 변경 없이 실패한 검사(`check_failed`) |
| `end` | 턴이 끝났을 때: 앞 턴, 중단된 턴, 또는 맺는 글(보고)을 남겼고 세션이 작업 중도 나를 기다림도 아닌 마지막 턴. 보고 없이 조용해진 턴은 다음 턴이 열릴 때 끝난다. 레지스트리가 없어 긴 생각이 쉬는 중으로 읽혀도, 레지스트리가 새 프롬프트 아래에서 아직 쉬는 중이라 해도 끝나지 않는다. 보고의 첫 문장, 실패 여부, 파일·도구·오류 수와 걸린 시간. 마지막 턴이면 증거 상태와 마지막 검사와 그 뒤의 변경 수, 그리고 사용 한도로 멈췄으면(상태의 이유가 `rate_limited`) 풀리는 시각(`until`, 기록이 말하지 않으면 `null`). 작은 깨어난 턴은 `end` 대신 `wake` 하나다 |
| `skipped` | 처음 볼 때 앞에서 건너뛴 국면 수 |

- 처음 볼 때는 마지막 턴부터 말한다. 앞 턴은 모두 말한 것으로 치고, 마지막 턴은 작은 깨어난 턴이어도 `turn`부터 다 말하되(끝 줄이 증거와 그 뒤 변경 수를 말한다) 국면이 여섯(`CATCH_UP_PHASES`)을 넘으면 마지막 여섯만 말하고 건너뛴 수를 남긴다. 말하기 시작한 자리보다 앞에 돈 검사, 그 앞에 시작했거나 이미 끝난 서브에이전트, 그 앞에 시작한 실행, 이미 전달되거나 무효가 된 지시, 이미 끝난 승인도 지난 일로 친다. 아직 사람의 손에 있는 것(대기·보류 중인 지시와 초안, 기다리는 승인 요청)은 말한다.
- 의도는 그 아래에서 작업이 시작돼야 말한다. 빈 국면은 모델이 이름을 바꿀 수 있기 때문이다.
- 말한 것은 다시 말하지 않는다. 턴마다 연 것, 말한 국면 수, 요약한 국면 수, 되풀이된 제목의 횟수, 끝의 모양을 기억하고, 검사는 줄 번호(서브에이전트의 검사는 에이전트·시각·명령)로, 신호는 코드마다 시작 시각과 등급으로, 서브에이전트는 id마다 상태와 조용함을 말했는지로, 실행은 상태와 끝난 단계로, 지시와 승인은 id마다 마지막으로 말한 단계로 기억한다. 목록에서 사라진 서브에이전트·실행·지시·승인은 잊는다. 그래서 기억은 세션이 가진 것보다 커지지 않는다. 사람을 부르는 신호는 기다림마다 한 번 말한다(시작 시각이 바뀌면 새 기다림이다). 경고(같은 실패, 컨텍스트)는 이어지는 동안 한 번 말하고 등급이 오를 때만 다시 말한다. 그 시작 시각은 작업 중인 세션의 레코드마다 바뀌기 때문이다. 사라졌다 다시 나타난 신호는 새로 말한다. 끝은 중단이면 한 번, 아니면 보고의 줄마다 한 번 말한다. 턴이 끝난 뒤 이어져 그 보고가 국면으로 돌아오면 다시 말하지 않는다. 처음 볼 때의 증거(상태와 그 뒤 변경 수)를 기억하고 마지막 턴의 `end`가 증거를 말할 때마다 그것으로 바꿔, 깨어난 턴을 접을지 볼 때 견준다.
- 국면의 `quiet`는 회차마다 증거의 실행을 한 번 훑어, 증명하지 못한 검사의 줄(서브에이전트의 것은 시각)을 정렬해 두고 국면마다 이분 탐색으로 센다. 세션이 길어져도 한 회차의 일은 실행과 국면의 수에 비례한다.
- 박자는 트랜스크립트의 줄 자리로 늘어놓는다. 줄이 없는 것(서브에이전트의 검사, 끝과 조용함, 실행, 지시, 승인, 신호)은 그 회차의 맨 뒤에 이 순서로 온다. 서브에이전트의 시작은 그것을 띄운 도구 호출의 줄에 온다.
- `--all`은 턴 깊이로 읽는다: 턴, 사람의 말, 백그라운드 에이전트와 실행, 지시와 승인, 신호, 끝만 말한다. 검사는 끝 줄의 증거가 대신한다.

`story.js`는 세션 모델의 `{ k: 'D', l, t, hook, directives: [{ id, text }] }` 이벤트, 곧 훅이 넘긴 "넣어 둔 말"을 그 턴 안의 `directive` 국면으로 연다. 이 모양은 `session.js`가 Stop 이어짐 하나(지시 표식이 든 `hook_blocking_error` 첨부와 isMeta "Stop hook feedback" 레코드는 한 이어짐이다)마다 한 번 내는 계약이다. 지시마다 국면 하나를 넘긴 차례대로 열고(한 이어짐에 여덟까지), 표식을 뺀 사람의 글이 제목과 `text`가, 지시 id가 `directives`, 훅 이름이 `hook`이 된다. 그 뒤에 모델이 한 말은 턴 도중의 메시지 뒤에서처럼 마지막 지시 국면의 `note`가 된다. 앞의 보고는 보고로 남고, 사람의 말은 보고나 의도로 접히지 않는다. 지시가 하나도 없는 이벤트는 앞 보고만 보고로 남긴다.

`liveOf(view)`는 맨 아래 줄의 데이터다: 상태와 그 시간(작업 중이면 턴이 시작된 뒤, 아니면 그 상태가 된 뒤), 상태의 이유와 사용 한도가 풀리는 시각(`until`, 상태의 것), 줄이 말하는 신호(같은 실패면 그 수 `n`까지, `liveSignalOf`), 지금의 의도, 작업 중이면 도는 도구와 그 시간, 증거, 컨텍스트, 서브에이전트(`agents: { running, failed }`)와 백그라운드 작업(`jobs: { running, unknown }`). 서브에이전트와 작업은 인덱스의 행과 같은 함수로 따로 센다(`src/core/jobs.js`의 `agentCounts`, `jobCounts`): 워크플로 실행은 작업이고 그 서브에이전트는 서브에이전트이며, 실패한 서브에이전트는 사람이 마지막으로 말한 뒤 실패한 것이다. 그래서 맨 아래 줄과 한눈이 같은 수를 말한다. 의도는 마지막 턴에서 제목이 있는 마지막 국면이되, 사람의 말(`steer`, `directive`)과 압축은 의도가 아니다. 사람의 말 국면에 모델이 답한 말(`note`)이 있으면 그것이 의도다.

`labelOf(view)`는 세션을 부르는 이름이다: 사람이 붙인 이름(레지스트리의 `nameSource`가 `derived`가 아닐 때), 아니면 글자(`\p{L}`)가 넷 이상이고 id 앞부분이 아닌 제목, 아니면 글자가 둘 이상인 가장 최근 프롬프트의 첫 문장(`?`, `ㅇ`, `!!`처럼 글자가 둘보다 적은 프롬프트와 슬래시 명령(`/autocompact auto all`: 무엇을 돌릴지를 말할 뿐 일을 말하지 않는다)은 건너뛰고 앞 프롬프트로 간다. 슬래시 명령인지는 normalize가 읽은 `command`가 턴의 `slash`로 온다), 아니면 `프로젝트#id 앞 네 글자`. `recap(view, { since, max })`는 기억을 읽지도 쓰지도 않고, `since` 뒤의 사람의 프롬프트와 의도를 최대 `max`개(기본 여섯) 내고 앞의 것은 `skipped`로 센다. 초점을 다른 세션으로 옮길 때 그 세션이 그동안 한 일을 보이려고 쓴다.

같은 계산과 같은 말(D46). 세션 하나가 어떤 상태인지 말하는 문구는 `web/js/words.js` 한 곳이다: `stateLabel`, `stateWords`, `evidenceLabel`, `contextLabel`, `signalLabel`, `signalWords`, `toldSignal`, `liveLine`, `glanceLine`, `fleetLine`(과 `fleetPlan`), `oneLine`, `outboundWords`, `dur`, `ago`, `hhmm`, `clockAt`, `left`. 마지막으로 본 뒤, 계정 띠, 메타, 다음 압축, 훅 오류, 깨운 종류의 기호, 작업의 근거를 말하는 함수는 [함께 쓰는 말](#함께-쓰는-말)에 있다. 앞의 것들은 `[style, text]` 조각을 내고, `stateWords`는 제목과 화면 낭독기에 줄 상태의 말("쉬는 중 (추정)")을, `signalWords`는 신호의 이름과 그것이 싣는 것(세는 수, 사용 한도가 풀리는 시각: "사용 한도로 멈춤 · 14:20에 풀림")을, `outboundWords`는 결정 장부의 푸시와 PR이 어떻게 됐는지를([밖으로 나간 것](#밖으로-나간-것)), 시간의 말(`dur`, `ago`, `hhmm`, `clockAt`, `left`)은 조각 안에 넣을 문자열을 낸다. `clockAt(ts, now)`는 앞날의 시각을 `now`와 같은 날이면 "14:20"으로, 다른 날이거나 `now`가 없으면 "12/8 14:20"으로 말한다(7일 한도는 며칠 뒤에 풀린다).

줄이 말하는 신호는 `toldSignal` 하나가 정한다: 내 차례이고 이유가 `turn_failed`면 오류로 끝난 턴, 이유가 `rate_limited`면 등급 2의 사용 한도로 멈춤과 풀리는 시각(`until`: 그 신호의 것, 없으면 상태의 것), 아니면 가장 급한 신호가 사람을 부르는 것이거나 `error_loop`·`context_high`·`check_failed`이고 등급이 2 이상일 때 그 신호다. 이 마지막 규칙은 `src/core/feed.js`의 `TOLD_SIGNALS`와 같고, 테스트가 모든 상태·코드·등급에서 둘을 맞춰 본다. 검토, 미검증 보고, 실패 중인 검사는 증거의 말(`evidenceLabel`)이 하고, 92% 아래의 컨텍스트는 그 수치가 한다. `liveLine`과 `glanceLine`은 그 신호를 상태와 관계없이 말한다. 세는 말("같은 실패 {n}회")은 수를 모르면 말하지 않는다. `liveLine`은 그 신호가 무엇에 대한 것인지를 줄표 뒤에 붙이고, 증거는 검사 뒤의 편집 수와 함께 말한다. 서브에이전트(실행 중, 실패)와 작업(실행 중, 상태 모름)은 두 줄이 한 곳(`countGroups`)의 같은 말로 센다("에이전트 1 실패 1 · 작업 1 상태 모름 2"). 두 줄 모두 컨텍스트를 한 번만 말한다: 말하는 신호가 컨텍스트의 것이면 그 신호가 수치이고, 아니면 수치 조각이다. `glanceLine`은 말하는 신호가 없으면 등급 1의 컨텍스트 경고도 수치를 맨 앞에 말한다.

수치의 색은 어디에 서든, 세션이 어떤 상태든 그 수치의 등급의 것이다(`contextLabel`, `contextStyle`: 80%부터 굵게, 92%부터 빨강. 페이지의 연료계도 80%부터 글을 굵게 쓴다). 등급은 `contextLevelOf`가 정하고 코어의 `contextLevel`(`src/core/metrics.js`)과 같은 문턱이다. 페이지는 `src/core`를 가져오지 못하므로 문턱을 따로 적고, 테스트가 모든 사용률에서 둘을 맞춘다. 랙의 연료계, 상태 줄, 관제 터미널의 세션 목록 창도 이것으로 칠한다. 컨텍스트가 신호가 되어 세션의 순위를 올리는지는 주의 규칙의 일이다(작업 중이거나 나를 기다리는 세션만).

글자를 다루는 화면이 저마다 안전하게 그린다. `glanceLine(entry, now, { width, cells })`과 `fleetLine`은 받은 칸 셈(주지 않으면 ASCII 밖의 글자를 모두 2칸으로 센다)으로 `width`를 넘지 않는다. `glanceLine`은 좁으면 이 차례로 줄인다: 이름을 줄의 3분의 1(적어도 8칸)로 자르고, 오른쪽 조각부터 뺀다(의도는 빼기 전에 자른다). 뺀 조각이 남긴 자리는 이름이 도로 쓴다. 상태와 승인만으로도 넘치면 그 부분들은 순위대로, 위의 것들 곁에 들어갈 때만 남는다: 승인의 남은 시간, 승인의 규칙(빼기 전에 자른다), 상태의 말과 그 `(추정)`(둘은 함께 남거나 함께 빠진다), 승인의 말, 상태의 시간. 이름은 맨 끝이다: 나머지가 남긴 자리를 온전한 길이까지 쓰고, 3칸도 남지 않으면 빠진다. 그래서 좁은 줄도 상태의 기호(`●` `⚑` `◆` `○`)와 말과 그 근거가 (기다리는 승인이 있으면 그 ⚑와 규칙과 남은 시간 곁에) 들어가는 폭이면 늘 그것을 말한다. 상태의 말도 이름도 없으면 기다리는 승인의 ⚑가 나를 기다리는 세션을 대신 말한다. 수만 받은 `fleetLine`은 사라지지 않고 줄어든다: 구분자를 빼고, 쉬는 중 → 대기열 → 내 차례 → 작업 중 순으로 빼며, 나를 기다림과 승인은 자를 뿐 빼지 않는다.

세션 배지로 그린 줄은 이 차례로 줄인다(`fleetPlan`): 이름 14칸, 10칸, 쉬는 세션을 "○ n"으로 접기, 일하는 세션과 읽은 보고의 세션을 덜 급한 것부터 하나씩 "외 n"으로, 그다음 이름 8칸과 6칸(칸마다 다시 숨긴 세션 없이부터), 그래도 안 되면 읽지 않은 보고의 세션을 하나씩 "외 n"으로(이름은 다시 10·8·6칸부터). 나를 기다리는 세션은 "외 n"에 넣지 않는다. 그것으로도 들어가지 않으면 수의 줄이 된다. `fleetPlan`은 줄과 함께 배지와 이름으로 그린 세션(`drawn`)과 이름을 자른 칸 수(`name`)를 낸다. `keepActive`는 활동 중인 세션을 모두 배지로 그리는 줄만 낸다: 이름 14칸(쉬는 세션도 이름으로, 안 되면 "○ n"으로), 10칸(같이), 그다음 쉬는 세션을 접은 채 8칸과 6칸이고, 들어가지 않으면 `null`이다. `foldIdle`은 쉬는 세션을 처음부터 접는다. 이 둘은 상태 줄의 둘째 줄만 쓴다([상태 줄이 그리는 것](#상태-줄이-그리는-것)). 배지는 기호와 번호와 이름 뒤에 추정한 상태면 `(추정)`을, 그리고 꼬리표 하나를 단다. 나를 기다리는 세션은 기다린 시간, 내 차례인 세션은 줄들이 말하는 신호(`toldSignal`: 오류로 끝난 턴, 사용 한도로 멈춤과 풀리는 시각, 검사 실패 · 변경 없음)를 한눈 줄과 같은 말과 색으로, 그런 신호가 없고 검사가 실패 중이면 증거의 말("실패 중")을, 그것도 아니고 보고를 안 읽었으면 "보고"를 단다. 작업 중인 세션의 경보는 ⚠(같은 실패면 그 수)다. 이름을 자를 곳은 `graphemes.js`로 찾으므로 이름이 아무리 길어도 길이만큼만 든다(D51). `i18n.js`와, 아무것도 가져오지 않는 `graphemes.js`만 가져오므로 Node에서도, 스냅샷 번들 안에서도 읽힌다.

함대의 한눈은 `src/core/fleet.js` 한 곳에서 계산한다: `glanceOf(row, { approvals })`는 인덱스의 행 하나와 그 세션의 기다리는 승인 요청(규칙과 시각과 `grants`만)을 숫자와 짧은 말로 줄이고(수는 모두 행의 것이다: 인덱스가 정한 컨텍스트와 비용, 증거를 정한 검사 뒤의 편집 수 `editsAfter`(상세의 것과 같다), 사람이 마지막으로 말한 뒤 실패한 서브에이전트 수 `agents.failed`, 대기열의 지시 수 `directivesPending`, 메모 수 `memos`. 신호는 코드와 등급, 그리고 수(`n`)와 속도 제한이 풀리는 시각(`until`)만 싣는다. 명령, 도구의 입력, 신호의 글은 싣지 않는다. 트랜스크립트에서 온 이름·제목·의도·도구 이름은 `redact()`로 가린 뒤 제목 80자, 의도 120자로 자른다), `glanceEntries(rows, approvals)`는 개요의 행마다 그 세션의 요청을 붙여 `glanceOf`로 줄인다. 한눈 파일도 관제 터미널도 이것으로 함대를 만드므로 같은 행에서는 같은 한눈이 나온다. `fleetOf(entries, prev)`는 나를 기다림 → 내 차례(안 읽은 것 먼저) → 작업 중 → 쉬는 중으로 늘어놓고, 이름이 같은 세션에는 `#id 앞 네 글자`를 붙이고, 세션마다 1–9의 배지를 세션이 함대에 있는 동안 지키며(새 세션은 비어 있는 가장 작은 번호), `chime(prev, next, { followed, focused, bell })`은 새로 시작된 것(나를 부르는 세션, 따라가는 세션의 새 보고, 실패나 사용 한도로 멈춤: 등급 2 이상의 `turn_failed`·`rate_limited`·`error_loop`·`failing`·`check_failed`)에만 종을 울리고 제목에 쓸 숫자와 작업 표시줄의 상태를 낸다. 작업 표시줄은 훅과 같은 모양이다: 나를 기다리는 세션이 있으면 `warning`, 일하는 세션이 있으면 `indeterminate`, 아니면 `none`. 안 읽은 보고는 막대를 따로 갖지 않는다(D45의 보충, D78). `awayDigest(beats, { since })`는 자리를 비운 사이의 박자를 센다.

`src/store/glance.js`는 그 결과를 `glance.json`으로 내보낸다: 통째로 새로 쓰고 이름을 바꾸며, 0600, 세션 200개까지, 말하는 내용이 바뀔 때만 쓴다. 256 KB를 넘으면 함대의 뒤쪽 세션(덜 급한 것)부터 들어갈 때까지 뺀다. 세션마다 한 번만 재서 센다. `fleet`의 수는 그대로 모든 세션을 센다. 세션을 다 빼도 넘치면 쓰지 않는다(`too_large`). 바뀌지 않는 동안에는 5초마다 파일 시각만 옮겨, 읽는 쪽이 조용한 함대와 사라진 쓰는 쪽을 가린다. 읽는 쪽(`readGlance`)은 `at`과 파일 시각 가운데 지금보다 미래가 아닌 것의 늦은 쪽부터 나이를 잰다. 15초가 지나면 오래된 것으로, 60초가 지났거나 쓴 프로세스가 없거나 모양이 틀리거나 미래가 아닌 시각이 하나도 없으면 없는 것으로 친다. 세션 항목 가운데 문자열 id·이름·상태가 없는 것은 버리고 나머지를 읽는다. 미래의 `at`(심어진 파일, 시계가 앞선 쓰는 쪽)은 신선함을 증명하지 못하므로 그 글랜스는 곧바로 오래된 것이다. 이 파일은 보여 주기만 한다. 훅, 게이트, 데스크, 서버, 코어의 어떤 모듈도 읽지 않는다(테스트가 확인한다).

모든 화면이 같은 말을 하는지는 테스트가 확인한다. `test/fixtures/surfaces.js`는 세션 픽스처마다(작업 중, 질문, 검증됨, 실패 중, 가려진 종료 코드, 낡은 검증, 같은 실패, 관제탑 승인, 검사 실패, 실패한 검사 뒤 오류로 끝난 턴, 사용 한도로 멈춘 턴, 서브에이전트 실패, 추정, 등록되지 않음, 실행 중인 서브에이전트, 백그라운드 서브에이전트만으로 일하는 세션, 상태를 모르는 작업, 도는 워크플로 실행과 그 서브에이전트, 92% 컨텍스트에서의 같은 실패, Claude Code가 보고한 창과 사용률, 살아 있는 프로세스 없이 보고된 1M 창, 네 상태 모두의 높은 컨텍스트, 정확한 창의 92%에서 끝난 턴, 실패한 검사·실패한 서브에이전트·상태를 모르는 작업에 멈춰 오래된 세션, 보고를 읽었고 프로세스가 끝난 세션의 낡은 검증, 요청·서술·읽는 파일·질문에 라벨의 말이 든 세션, 사람의 마지막 프롬프트 뒤에 파일을 바꾸고 검사를 통과시키고 푸시와 PR을 내고 작업 알림·다른 세션의 메시지·모니터 사건으로 깨어났으며 그 사이에 자동 압축이 두 번 있던 세션, 실패한 백그라운드 작업이 깨운 턴, 멈춘(`killed`) 작업이 깨운 턴, 이름이 워크트리를 말하고 브랜치가 그 이름을 품지 않는 세션) 관제탑과 같은 인덱스로 행을 만들고, 그 세션을 말하는 화면마다의 글을 얻는다: `liveLine`, 상태 줄(`statusRows`), `centaur glance --plain`, `watch --once`, `cockpit --frame`의 C 행과 B 행(함대에서 그 세션의 배지), 그리고 스냅샷의 데이터(한눈 항목과 스냅샷의 행). 글에서 사실을 i18n 키와 수로 도로 읽어(`factsOf`: 두 언어의 원래 문구로 만든 정규식, 겹치면 긴 것 먼저) 행이 정한 사실(`truthOf`)과 맞춘다.

세션이 스스로 쓴 글(제목, 의도, 지금 줄, 도구의 대상, 신호의 글: `sessionTextOf`)은 읽기 전에 줄에서 지운다(`maskOut`, "…"로 잘린 것도). 세션이 "실패 중"이라고 말했다고 화면이 증거를 말한 것은 아니기 때문이다.

맞추는 사실은 상태와 그 근거, 증거와 검사 뒤의 편집 수, 말하는 신호(`toldSignal`), 컨텍스트, 다음 압축까지의 거리, 실행 중인 서브에이전트와 실패한 서브에이전트, 작업과 상태를 모르는 작업의 수다. 다른 말, 다른 수, 두 번 말한 사실은 결함이다. 빠진 사실은 이유와 함께 적힌 생략(`OMISSIONS`)일 때만 결함이 아니다. 다음 압축까지의 거리는 문구 안에 "(추정)"을 품으므로 긴 라벨이 먼저인 규칙에 따라 압축으로 읽히고, 추정한 근거로 읽히지 않는다. 줄 가운데에서는 watch와 C 행만 그것을 컨텍스트 수치 바로 뒤에 말한다(한눈 파일과 상태 줄의 보고에는 없고, 스트립과 덱의 상태 줄은 칩에 맡긴다). `liveLine`은 근거를 말하지 않는다(watch와 관제 터미널은 그 첫 조각을 `stateLabel`로 바꾼다). 랙의 스트립은 수를 말하지 않고 증거는 근거 없는 보고와 실패 중인 보고에만 표시한다(실패 중은 꼬리표가, 꼬리표가 다른 신호를 말하면 ✕ 표식이). 상태 줄은 살아 있는 프로세스가 말하지 않는 세션에서 Claude Code의 컨텍스트 수치를 말하고, 그 수치일 때만 관제탑의 수치를 뺀 것으로 본다(`own`). 덱의 상태 줄은 컨텍스트와 도는 수를 그 아래 칩에, 실패한 서브에이전트와 상태를 모르는 작업은 작업 탭의 행에 맡기고 증거 가운데 실패 중만 말한다. 함대의 배지는 상태를 기호로(`STATE_GLYPH`), 근거를 `(추정)`으로 말하고, 꼬리표 하나만 단다: 나를 기다리는 세션은 ⚑와 기다린 시간이, 같은 실패는 ⚠와 그 수가 신호를 대신하고, 컨텍스트와 수와 그 밖의 증거는 곁의 C 행이 말한다. 나이, 의도, 도구, 비용은 화면마다의 것이라 맞추지 않는다.

관제탑이 기다리는 승인은 관제탑 곁의 독자(watch, 읽기 전용 관제 터미널)도 관제탑이 쓴 `glance.json`에서 읽으므로(D30) 그 픽스처에서도 모든 화면을 돌린다. 하네스는 그 파일을 관제탑처럼 써 둔다. 하네스가 만드는 인덱스는 모두(관제탑의 것, `glance`·`watch`·`cockpit`의 것) 기계가 하루 동안 켜져 있었다고 듣는다(`UPTIME`). 픽스처는 시작 시각을 제 시계(`now`)로 적는데 호스트의 가동 시간은 실제 시계로 재므로, 그대로 두면 막 부팅한 CI 러너에서만 픽스처의 프로세스가 기계보다 먼저 시작한 것이 되어 사라진다. 어느 픽스처도 쓰지 않는 생략은 테스트를 실패시키므로 목록이 낡지 않는다.

상태 곁의 사실(`BESIDE`)은 `words.js`의 함수 하나가 만든 글이라 라벨이 아니라 그 글 전체로 맞춘다: 마지막으로 본 뒤(`sinceWords`), 계정 띠(`accountWords`), 세션의 사실(`metaWords`), 다음 압축(`compactionWords`), 훅 오류 기록이 는 것(`hookErrorsWords`), 사람이 치지 않은 턴을 깨운 것(`wakeLabel`의 말과 그 앞의 `wakeGlyph`). 화면마다 그 사실을 말하는 줄이나 요소를 읽어 행의 데이터로 만든 글과 맞춘다(`compareBeside`). 사실이 제 줄이나 요소를 가지면 글 전체가 같아야 하고, 머리말을 다는 화면은 그것을 떼고 본다(`under: 'since.h'`). 다른 사실과 한 줄에 서는 곳(실시간 줄의 다음 압축, 상태 줄의 세션 사실: `among`)만 글이 그 안에 한 번 들면 되고, 그때도 줄의 나머지가 그 사실의 값(워크트리 이름, 브랜치, PR 번호)을 다시 말하면 결함이다. 값은 온전한 이름으로 설 때만 다시 말한 것이다: 바로 앞뒤에 이름의 글자(`[\w./-]`)가 없어야 하고, 뒤의 `.`과 `/`는 어느 문자의 글자나 숫자, `_`·`.`·`-`가 이어질 때만 이름을 잇는다. 그래서 `checkout-fix` 안의 `fix`, `#1234` 안의 `#12`, `fix.js`, `fix/워크트리`는 다른 이름이고, 문장 끝의 `fix.`와 경로 끝의 `fix/`는 그 이름이다. 다른 글, 두 번 말한 글, 행이 말하지 않는데 말한 글은 결함이다. 빠진 글은 이유가 적힌 생략(`BESIDE_OMISSIONS`)일 때만 결함이 아니다. 스트립은 센 일 없이 바뀐 파일과 검사만 있으면 표시하지 않는다. 화면이 글을 두르는 방식은 `BESIDE_SAID`에 화면마다 적는다: 띠가 줄을 시작하는지, 세션 하나를 위해 말하는지, 첫 묶음만 보이는지, 이름이 이미 워크트리를 말하는지, 첫 보기라 마지막 턴만 말하는지, 다음 보기라 그 뒤의 턴만 말하는지. 깨운 말은 화면이 보이는 턴마다 코어의 턴과 같은 키여야 하고(실패하거나 멈춘 작업의 턴을 끝난 작업의 말로 하면 결함), 기호는 그 말이 이름 짓는 종류의 것이어야 한다. 표시도 맞춘다(`checkoutMarks`): `⑂`는 그 세션의 워크트리 앞에만, `⎇`는 그 브랜치 앞에만 선다. watch와 관제 터미널의 `━━` 머리는 아래 사실 줄이 말한 워크트리 폴더와 브랜치를 표시를 달든 말든(`⑂ledger`, `⎇feat/close-books`), 괄호나 쉼표가 붙든 다시 말하지 않는다(`headRepeats`, 같은 온전한 이름의 규칙). 띠의 한도는 상태 줄이 보고한 픽스처가(한도는 지금보다 뒤에 초기화된다), 멈춤은 사용 한도로 멈춘 픽스처가, "모름"은 보고가 없는 픽스처가 말하게 한다. 터미널에서는 watch, 관제 터미널의 프레임과 `h` 창, 첫 보기 뒤에 세션이 더 쓴 턴을 말하는 다음 보기(`liveLookOf`, 관제 터미널), `centaur glance`, 상태 줄의 둘째 줄(띠)과 한 줄짜리 상태 줄(`statuslineAlone`, 세션의 사실)을 읽고, 두 세션이 한 트리에 있을 때 각 상태 줄의 띠가 제 세션을 위해 말하는지 본다(`sharedBandOf`). 훅 오류 기록과 세션으로 돌아왔을 때의 다시 보기는 관제탑을 띄운 관제 터미널에서 읽는다. 프레임은 제 인덱스가 시작할 때의 기록을 기준으로 삼으므로 늘었다고 말할 일이 없다. 페이지에서는 머리의 띠, 스트립의 표시, 덱 머리의 마지막으로 본 뒤와 세션의 사실과 표시, 컨텍스트 칩의 다음 압축, 턴 목록의 기호와 말, 턴 창 머리의 말, 브리핑의 알림을 읽는다. 브리핑은 훅 오류 기록이 늘지 않은 동안 아무 말도 하지 않다가, 관제탑이 시작한 뒤 기록에 한 줄이 더해지면 말해야 한다.

`test/unit/coherence.test.js`는 터미널의 줄과 데이터를 두 언어로 맞추고, 랙의 스트립은 그리지 않고 `stripNow`·`stripState`·`evidenceMarkOf`·`fuelTitle`로 읽는다. 일부러 바꾼 글(옛 말, 다른 수, 뺀 사실, 두 번 말한 컨텍스트, 말하지 않는 신호, 끝난 작업의 말로 바꾼 실패·멈춘 작업의 턴, 브랜치를 뺀 세션의 사실, 사실 곁에 더 붙은 글)이 비교에 걸리는 것으로 비교기를 확인하고, 페이지의 컨텍스트 등급(`contextLevelOf`)이 모든 사용률에서 코어의 `contextLevel`과 같은지, 그리고 픽스처마다(작업 중, 나를 기다림, 내 차례, 쉬는 중의 높은 컨텍스트를 포함해) 컨텍스트 신호는 작업 중이거나 나를 기다리는 세션에만 서고(그 밖의 세션에서 수치가 지금 줄 앞, 신호 자리에 서지 않고), 수치의 색은 어느 상태에서든 `contextLevel`의 등급인지를 `liveLine`, `glanceLine`, 상태 줄, 세션 목록 창의 조각에서 본다. 덱의 컨텍스트 칩은 형식을 문구(`g.context.exact`, `g.context.of`)에서만 얻는다. 한국어는 수와 창을 "/"로("186k / 200k"), 영어는 "of"로("186k of 200k") 이으므로, 테스트가 두 언어의 칩을 맞춰 보면 덱이 따로 쓴 형식은 한 언어에서 걸린다.

`test/e2e/coherence.test.js`는 모든 픽스처를 띄운 관제탑의 페이지에서 스트립마다 낭독되는 상태, 지금 줄의 꼬리표와 글, 증거 표시, 연료계의 제목을, 덱마다 상태 줄을 같은 방식으로 맞추고, 작업 칩(도는 작업과 실패한 작업, 작은 글씨의 도는 서브에이전트)과 작업 탭의 수가 행의 수인지, 스트립과 덱의 연료계가 그 등급으로 칠해졌는지, 덱의 컨텍스트 칩이 가정한 창만 가정했다고 말하는지를 두 언어의 페이지에서 문구 전체(`g.context.of`, `g.context.exact`)로 본다.

### 그리기

- 박자 하나가 줄 몇 개가 된다(`linesOf`). 국면의 도구 호출은 되풀이하지 않고 `done`의 한 줄로만 센다.
- 여러 세션을 따라가면 줄 앞에 세션의 이름(행의 `label`, D70)을 14칸으로, 따라가기 시작한 차례대로 꼬리표 색(`TAG_STYLES`, D78)을 번갈아 붙이고, 같은 이름이 둘 이상이면 `#`과 id의 앞 네 글자를 덧붙인다. 맨 아래 줄은 상태별 세션 수와 가장 급한 세션의 줄이다.
- `hello` 아래에는 행의 `meta`를 `metaWords`로(PR · ⑂워크트리 · effort · Claude Code 판) 찍고, 세션을 처음 보는 회차에 찍은 줄들 끝에 그 세션의 `since`를 `sinceWords`로("마지막으로 본 뒤 · …") 찍는다. 그 줄이 워크트리를 `⑂폴더 브랜치`로 말하면 `━━` 머리는 프로젝트(그 폴더)와 브랜치를 빼고 이름과 상태만 말한다. 사람이 치지 않은 턴의 줄은 깨운 종류의 기호와 `wakeLabel`의 말로 시작한다(`▍⚙ 백그라운드 작업이 실패해 이어진 턴`, 작은 턴은 막대 없이 `⚙ … 보고 시간`). 맨 아래 줄은 컨텍스트 곁에 `compactionWords`를 둔다. 묶음이 여럿인 줄은 묶음째 줄을 바꾸고([함께 쓰는 말](#함께-쓰는-말)), 그 폭은 화면이 주는 자리(터미널 폭에서 한 칸과 줄 앞을 뺀 것)다. `--once`나 파이프의 대상은 이미 한 칸 좁다.
- 줄은 관제 터미널과 같은 화면([화면과 키](#화면과-키))이 그린다. 맨 아래 줄은 그 화면의 한 줄짜리 꼬리말이고 출력이 터미널(TTY)이고 `--once`가 아닐 때만 있다. 새 줄은 꼬리말 위에 찍히고 꼬리말은 회차마다 제자리에 다시 그려진다. 창 크기가 바뀌면 화면이 꼬리말을 새 폭으로 다시 그리므로 낡은 조각이 흐름에 남지 않는다. 터미널이 아니거나 `--once`면 화면은 줄을 차례로 찍기만 한다. `--once`는 첫 회차의 줄과 세션마다 맨 아래 줄 하나를 찍고 끝난다.
- 종은 사람을 부르는 신호, 내 차례로 끝난 턴(한 줄로 접힌 깨어난 턴도), 승인 요청, 관제탑이 기다리기 시작한 승인 요청, 또는 "다른 세션 n개가 나를 기다림"을 찍은 회차에 BEL 하나다. 첫 회차(열 때 이미 그랬던 것)에는 울리지 않고, 화면이 5초에 한 번까지로 줄인다. TTY이고 `--once`도 `--no-bell`도 아닐 때만 울린다.
- 색은 `--color`·`--no-color`가 정하고, 주지 않으면 출력이 TTY이고 `NO_COLOR`가 없을 때 쓴다. 색은 프로그램이 정한 스타일에서만 나오고 글에서는 나오지 않는다.
- 줄은 칸으로 잘라 넘치지 않게 한다. 모든 줄(따라가기 시작, 기다림, 오류의 알림까지)의 폭은 출력이 터미널이면(`--once`도) 터미널의 칸 수보다 하나 적게, 터미널이 아무리 좁아도 그렇게, 터미널이 아니면 200칸이다. 칸은 `term.js`의 `cells()`가 wcwidth에 가깝게 센다: 한글, 한자, 가나, 전각 문자, 이모지로 그려지는 글자(`Emoji_Presentation`)는 2칸, 결합 문자와 폭 없는 문자는 0칸.

트랜스크립트의 글이 터미널을 조종하지 못하게 하는 규칙은 [보안](#보안)에 있다.

### 화면과 키

관제 터미널과 `watch`가 쓰는 터미널 입출력이다. 화면은 `src/cli/tty/screen.js`, 키는 `input.js`, 한 줄 편집기는 `editor.js`, 글과 칸은 `src/cli/term.js`, 셸별 재개 명령은 `web/js/shellquote.js`(페이지도 쓴다)가 맡는다. `watch`는 화면의 꼬리말을 한 줄로만 쓰고 키를 읽지 않는다.

**칸.** `cells()`는 Windows Terminal(1.22부터 문자 묶음 단위로 센다)과 VS Code(xterm.js, Unicode 11)가 다르게 그리는 글자를 둘 중 넓은 쪽으로 센다. 그래서 그 칸 수로 잘라 찍은 흐름 줄은 어느 쪽에서도 접히지 않는다(예외인 드문 결합 문자는 [VERIFICATION](VERIFICATION.md)에 있다). 한 칸 적게 세면 줄이 접히고, 다시 그리는 줄은 그때마다 낡은 행을 하나씩 남긴다. 넓은 쪽으로 세므로 한 터미널에서는 실제보다 넓게 셀 수 있다. 그린 칸 수를 나중에 다시 세어야 하는 꼬리말과 편집기의 행은 그래서 고른 글자로 그린다(아래).

| 글자 | 칸 |
|---|---|
| 한글, 한자, 가나, 전각 문자, 이모지로 그려지는 글자(`Emoji_Presentation`), U+2329/232A, U+FE10–FE19, U+FE30–FE6B의 작은 꼴(FE53·FE67 빼고), U+16FE0–16FE4, U+16FF0–16FF1, U+17000–18D7F, U+1B000–1B2FF, U+1F200–1F2FF의 넓은 글자 | 2 |
| 이모지 영역에 있지만 글자로 그려지는 기호(🖥 🗂 🌡 🕯), 검은 네모 안의 숫자 U+3248–324F | 1 |
| 한 칸 글자 뒤의 VS16(⚠️ ✔️ ❤️ 1️⃣) | 그 글자와 합쳐 2 |
| 첫 자음 뒤의 모음·받침 자모(NFD 한글) | 0, 음절이 2칸 |
| 결합 문자, ZWJ, ZWNJ, BOM | 0 |
| 폭 없는 공백(U+200B) | 1. Windows Terminal이 한 칸으로 그린다 |
| ZWJ로 이은 이모지, 국기 | 이모지마다 2. 실제보다 넓게 센다 |

`fit()`과 `paint()`는 보이는 만큼만 읽는다. 100만 자짜리 글을 잘라도 1천 자를 자를 때와 같은 시간이 든다. `link(글, 주소)`는 조각 `[스타일, 글, 주소]`를 만들고, `paint()`는 이 조각을 `links`가 켜졌을 때 OSC 8 링크로, 꺼졌을 때 글로만 그린다. 글은 `safe()`를 거치고, 주소는 `[A-Za-z0-9/._~:?#=&%-]` 밖의 바이트를 모두 퍼센트 인코딩해서 ESC나 BEL이 끼어들지 못한다. `link()`로 만든 조각은 혼자서 줄 하나가 될 수도 있고(`print([link(…)])`), 줄의 조각들 사이에 들어갈 수도 있다.

**고른 글자.** 꼬리말과 편집기의 행은 `steady()`가 고른 글자로만 그린다. 고른 글자는 VS Code와 Windows Terminal의 두 모델이 모두 정확히 `cells()`만큼의 칸에 그리고, 이웃 글자와 한 문자 묶음으로 합쳐지지 않는 코드 포인트다. 인쇄 가능한 ASCII, 한글 음절, 한자, 가나, 전각 문자와 대부분의 기호·이모지가 그대로 든다. 글은 먼저 NFC로 모은다. 탭은 공백이, 국기 문자는 라틴 글자가 된다(🇰🇷 → KR). 결합 문자, VS16, ZWJ, ZWNJ, 폭 없는 공백, WJ, BOM, 피부색, 태그 문자는 빠진다. 그 밖의 글자는 `⟨U+XXXX⟩`로 보인다. 그래서 꼬리말에서 ⚠️는 ⚠로, 👨‍👩‍👧는 👨👩👧로, 두 모델이 다르게 그리는 새 이모지는 ⟨U+1FAE0⟩처럼 보인다. 창이 좁아진 뒤 돌아 올라갈 꼬리말 행 수와 편집기의 캐럿 칸은 이 글자에서만 두 터미널에 모두 맞는다. 흐름 줄은 고르지 않고 그대로 그린다.

**화면.** 흐름 아래에 꼬리말이 최대 네 줄 있고, 그 아래 빈 줄 하나가 커서가 쉬는 닻이다. 프레임 하나는 쓰기 한 번이다. 꼬리말의 첫 줄로 올라가 아래를 지우고, 새 줄을 CR LF로 찍고, 꼬리말과 닻을 그린다. 편집기가 열려 있으면 커서는 닻 대신 꼬리말 마지막 줄의 캐럿에 간다. 터미널이 동기화 출력(DEC 모드 2026)을 안다고 답하면 프레임을 그 안에 넣는다.

- 위치는 모두 커서에서 센다. Windows에서 늦게 갱신될 수 있는 창 높이에 기대지 않고, 흐름은 셸이 커서를 남긴 자리에서 시작한다. 그래서 시작할 때 빈 행이 기록에 남지 않는다.
- 마지막 칸에는 아무것도 그리지 않는다. 터미널이 거기서 줄을 접으면 꼬리말이 한 행 밀린다.
- 겹쳐 보기는 대체 화면(`?1049h`)에 그린다. 그동안 흐름에 온 줄은 붙잡아 두었다가 닫을 때 순서대로 찍는다.
- 창이 좁아지면 터미널이 행을 다시 접는다. 커서보다 위의 행은 어느 터미널이든 다시 접고 커서를 그 아래에 둔다. 그래서 돌아 올라갈 행 수를 새 폭으로 센다(`wrapAt`). 커서가 있는 행은 터미널마다 다르다. VS Code는 그대로 두고, xterm.js의 reflowCursorLine은 커서를 그 행의 마지막 줄로 옮긴다(둘 다 xterm.js headless에서 잼). conhost와 VTE는 다시 접고 커서를 원래 글자와 함께 옮기는 것으로 소스에서 읽힌다(재지 않음). 또 xterm.js는 커서 아래에서 늘어난 행 수만큼 커서를 내린다(잼). 빈 마지막 행은 이 모두에서 같고, 꼬리말은 고른 글자라서 다시 접힌 행 수가 두 터미널에서 같다. 그래서 편집기가 닫혀 있으면 창이 좁아지든 넓어지든 줄을 잃거나 낡은 꼬리말을 남기지 않는다. 터미널은 크기가 바뀌는 순간 다시 접지만 화면은 끌기가 끝나기를 기다렸다가(`resizeDelayMs`, 60ms) 한 번에 받아들이고, 그때 접힌 행 수를 센다. 그 사이에 온 줄과 꼬리말은 받아들인 뒤에 그린다. 기다리는 동안 그리면 예전 행 수만큼만 돌아 올라가 꼬리말 윗부분이 기록에 남는다(F4).
- 편집기가 열린 채 캐럿 줄이 다시 접히면 `cursorRow`(`keep`·`char`·`last`·`ask`)를 따른다. VS Code(`TERM_PROGRAM=vscode`)는 `keep`이고 나머지는 `ask`다. `ask`이면 호출자가 답을 넘겨줄 때(`sync: 'probe'`) DSR 6으로 커서 자리를 묻는다. 답으로도 알 수 없으면 창을 링 버퍼(500줄)에서 다시 그린다. 이때 기록에 몇 줄이 두 번 남을 수 있지만, 화면으로 찍은 줄을 잃거나 낡은 꼬리말이 남지는 않는다. 다만 창을 지우고 그리므로, 관제 터미널이 시작하기 전부터 창에 보이던 셸 출력은 지워지고 기록에도 들어가지 않는다. Ctrl+L의 `repaint()`도 같다.
- 한계: 다시 접힌 꼬리말이 창보다 높아지면(120×30에서 25×8로) 창 밖으로 밀린 윗부분은 터미널 기록에 남는다. 기록은 프로그램이 지울 수 없다.
- 종은 5초에 한 번까지 울린다. 제목(OSC 0)에서는 제어 문자를 빼고 80칸으로 자른다. 처음 쓰기 전에 원래 제목을 제목 스택에 넣고(`CSI 22 t`), 끝날 때 꺼낸다. 작업 표시줄 진행 상태(OSC 9;4)는 `WT_SESSION`이 있을 때만 쓰고, 상태는 훅과 같은 셋이다: `warning`(`4;100`), `indeterminate`(`3;0`), `none`(`0;0`). 복사(OSC 52)는 base64로, 10만 바이트까지 보낸다.
- `stop()`은 꼬리말을 지운다. 단 창 크기가 바뀐 뒤 `resizeDelayMs` 안에 끝나면 다시 접힌 행을 세지 않고 예전 행 수로 지우므로, 꼬리말 몇 행이 기록에 남을 수 있다. 그다음 대체 화면, 커서, 괄호 붙여넣기, 포커스 보고, 작업 표시줄, 제목, raw 모드를 되돌리고, 그 쓰기가 끝난 뒤에 끝난다. Windows 콘솔 쓰기는 비동기라서 `process.exit()`가 마지막 쓰기를 자를 수 있다. 호출자는 `exitCode`만 정한다. `stop()` 없이 프로세스가 끝나면 `exit` 처리기가 같은 복원을 동기로 쓴다.
- Windows에서는 창 크기를 1초마다 다시 묻는다(`_refreshSize`). Node는 SIGWINCH를 받을 때만 크기를 갱신하기 때문이다.
- TTY가 아니면(파이프, 파일) 줄을 그대로 찍고, 꼬리말은 `stop()` 때 한 번 찍는다.

**키.** `decode(state, chunk, at)`은 순수 함수다. 바이트를 키와 터미널의 답으로 바꾸고, 다음 조각에 넘길 상태(끊긴 UTF-8, 끊긴 이스케이프 시퀀스, 붙여넣기 중인지)를 돌려준다. 한 디코더가 Windows 콘솔이 보내는 두 인코딩을 모두 읽는다. Node 22.17 이전(20과 22.0–22.16)은 libuv RAW다. Home은 `ESC[1~`, F1은 `ESC[[A`, Ctrl+F1은 `ESC[11^`이고, Alt는 앞에 붙는 ESC이며, Backspace는 BS이고, 괄호 붙여넣기가 없다. Node 22.17부터는 RAW_VT라서 Linux 터미널과 같은 VT 입력을 보낸다.

- 키마다 어떻게 왔는지를 단다. `burst`: 한 조각에 키가 둘 이상 왔거나 앞 키와 15 ms 안에 왔다. 붙여넣기 표시가 없는 붙여넣기, 미리 친 키, 누르고 있는 키가 여기 든다. `paste`: 괄호 붙여넣기 안의 글이다. 한 키로 오고, 줄 끝은 LF로 바꾸고, 탭 말고 다른 제어 문자는 버린다. `escape`: 화살표, 기능 키, Alt+키처럼 이스케이프 시퀀스에서 온 키다. `hangul`: 음절이거나 낱자모다. 낱자모에는 두벌식 자판에서 그 자모가 놓인 키를 `latin`으로 단다(ㅓ → j).
- ESC 하나는 40 ms 동안 시퀀스의 나머지를 기다렸다가 Esc 키가 된다. ESC 뒤에 문자열을 여는 `]`·`P`·`_`·`^`가 오고 기다리는 동안 키 하나만 더 왔으면 Alt+]나 Alt+P 같은 키와 그 키다. 그보다 길면 터미널이 보내다 끊긴 문자열로 보고 버린다. 커서 위치(CPR), DECRPM, 포커스 보고는 키가 아니라 답으로 나간다.
- 괄호 붙여넣기는 끝 표시(`ESC[201~`)가 오지 않아도 시작 표시에서 2초가 지나거나 글이 1 MiB(UTF-8 바이트, 글자 단위로 자름)를 넘으면 끝난다. 그 뒤에 오는 바이트와 끝 표시의 앞부분일까 붙잡아 둔 글은 친 키로 읽는다. 더 오는 것이 없어도 `startInput()`의 타이머가 끝낸다. 끝 표시를 잃은 터미널에서 Ctrl+C와 Esc까지 붙여넣기 글로 삼켜지지 않게 하려는 것이다.
- libuv RAW가 Shift+F3–F10으로 보내는 rxvt의 F13–F20(`ESC[25~`–`ESC[34~`)은 Shift+F3–F10으로 읽는다. libuv의 표(`src/win/tty.c`의 `get_vt100_fn_key`)는 Shift+F1·F2에 F11·F12와 같은 바이트(`ESC[23~`·`ESC[24~`)를, Ctrl+Shift+F1·F2에 Ctrl+F11·F12와 같은 바이트(`ESC[23^`·`ESC[24^`)를 준다. 바이트가 같으니 어느 디코더도 둘을 가를 수 없고, 여기서는 F11·F12 쪽으로 읽는다. 표의 나머지 칸은 Alt가 붙든 아니든 모두 제 키로 읽는다. 단위 테스트가 표를 옮겨 적고 칸마다 확인한다. VT 입력의 Shift+F1(`ESC[1;2P`)은 Shift+F1로 읽는다.
- `startInput()`은 raw 모드, 괄호 붙여넣기(`?2004h`), 포커스 보고(`?1004h`)를 켜고, `stop()`이 끈다.

**편집기.** Node의 readline을 쓰지 않는다. readline은 한글이나 넓은 글자가 행 끝을 넘으면 낡은 행을 남긴다(측정). 편집기는 한 행에서 옆으로 흘러 캐럿을 늘 보이게 한다.

- 캐럿은 문자 묶음 단위로 움직인다. 그래서 NFD 한글 음절, VS16 이모지, ZWJ로 이은 이모지가 한 걸음이고 한 번에 지워진다. 묶음은 `web/js/graphemes.js`의 `graphemesOf`가 약 256자 조각으로 나눠 센다. Node 20의 `Intl.Segmenter`는 받은 글 길이의 제곱으로 시간이 들기 때문이다(D51). 그래서 긴 초안을 넣든 붙여넣든 글 길이만큼만 든다. 남은 자리보다 훨씬 긴 붙여넣기는 남은 자리만큼만 읽는다.
- 글은 문자 묶음의 간격 버퍼(캐럿 앞과 뒤)다. 키 하나는 바꾼 만큼만 일한다. 넣거나 뺀 자리 바로 앞의 묶음부터, 새로 나눈 경계가 옛 경계와 만날 때까지만 다시 나눈다. 경계가 있는지는 그 앞의 글과 바로 뒤의 글자만으로 정해지므로 그 뒤는 바뀌지 않는다. 행은 보이는 묶음만으로 그린다. 그래서 붙여넣기 표시 없이 키로 오는 붙여넣기(Windows의 Node 20)도 길이에 비례하는 시간만 든다.
- 행은 위의 고른 글자로 그리고 캐럿 칸도 그 그림에서 센다. 그래서 터미널의 커서는 캐럿 바로 뒤의 묶음 위에 선다. 고른 글자로 그리면 아무것도 남지 않는 묶음(홀로 선 결합 문자, 폭 없는 공백)은 첫 코드 포인트를 `⟨U+XXXX⟩`로 보인다. 묶음마다 한 칸 이상이다.
- 행은 cols − 1칸을 넘지 않는다. 프롬프트가 길면 글이 8칸(창이 그보다 좁으면 남는 칸 전부)을 갖도록 프롬프트를 …로 자른다.
- Enter와 Ctrl+J는 줄바꿈을 넣고 행에는 ↵로 보인다. 편집기는 아무것도 보내지 않는다. 검토 키(기본 Ctrl+S)는 글이 있으면 `'review'`를 돌려줄 뿐이고, 그다음은 키맵이 정한다. Esc는 `'close'`를 돌려주고 초안은 남는다.
- 그 밖의 키: 입력을 숨기는 모드(`echo: false`)는 글자마다 •를 보인다. 길이 상한은 관제탑과 같이 UTF-16 길이로 센다. 지난 글은 종류마다 따로 ↑↓로 고른다.

**재개 명령.** `resumeLine({ cwd, id }, shell)`은 붙여 넣을 셸에 맞춰 쓴다.
- POSIX: `cd '…' && claude --resume <id>`.
- PowerShell 5.1·7: `Set-Location -LiteralPath '…'; claude --resume <id>`. `'`와 PowerShell이 따옴표로 읽는 ‘ ’ ‚ ‛는 두 번 쓴다. `-LiteralPath`라서 `[ ]`가 와일드카드가 되지 않는다. `&&` 대신 `;`라서 5.1에서도 읽힌다.
- cmd.exe: `cd /d "…" && …`. 공유 폴더(`\\서버`)에는 `pushd`를 쓴다.
- cmd.exe는 따옴표 안에서도 `%이름%`을 펼치고 `"`를 묶지 못한다. 그래서 `%`나 `"`가 든 폴더에는 `cd` 없이 안내만 붙인다. 줄바꿈이나 제어 문자가 든 폴더는 어느 셸에서도 그렇게 한다. 붙여 넣으면 나머지가 명령으로 실행되기 때문이다. 세션 id가 `[A-Za-z0-9._-]`가 아니면 줄을 만들지 않는다.

**그림을 확인하는 곳.** 단위 테스트는 의존성 없는 모델 터미널(`test/vt.js`)에 그린다. `node scripts/test.js render`는 같은 바이트를 xterm.js headless에 VS Code의 폭 규칙(Unicode 11)과 Windows Terminal의 폭 규칙(문자 묶음)으로 다시 써서 읽는다. 고른 글자도 여기서 글자마다 두 모델에 대어 본다. 개발 의존성은 `npm ci`로 설치한다. 실제 Windows 콘솔에서만 알 수 있는 것은 `node test/measure/windows-kit.mjs`가 사람에게 물어 JSON 하나로 모은다. 커서 행의 다시 접기 규칙도 여기서 잰다(창을 좁혀야 잴 수 있다). 무엇을 확인했는지는 [VERIFICATION](VERIFICATION.md)에 있다.

## 한눈과 상태 줄

세션의 한눈은 개발자가 이미 보는 곳에도 나간다: Claude Code의 상태 줄, Windows Terminal의 탭, 아무 세션에서나 부르는 `centaur glance`, 그리고 클라우드 세션의 두 스킬(D44, D45). 한눈을 계산하는 `src/core/fleet.js`와 `glance.json`을 쓰고 읽는 규칙(`src/store/glance.js`)은 [무엇이 새 소식인가](#무엇이-새-소식인가)의 끝에 있다. 여기는 누가 언제 그것을 쓰고 읽는지다. 이 모두는 보여 주기만 한다. 훅, 게이트, 데스크, 서버, 코어의 어떤 모듈도 `glance.json`과 `intake.json`을 읽지 않고, `glance.json`이 있을 때와 없을 때 훅의 결정이 같다(테스트가 확인한다).

### 관제탑이 쓴다

- `src/cli/tower.js`는 듣기 시작한 뒤 1초마다 한눈을 본다. 인덱스가 바뀐 세션을 알렸거나(`change`) 마지막으로 만든 지 5초가 지났으면 `glanceFileOf()`(`src/cli/glance.js`)로 다시 만든다. 5초마다 만드는 것은 세션이 바뀌지 않아도 관제탑을 지켜보는 사람이 있는지는 바뀌기 때문이다.
- `glanceFileOf({ index, desk, state, now, prev })`는 인덱스의 개요(행과 기다리는 승인 요청. 요청은 규칙과 시각과 `grants`만)를 `glanceEntries`로 줄이고, `fleetOf`에 지난 결과를 넘겨 배지를 지킨다. 파일에는 그 밖에 함대의 수, 관제탑을 지켜보는 사람이 있는지(`desk.watching()`), 정책의 게이트가 켜졌는지(`gate.enabled`), 사용량 한도(`rate`)와 계정의 속도 제한 중단(`account.stopped`), 쓴 프로세스(`writer: { pid, kind: 'tower' }`)가 들어간다. 한도와 중단은 인덱스의 계정 띠(`Index#account`)를 한 번 읽은 것이라 개요와 같다. 디스크의 `glance.json`을 쓰는 것은 관제탑뿐이다. 그 파일이 없을 때 `centaur glance`가 세션 파일을 직접 읽어 만드는 같은 모양의 한눈은 그 명령의 것이라 `writer: { pid, kind: 'local' }`이고 `tower`는 `null`이다(관제탑이 떠 있어도 그렇다: 지켜보는 사람이 있는지는 관제탑만 말한다). 이것은 어디에도 쓰지 않고 `--json`으로만 나간다.
- 사용량 한도는 세션이 아니라 계정의 것이라, 세션마다 상태 줄이 마지막으로 남긴 보고(`intake.json`) 가운데 한도를 담은 가장 최근의 하나를 쓴다. 규칙은 코어의 `accountRate`(`src/core/fleet.js`) 하나이고, 계정 띠(`accountBand`)도 그것을 쓴다. 재설정 시각이 지난 창은 뺀다. 재설정 시각이 없는 보고는 한 시간까지만 쓰고, 미래 시각의 보고는 쓰지 않는다.
- 만든 것을 매 틱 `writeGlance`에 넘긴다. 내용이 그대로면 쓰지 않고 5초마다 파일 시각만 옮긴다.
- 매 틱 정책을 다시 읽는다. `glance.write`가 `false`이면 쓰지 않고, 이 관제탑이 쓴 파일이 있으면 지운다. 관제탑을 다시 띄울 필요는 없다.
- 관제탑이 멈출 때 자기가 쓴 `glance.json`을 지운다. 시작하다 멈춘 관제탑(같은 상태 디렉터리에 다른 관제탑이 떠 있는 경우도)은 쓴 적이 없으니 지우지 않는다. 쓰다 실패하면 로그에 한 번 말하고, 다시 쓰일 때까지 되풀이하지 않는다.

### 상태 줄이 받는 것

`centaur statusline`은 Claude Code가 `statusLine` 명령으로 부른다(GROUND-TRUTH §5). 표준 입력의 JSON을 1 MiB, 2초까지 읽는다. 표준 입력이 터미널이거나 1 MiB를 넘으면 빈 입력으로 친다. 트랜스크립트는 읽지 않는다. `transcript_path`의 파일은 열지 않고 `stat`으로 시각만 본다.

- 이 입력의 형식은 `src/core/intake.js`의 `intakeOf`만 읽는다(D44, D3과 같은 대우). 세션 id, 트랜스크립트 경로(4096자까지, 시각을 보는 데만 쓰고 레코드에 남기지 않는다), 작업 디렉터리, 세션 이름, 원격 세션인지와 숫자·짧은 말로 된 레코드(`centaur.intake/1`)를 낸다. 레코드는 버전, 모델 id, effort, 컨텍스트 창과 사용률, 비용과 더하고 뺀 줄 수, 5시간·7일 한도의 사용률과 재설정 시각(밀리초), PR(번호, `https:` 주소만, 리뷰 상태), 워크트리의 이름과 브랜치, 모르는 키의 수다. 글은 200자에서 자르고, 형이 틀린 값은 null이다. 1억 토큰을 넘는 창은 받지 않는다.
- `src/store/intake.js`가 그 레코드를 `sessions/<id>/intake.json`(0600)에 쓴다. 처음과, 컨텍스트 창이나 PR이 바뀌었을 때는 곧바로 쓴다. 그 밖에는 내용이 바뀌었고 5초가 지났을 때, 시계가 뒤로 갔을 때, 내용이 그대로이면 트랜스크립트의 파일 시각이 마지막 intake보다 15초(`INTAKE_RESTAMP_MS`, `INTAKE_SLACK_MS`의 절반) 이상 나아갔을 때만 쓴다(`intakeDue`). 그래서 새로 할 말이 없는 assistant 메시지(사용량이 없는 API 오류 같은 것)가 조용한 시간 뒤에 와도, 그 뒤에 도는 상태 줄이 intake를 다시 남겨 intake가 그 세션을 계속 말한다(아래). 트랜스크립트가 그대로인 조용한 세션에서는 상태 줄이 몇 번을 돌든 아무것도 쓰지 않으므로, 인덱스가 알릴 변화도 없다. 파일 시각을 모르거나 지금보다 미래이면 그것을 이유로 쓰지 않는다.
- 인덱스는 살아 있는 세션의 `intake.json`을 회차마다 `stat` 한 번(시각·크기·장치·파일 ID, 모두 온전한 수로)으로 보고, 바뀌었을 때만 다시 읽는다(`checkIntake`로 다시 검사한다). 살아 있지 않은 세션은 처음에 한 번 읽는다. intake가 그 세션을 대신 말하는 것은 세션이 살아 있고, 지금 살아 있는 프로세스가 그 intake를 썼고, intake가 신선할 때뿐이다(`intakeApplies`): 레지스트리가 아는 살아 있는 프로세스의 시작 시각(`liveSince`, 살아 있는 것이 둘 이상이면 가장 이른 것)보다 앞서 쓰인 intake는 이전 프로세스의 것이라 말하지 않는다. 상태 줄이 돌지 않는 곳(편집기의 패널, `claude -p --resume`)에서 이어 간 세션이 프롬프트나 `/compact`의 경계와 요약만 쓰고 assistant 레코드를 아직 쓰지 않았어도 그렇다. 시작 시각을 모르거나(0) 지금보다 미래이면 그것을 intake에 견주지 않는다. 메인 트랜스크립트의 마지막 assistant 레코드(세션 모델의 `lastAssistantTs`, 그 레코드 자신의 시각)보다 30초(`INTAKE_SLACK_MS`) 넘게 앞서 쓰인 intake도 말하지 않는다. Claude Code는 상태 줄을 assistant 메시지 뒤에 부르고, 도구 결과·프롬프트·첨부·시스템 레코드 때문에는 부르지 않는다(GROUND-TRUTH §5). 그래서 그런 레코드는 트랜스크립트를 움직여도 intake를 낡게 하지 않는다: 긴 Bash, 서브에이전트, 사람이 읽는 시간처럼 메인 트랜스크립트가 조용한 동안에도, 그 뒤에 오는 도구 결과와 다음 프롬프트에도 intake가 말한다. 조용한 시간 뒤 처음 오는 assistant 레코드가 intake보다 30초 넘게 늦으면, 그 뒤에 상태 줄이 돌아 intake를 새로 쓸 때까지(Claude Code가 300ms 모아 부르는 시간과 명령이 도는 시간) 트랜스크립트가 말한다. 상태 줄 없이 이어지는 세션(편집기의 패널, `claude -p`, 설정을 지운 뒤)은 그렇게 늦은 assistant 레코드가 오면 트랜스크립트로 돌아가고, 끝난 세션은 곧바로 돌아간다. 지금보다 미래 시각의 assistant 레코드는 intake에 견주지 않는다. 지금보다 미래 시각에 쓰인 intake(시계가 앞서 있던 쓰는 쪽)는 한눈이나 한도 보고의 미래 시각처럼 아무것도 증명하지 않으므로 말하지 않는다. intake가 말할 때 컨텍스트 창은 훅이 본 창보다 앞서고 추정이 아니며(`context.exact`), 행의 사용률(`context.pct`)은 Claude Code가 잰 사용률, 곧 상태 줄이 찍는 수치다(보고하지 않았으면 트랜스크립트의 토큰을 그 창에 견준다). 주의의 `context_high`도 그 사용률에서 나온다: 인덱스는 그 창과 사용률(`knownContext`)을 주의와 행에 똑같이 넘기고, `contextInfo`(`src/core/metrics.js`) 한 곳이 정한다. 토큰 수(`context.tokens`)는 트랜스크립트의 것이 그 사용률과 1%p 안으로 맞을 때(Claude Code의 반올림)만 남고, 아니면 null이다. Claude Code가 센 토큰 수는 받지 않으므로 사용률과 어긋나는 수를 그 곁에 두지 않는다. 그때 페이지의 컨텍스트 칸과 다이제스트는 창과 사용률만 말하고, 칸을 펼쳐도 트랜스크립트의 최고치를 곁에 두지 않는다. 컨텍스트 칸이 "창 크기 가정"이라고 말하는 것은 창이 추정일 때(`windowInferred`)뿐이다. 그래서 페이지, 관제 터미널, 한눈, 다이제스트, 상태 줄이 한 수치를 보인다. 비용은 실시간 값이 된다(`cost.live`). 살아 있지 않거나 낡았으면 컨텍스트는 트랜스크립트에서 오고, 비용은 마지막으로 알려진 값(트랜스크립트의 비용 기록, 없으면 마지막 intake)이며 `cost.live`는 거짓이다. 행의 `meta`(effort, PR(주소는 가려서), 워크트리, 버전)와 사용량 한도는 마지막 intake에서 온다. intake는 훅의 신호가 아니다. intake만 있는 세션은 훅이 걸린 것으로 세지 않는다.

### 상태 줄이 그리는 것

그다음 `glance.json`을 읽어 줄을 만든다. 폭은 `COLUMNS`(없으면 80)에서 4칸을 뺀 것이다.

- **이 세션이 한눈에 있으면** `glanceLine` 그대로다. 다만 컨텍스트와 비용은 Claude Code가 방금 준 값(정확한 창, 실시간 비용)으로 바꾼다. Claude Code의 사용률을 알면 컨텍스트의 수치는 하나다. 예외는 살아 있는 프로세스가 세션을 말하지 않을 때다(레지스트리에 없거나 살아 있지 않아 `intakeApplies`가 거짓). 그때 관제탑은 트랜스크립트의 토큰을 가정한 창에 견주므로, 이 줄은 Claude Code의 수치(1M 창의 19%)를, 다른 화면은 관제탑의 수치(200k로 가정한 창의 93%)를 말한다. 어느 쪽이 맞는지는 재지 않았으므로 규칙은 그대로이고, 하네스는 이것을 상태 줄의 생략으로 적는다. 컨텍스트 경고는 관제탑이 자기 수치로 띄웠든 아니든 이 사용률에서 주의 규칙과 같은 문턱, 같은 조건으로 정한다(`contextLevel`, `src/core/metrics.js`: 80%부터 1, 92%부터 2. 작업 중이거나 나를 기다리는 세션에만): 관제탑의 컨텍스트 신호는 그 등급이 되고, 관제탑의 신호가 없거나 그보다 작으면 컨텍스트 경고가 신호 자리에 선다. 그 뒤는 다른 화면과 같은 `glanceLine`의 말이다: 말하는 신호(`toldSignal`)가 있으면 그것을, 없으면 컨텍스트 경고를 수치로 맨 앞에 그 등급의 색으로 말하고, 컨텍스트는 그 한 번만 말한다. 관제탑의 신호가 그 경고만큼 크면(`error_loop` 같은 것) 그 신호가 남고, 기다리는 승인이 있으면 승인이 신호 자리를 차지한다. 그때와 경고가 서지 않을 때(문턱 아래, 턴을 끝냈거나 쉬는 세션)는 수치 조각이 제자리에 남는다. 수치의 색은 세션의 상태와 관계없이 그 등급의 것이라(`contextLabel`), 턴을 끝낸 세션의 92% 이상도 빨강이다: 사람은 다음 프롬프트를 치기 전, `/compact`를 정할 때 이 줄을 본다. 관제탑이 아직 모르는 세션의 줄(Claude Code가 준 값 곁의 함대의 수)도 같다. 예외는 낡은 한눈 하나다. 한눈이 15–60초 낡았으면 줄 전체가 흐려지고(아래), Claude Code가 방금 준 수치도 함께 흐리다. 60초가 넘으면 한눈이 없는 것이라 수치가 다시 그 등급의 색이다. 관제탑에 걸린 승인 요청이 있으면 의도 자리에 "⚑ 관제탑 승인 대기 · 규칙 · 남은 시간"이 온다. 가장 급한 다른 세션은 이 줄이 다 들어가고도 자리가 남을 때 `│` 뒤에 붙는다. 그 조각은 상태 기호와 이름 뒤에, 관제탑 승인을 기다리면 그 말을, 내 차례면 둘째 줄의 배지와 같은 꼬리표를(`fleetLine`의 배지에서 이름 뒤의 것: 줄들이 말하는 신호, 없으면 실패 중, 그것도 아니면 보고), 그 밖에는 신호의 말을 단다. 그래서 두 줄이 한 세션을 같은 말로 말한다. 다른 세션이 관제탑 승인을 기다리면 그 세션이 가장 급한 것으로 먼저 뽑히고, 이 세션의 선택 조각(신호, 의도, 도구, 검증, 서브에이전트와 작업, 컨텍스트, 비용)보다 앞선다: 이 세션의 상태의 말과 `(추정)`, 이 세션 자신의 승인(규칙과 남은 시간)이 줄일 수 없이 남는 폭이면, 선택 조각을 줄이거나 빼서 그 세션을 붙인다(`besideOther`). 이 세션의 줄은 그 폭에서 `glanceLine`이 줄인 그대로라 이름이 먼저 잘린다. 그 폭에서 이 세션의 상태나 승인이 줄어야 하면 붙이지 않는다. Claude Code의 권한 프롬프트처럼 관제탑의 것이 아닌 대기는 줄이 다 들어갈 때만 붙는다.
- **한눈은 있는데 이 세션이 없으면**(관제탑이 아직 모르는 세션) 이름과 Claude Code의 값(컨텍스트, 비용, 5시간 한도, PR, 워크트리) 곁에 함대의 수를 둔다. 자리가 남으면 가장 급한 다른 세션이 붙는다. 그 세션이 관제탑 승인을 기다리면 Claude Code의 값을 줄여서라도 붙는다.
- **한눈이 없으면** 이름과 Claude Code의 값 곁에 "관제탑 꺼짐 · 게이트 꺼짐"을 둔다. 관제탑은 떠 있는데 한눈이 없으면 "관제탑 켜짐 · 한눈 파일 없음 (glance.write)"이다.

좁으면 오른쪽 조각부터 빠지고, 이름은 빠지기 전에 잘리며 3칸이 안 남으면 빠진다. 위의 낱말(관제탑·게이트의 말, 함대의 수)은 빠지지 않는다. 한눈이 15초 넘게 낡았으면 Claude Code가 준 컨텍스트 수치까지 줄 전체가 흐려지고 끝에 "n초 전 정보"가 붙는다. `--rows 2`이면 둘째 줄에 함대와 ` │ ` 뒤의 계정 띠가 오고, 첫 줄은 한도를 싣지 않는다. 띠는 `accountWords`의 말이다([함께 쓰는 말](#함께-쓰는-말)): 한눈 파일의 `account.stopped`와, 이 세션의 보고가 한도의 수를 가지면 그것, 아니면 한눈 파일의 `rate`로 짓고, 멈춤은 이 세션이 만난 것이 아니면 "(추정)"을 단다(`sessionId`가 이 세션). 함대가 없으면 띠가 줄을 시작한다(`head`). 함대의 배지가 "외 n"으로 접히면서 나를 기다리는 세션의 배지까지 접히거나 활동 중인 세션이 하나도 이름으로 남지 않으면, 둘째 줄은 배지 대신 함대의 수("⚑1 ●2 ◆2")를 쓴다(`fleetRow`). 어느 세션이 배지로 남았는지는 세션마다 가린다(`drawnOf`): `fleetLine`은 배지를 함대의 차례로 그리므로 줄의 k번째 배지는 그것이 그린 k번째 세션이다. 배지의 머리는 줄의 처음이나 배지 사이 막대(` │ `) 뒤에 있는 것만 센다. 작업 중의 스타일이 이름 조각처럼 무색이라(D78), 배지처럼 보이는 이름("⚑2 ")을 스타일로는 가를 수 없다. 그래서 번호 없는 나를 기다리는 세션 둘(배지 번호 1–9를 다른 세션들이 쥔 때)은 같은 모양이어도 서로의 배지로 여겨지지 않는다. 수의 줄은 ⚑를 마지막까지 남긴다. 함대의 수는 한눈 파일의 `fleet`이고, 그것이 없는 한눈(다른 쓰는 쪽, 다른 판)에서는 그 세션들을 `fleetOf`로 센 수다. 관제탑이 아직 모르는 세션의 첫 줄도 그 수를 쓴다. 띠는 묶음(멈춤, 그 멈춤이 걸린 한도의 종류, 5시간 한도, 7일 한도)째 오른쪽부터 빠진다(`fitGroups`). 함대가 40칸(`FLEET_MIN`)을 못 쓸 만큼 좁으면 먼저 빠지고, 첫 묶음 뒤의 묶음은 활동 중인 세션의 이름을 한 칸도 줄이지 않을 때만 남는다(D64의 보충). 묶음을 하나 뺀 자리에서, 활동 중인 세션을 모두 배지로 그리는 함대(`fleetPlan`의 `keepActive`)가 그 묶음 곁에서 얻는 이름 폭이 그 묶음을 뺀 자리에서 얻을 이름 폭(쉬는 세션은 접은 채, `foldIdle`)과 같을 때다. 뺀 뒤 남는 것이 첫 묶음뿐이면 그 자리에서는 함대 자신의 규칙(위의 `fleetLine`, 쉬는 세션은 접은 채)과 견주고, 그 규칙이 활동 중인 세션을 하나라도 "외 n"으로 빼면 묶음을 남긴다. 묶음을 하나라도 내준 뒤에는 쉬는 세션을 접은 채 두므로, 내준 자리는 쉬는 세션의 이름으로 가지 않고 남으면 빈칸이다. 첫 묶음만 남으면 함대는 남은 자리에 제 규칙대로 놓인다. 첫 줄의 5시간 조각(`--rows 1`에서 한눈이 이 세션을 모르거나 한눈이 없을 때 Claude Code의 값 곁에 선다)은 `rateStyle`의 색이고, 창이 이미 초기화됐으면 말하지 않는다. 무엇이 실패하든 상태 줄은 한 줄을 내고 0으로 끝난다(실패하면 "centaur 상태 줄 오류: …"). `settings.json`의 명령에 틀린 옵션이 있어도 그렇다: Claude Code는 0이 아닌 종료와 표준 오류를 보이지 않으므로, 무엇이 틀렸는지를 노란 한 줄로 말한다(`refuseStatusline`). `centaur statusline`은 상태 디렉터리가 이미 있으면 그 안의 `compile-cache/`에 Node의 컴파일 캐시(22.1 이상)를 둔다. 그 디렉터리를 만들지는 않는다.

`--then <명령>`은 사용자가 쓰던 상태 줄 명령을 같은 입력으로 먼저 돌리고, 그 줄들 뒤에 Centaur의 줄을 붙인다. 셸은 Claude Code가 고르는 것을 따른다(`shellFor`, GROUND-TRUTH §5). Windows에서는 Git Bash를 Claude Code와 같은 차례로 찾고(`CLAUDE_CODE_GIT_BASH_PATH`, 표준 설치 폴더, PATH의 `git` 옆), 없으면 있는 PowerShell을 Claude Code와 같은 인자로 쓴다. Windows에서 `SHELL`은 보지 않는다. 그 밖에는 `SHELL`이 sh 계열이면 그것, 아니면 `/bin/sh`다. 그 명령의 프로세스가 1초(`THEN_TIMEOUT_MS`. 테스트가 시간을 주지 않으면 늘 이것이다) 안에 0으로 끝나야 그 출력(64 KB까지)을 쓴다. 줄은 마지막 줄바꿈만 떼고 그대로 옮긴다. 끝난 뒤에는 출력이 닫히기를 50ms까지 기다리므로, 출력을 쥔 채 남은 백그라운드 자식이 있어도 기다리지 않는다. 1초 안에 끝나지 않으면 그 명령이 띄운 것까지 함께 끈다(`stopTree`). Windows에서 셸만 끄면 Git Bash의 런처만 끝나고 그 아래 명령은 받은 파이프를 쥔 채 남기 때문이다. 끝난 것을 본 명령은 출력을 기다리는 사이에 1초가 지나도 끄지 않는다. Windows에서는 그 pid가 이미 다른 프로세스의 것일 수 있다. `--setup`은 설정 조각만 찍고 설정 파일은 고치지 않는다. `statusLine`을 둔 설정 파일을 Claude Code의 우선순위로 찾아(`statusLineSettings`: 관리 설정의 `managed-settings.json`과 `managed-settings.d/`, 프로젝트의 로컬 설정, 프로젝트 설정, 사용자 설정의 차례) 효력이 있는 것이 다른 명령이면 `--then`으로 감싸고, 이미 Centaur의 것이면 그 항목이 상태 줄에 주던 것, 곧 앞에 둔 변수(`CENTAUR_LANG=en centaur …`, `env X=1 centaur …`)와 `--rows`·`--home`·`--then`을 새 조각에도 넣는다(`ownEntry`: `splitCommand`가 읽은 단어에서 변수는 명령 앞의 `이름=값`(`assignments`)으로, 나머지는 Centaur의 옵션으로 읽는다). `--setup`과 함께 준 `--rows`·`--home`은 그 항목의 것보다 앞선다(`setupText`의 `given`. `--home`은 `path.resolve`한 뒤 슬래시로). 함께 준 `--then`은 싣지 않고 경고 한 줄(`sl.setup.thenTyped`)로 그렇다고 말한다: `--then`으로 남기는 것은 효력이 있는 상태 줄뿐이다. 상태 줄을 정한 파일이 없을 때 넣으라고 말하는 사용자 설정은 `claudeRoot(env)`의 `settings.json`이다(`CLAUDE_CONFIG_DIR`이 없으면 `~/.claude/settings.json`으로 적는다). 따옴표를 벗긴 단어로는 셸이 `$`·`` ` ``·앞머리 `~`(변수 값에서는 `:` 뒤의 `~`도)를 풀었는지 알 수 없으므로 그런 값은 읽지 않는다. `--then`만은 예외다. 그 명령은 그것을 돌리는 셸이 다시 읽는다. 런처가 제 단어에서 쪼갠 것(`env -S '…'`)은 셸이 읽은 단어가 아니라 그 런처가 제 규칙으로 쪼갠 것이므로 읽지 않는다: 그렇게 나온 변수, 그리고 옵션의 단어 가운데 하나라도 그렇게 나왔으면(`splitOut`) 옵션 전부. 읽지 못한 것, 따옴표로 칠 수 없는 것, Centaur가 거절하는 옵션(그때는 옵션 전부)은 빼고 그 이름을 대며 직접 붙이라고 말한다. 그 항목이 centaur 말고도 돌리는 명령은 새 조각이 돌리지 않으므로 한 경고로 그 이름을 댄다(`aroundOf`): centaur 앞의 런처(`launchers`. 뒤의 변수만 두는 `env`·`cross-env`는 빼고), 그리고 다른 명령의 단어(`$(…)`, `holds`) 안에 든 것 말고 그 항목의 다른 모든 명령, 곧 앞의 `cd`·`export`, 뒤의 파이프, centaur를 감싼 셸(`sh -c '…'`)과 그 앞에 둔 변수다. Windows에서 앞에 둔 변수는 Git Bash만 읽으므로, 그런 조각에는 두 셸이 똑같이 읽는다고 하지 않고 PowerShell에서는 돌지 않는다고 말한다. 그리고 그 파일에 넣으라고 말한다. 더 낮은 파일에 넣은 것은 효력이 없기 때문이다. 효력이 있는 것이 관리 설정이면 사용자의 파일로는 이길 수 없다고 먼저 말하고, 조각은 그 설정을 관리하는 사람이 그 파일에 넣을 것으로 내놓으며, 쓰던 줄이 남는다고는 말하지 않는다. `centaur`가 PATH에 없으면 `node <경로> statusline`을 쓴다. 경로는 bash와 PowerShell이 똑같이 읽는 따옴표로 친다(`quoteFor`). Windows의 조각에서는 PowerShell이 따옴표로 읽는 인쇄용 따옴표(U+2018–U+201E, ‘ ’ ‚ ‛ “ ” „)가 든 낱말을 bash의 작은따옴표로 치지 않는다. PowerShell이 그 글자에서 bash의 따옴표를 끝내기 때문이다. PowerShell의 작은따옴표 안에서는 ‘ ’ ‚ ‛를 두 번 쓴다. 경로를 그렇게 칠 수 없으면 조각을 내지 않고 이유를 말하고, 쓰던 명령을 칠 수 없으면 `--then`을 빼고 직접 붙이라고 말한다. 경로가 플러그인 캐시 안이면(`plugincache.js`의 `inPluginCache`: `…/plugins/cache/` 아래, 또는 `CLAUDE_CODE_PLUGIN_CACHE_DIR`가 정해져 있으면 그 디렉터리의 `cache/` 아래) 업데이트로 바뀐다고 경고한다.

### centaur glance

- 살아 있는 쓰는 쪽의 `glance.json`이 있으면 그 파일 하나만 읽는다. 15초가 지났으면 "관제탑의 한눈이 n초 전 것입니다"를 붙인다.
- 없으면 세션 파일을 한 번 직접 읽고(관제탑과 같은 인덱스, 읽기 전용 데스크) 그렇다고 말한다: 관제탑이 없으면 "관제탑이 떠 있지 않아…", 관제탑이 `glance.write: false`로 돌면 "…쓰지 않아…", 그 밖에는 "관제탑의 한눈 파일이 없어…". 이때 상태 디렉터리에 아무것도 쓰지 않는다. 관제탑의 메모리에만 있는 승인 요청은 이 길에서 보이지 않는다. 이 인덱스는 관제탑처럼 흐르는 시계로 읽는다: 명령이 모듈을 읽고 세션 파일을 훑는 사이(긴 기록에서는 몇 초) 상태 줄이 쓴 intake도 미래의 것이 아니므로 그 세션을 말하고, 사용량 한도도 그렇다. 만든 한눈의 시각은 다 만든 때다. 찍는 시각과 경과 시간은 명령이 시작한 시각에서 잰다.
- 머리 줄은 함대의 수, 관제탑을 지켜보는 사람이 있는지("지켜보는 중"·"자리 비움"), 게이트, 한눈이 마지막으로 확인된 시각(파일 시각: 조용한 관제탑은 파일 시각만 옮긴다)이다. 내용이 그보다 먼저 바뀐 뒤 그대로면 "…부터 그대로"를 붙인다. 관제탑 없이 읽었으면 "관제탑 꺼짐 · 게이트 꺼짐"이고, 관제탑은 떠 있는데 한눈 파일이 없으면 "관제탑 켜짐"과 정책의 게이트다. 이 둘은 한눈 파일이 아니라 `tower.json`과 정책에서 읽는다. 그 아래(관제탑 없이 읽었다는 말이 있으면 그 아래)에 계정 띠를 찍는다. 한눈 파일의 `account.stopped`와 `rate`를 `accountWords`로, 세션을 이름 대지 않고(계정 자신의 띠라 멈춤에 "(추정)"을 달지 않는다) 줄을 시작하는 말로 짓고, 넘치면 묶음째 줄을 바꾼다. 그 아래로 세션마다 `glanceLine` 한 줄(쉬는 세션은 `--all`이 아니면 "쉬는 세션 n개" 한 줄로 접는다), 관제탑이 떠 있으면 마지막에 덱의 주소가 온다.
- 색과 링크는 출력이 터미널이고 `NO_COLOR`가 없을 때(`--color`면 언제나) 쓰고, `--plain`이면 쓰지 않는다. 관제탑이 떠 있으면 세션의 이름이 OSC 8 링크가 되어 덱의 `http://<관제탑 주소>:<포트>/#/s/<id>`를 연다. 링크에 티켓도 토큰도 없다. 그 주소의 토큰을 가진 브라우저만 들어간다. `--json`은 읽은(또는 만든, 위의 `kind: 'local'`) 한눈 파일을 그대로 찍는다.

### 탭의 진행 표시

훅은 답의 JSON 객체 하나에 `terminalSequence`를 더해 Windows Terminal의 탭 진행 표시(OSC 9;4)를 낸다(`src/hooks/signals.js`, D45, GROUND-TRUTH §5). `sequenceFor(event, input, env, policy, answer)`가 정하고, `runHook`이 답을 낸 뒤 `withSignals`로 합친다. 그 안에서 난 예외는 신호를 버릴 뿐 답을 바꾸지 않는다.

| 이벤트 | 탭 |
|---|---|
| `UserPromptSubmit`, `PostToolBatch` | 돈다(`ESC]9;4;3ESC\`) |
| `Notification`의 `permission_prompt`·`agent_needs_input` | 경고(노란색) 표시, 100%(`ESC]9;4;4;100ESC\`) |
| `Notification`의 `idle_prompt`, `Stop`, `StopFailure`, `SessionEnd` | 지운다(`ESC]9;4;0ESC\`). `Stop`을 훅이 막아 턴이 이어지면 돈다 |

- 켜지는지는 `ringApplies(env, policy)` 하나가 정하고, 훅과 `doctor --integrations`가 같이 쓴다: 정책의 `terminal.progress`가 `"off"`이면 끄고, 원격 세션(`CLAUDE_CODE_REMOTE`가 비어 있지 않고 `false`가 아님)이면 끄고, `WT_SESSION`이 비어 있으면 끄고, VS Code의 터미널(`TERM_PROGRAM`이 `vscode`)이면 Windows Terminal에서 띄운 VS Code가 `WT_SESSION`을 물려받았어도 끄고(D45, GROUND-TRUTH §5), 그 밖에는 켠다.
- `StopFailure`(API 오류로 끝난 턴)는 턴마다 한 번이라 도구마다 드는 비용이 없다. 훅은 오류의 종류만 텔레메트리에 남긴다.
- 서브에이전트의 이벤트(`agent_id`가 있는 입력)는 탭을 바꾸지 않는다. 다른 `Notification` 종류도 바꾸지 않는다.
- 내는 것은 위의 세 시퀀스뿐이다(`allowListed`). Claude Code가 받아 주는 목록(OSC 0/1/2/9/99/777과 BEL)보다 좁다.
- 게이트가 호출을 관제탑에 붙들고 있는 동안 `PreToolUse` 훅은 답하지 못하므로 탭은 도는 채다. 그 승인 대기는 상태 줄과 `centaur glance`가 보인다.

### 어디서 무엇이 되는지

`centaur doctor --integrations`(`src/cli/integrations.js`)는 이 기계에서 위의 것들이 되는지를 주어진 환경 변수·플랫폼·파일로 판단해 알리고, 아무것도 쓰지 않는다. 상태 줄이 어느 설정에서 `centaur statusline`을 부르는지(다른 명령만 있으면 `--then`으로 지키는 법), PATH의 `claude`(Windows에서는 `claude.exe`, `.cmd`, `.ps1`), 한눈 파일이 신선한지·낡았는지·없는지(관제탑이 떠 있는데 없으면 `glance.write`를 가리킨다), 탭 진행 표시가 켜지는지(`ringApplies`가 훅과 같이 정한다), 관리·프로젝트·로컬 설정의 상태 줄이 사라졌거나 대체된 판의 플러그인 캐시 경로를 부르는지(사용자 설정의 것은 `doctor`가 늘 본다, 규칙은 [자기 관찰](#자기-관찰-p9)의 상태 줄 경로)를 말한다. 상태 줄은 효력이 있는 것이 `centaur statusline`일 때만 ok이고 그 파일을 이름으로 말한다. 더 높은 파일이 Centaur의 것을 가리면 두 파일을 다 말하고 경고한다. 수준은 ok·warn·info뿐이고 doctor의 종료 코드에 들어가지 않는다. 환경 변수의 값은 제어 문자를 코드 포인트로 보이고 80자에서 자른다.

클라우드 세션에는 관제탑의 페이지도 상태 줄도 닿지 않는다. 그곳에서는 플러그인의 두 스킬이 같은 것을 낸다. `glance`는 `centaur glance --plain`의 출력을 코드 블록 하나에 그대로 찍고 아무것도 더하지 않는다. `snapshot`은 가린 스냅샷을 저장소 밖의 파일 하나에 쓰고 그 경로만 말하며, 어디에도 올리지 않는다.

## 관제 터미널

`centaur cockpit`(`src/cli/cockpit/app.js`)은 `watch`의 흐름 아래에 꼬리말 두 줄에서 네 줄을 두고, 그 터미널에서 지시·다음 프롬프트·메모·북극성을 쓰고 승인 요청을 결정한다(D49). 무엇을 말할지는 `feed.js`, 줄은 `lines.js`, 함대는 `fleet.js`, 키는 `keymap.js`와 `arming.js`([터미널에서 결정하기](#터미널에서-결정하기)), 그리기는 [화면](#화면과-키)이 맡고, 이 모듈은 그것을 엮는다. 트랜스크립트와 작업 공간의 글은 모두 화면의 `paint()`를 거쳐 터미널에 간다. 문구는 `web/js/strings/cockpit.js`(`ck.`)에 있다. 옵션과 키의 표는 [GUIDE](GUIDE.md#관제-터미널-centaur-cockpit)에 있다.

### 포트

관제탑과의 관계는 `cockpit/port.js`의 포트 하나로 감춘다. 포트는 `mode`, 행동할 수 있는지와 그 이유와 링크·티켓을 만들 수 있는지(`can: { act, why, tickets }`), 읽기(`rows()`, `detail(id)`, `approval(id)`, `raw()`, `health()`), 닿지 않던 관제탑에 다시 묻기(`probe()`), 사건(`on('change' | 'approval' | 'gone' | 'alarm')`), 행동(`act.decide`, `act.directive`, `act.memo`, `act.pin`, `act.seen`, `act.presence`, `act.ackPolicy`, `act.ticket` 같은 것)을 가진다. 행동은 모두 [행위자와 경로](#행위자와-경로)의 경로를 부르는 HTTP 요청이고, 거절은 문이 준 상태와 코드(`PortError`)로 돌아온다. 같은 계약 테스트(`test/unit/port.test.js`)가 세 포트에 돈다.

| 모드 | 언제 | 읽기 | 행동 |
|---|---|---|---|
| `host` | 이 상태 디렉터리에 살아 있는 관제탑이 없다(`attach.js`의 `findTower`: `tower.json`의 하트비트와 살아 있는 pid) | `runTower({ quiet: true })`로 이 프로세스에 띄운 관제탑의 인덱스와 데스크를 직접. 사건은 인덱스의 `change`와 `auth`의 경보, 그리고 같은 문의 `/api/stream`에서 `approval`만(새 승인 요청을 다음 회차까지 기다리지 않고 바로 본다) | `auth.mintConsole('관제 터미널')`이 메모리에 만든 자격 증명을 `x-centaur-client`에 실어 `127.0.0.1:<포트>`로. 문은 다른 행위자와 같이 범위와 상한을 보고 `by`를 적는다(D31). `tickets: true` |
| `attach` | 관제탑이 떠 있고, 에코를 끈 입력(`readTicket`, 글자는 •)으로 받은 티켓을 `POST /api/claim`(`x-centaur-ticket`)이 받아 주었다 | `/api/overview`, `/api/sessions/<id>`, `/api/approvals/<id>`. 사건은 `/api/stream`의 SSE(`change`, `approval`, `alarm`)이고 끊기면 2초 뒤 다시 잇는다 | 받은 자격 증명(페이지 티켓이면 실행 토큰)을 포트의 클로저에만 두고 같은 경로로. 터미널 행위자는 티켓을 만들 수 없으므로(D32) `tickets`는 페이지 티켓으로 붙었을 때만 참 |
| `read-only` | 티켓 자리에서 Enter만이나 Esc, 티켓 거절(`why: 'unattached'`), 또는 `--frame`(`why: 'read_only'`) | `watch`처럼 자기 인덱스와 읽기 전용 데스크. 회차마다 바뀐 트랜스크립트(10번째마다 전체)와 다시 쓰인 데스크 저널(`Desk.reread`)을 읽는다. 기다리는 승인은 `readGlance`의 세션·규칙·시각과 `grants`(참·거짓이 아니면 `null`)만, id 없이(`glance: true`) | 모두 403과 그 이유(`unattached`이면 `A`로 붙으라고)로 거절한다 |

- 티켓은 `parseTicket`이 32자 티켓이나 `ticket=`이 든 링크에서만 꺼낸다. 명령줄, 환경 변수, 파일에서 받는 길은 없고, 받은 글은 화면에 `•`로만 그려지며 상태 디렉터리에 쓰지 않는다(D32, D34). 티켓 자리의 Ctrl+C는 아무것도 열지 않고 끝낸다. `runCockpit`은 티켓을 묻기 전에 `onStop`에 임시 멈춤을 걸어 두므로, 그 자리의 SIGTERM·SIGHUP도 `readTicket`의 입력을 닫아(`cancel`) 붙여넣기·포커스 보고와 raw 모드를 되돌리고 아무것도 열지 않는다. 관제 터미널이 서는 사이에 온 멈춤은 선 뒤 바로 `stop()`한다. `--attach`는 관제탑이 없으면 띄우지 않고 오류로 끝난다. `--demo`는 데모 관제탑(`runTower({ demo: true })`, 임시 디렉터리)을 품는다.
- 포트가 행동을 잃는 까닭은 셋이다. 요청이나 스트림이 401을 받으면 `revoked`다. 붙은 포트의 요청이 닿지 않으면 그때 `tower.json`을 다시 읽어(`findTower`), 붙을 때의 관제탑(pid와 포트)이 아닌 관제탑이 떠 있으면 `restarted`, 아니면 `unreachable`이다. 다시 시작된 관제탑은 이 터미널의 자격 증명을 모르므로 401보다 앞서 이렇게 안다. 어느 쪽이든 `can = { act: false, why }`로 바뀌고 `gone({ why, message })`을 까닭마다 한 번 낸다. 그 뒤의 행동은 관제탑에 묻지 않고 그 자리에서 거절한다.
- 행동을 잃은 붙은 관제 터미널은 까닭을 한 줄 찍고, 같은 회차부터 로컬 읽기 포트(`source()`)로 읽어 흐름을 이어 간다. 초안은 그대로 남는다. `unreachable`이면 회차마다 `probe()`가 `/api/health`를 묻고, 같은 관제탑이 답하면 행동을 돌려주고 "다시 닿았습니다"를 찍는다. 그사이 다른 관제탑이 떠 있으면 `restarted`로 바뀐다. `A`(관제 화면에서, 열린 것이 없고, 앞의 글자 키에서 1.5초 뒤, 행동할 수 없을 때만)는 품은 관제탑이면 새 관제 자격 증명을 만들고(`reattach()`), 아니면 에코를 끈 티켓 편집기를 열어, 그때 `findTower`가 가리키는 관제탑에 받은 티켓으로 새 포트를 만든다.
- 품은 관제탑의 로그는 `⚠ 관제탑: …` 줄로, 붙은 관제탑의 경보는 `⚠ 관제탑 경보: …` 줄로 흐름에 온다.

### 보기

- 1초마다(`tick`) 읽기 전용 포트(행동을 잃은 붙은 관제 터미널의 로컬 읽기 포트도)는 읽기를 한 번 하고, 어느 모드든 `look()`이 돈다. `rows()`의 행과 결정되지 않은 승인 요청에서 따라갈 세션을 고른다. 기본은 살아 있거나 12시간 안에 움직인 세션, `--here`는 이 폴더 안의 그런 세션과 폴더의 가장 최근 세션, `--session`은 id나 그 앞부분, `--all`은 모두다. 최근 것부터 24개(`FOLLOW_MAX`)까지이고 포커스한 세션은 늘 든다. 범위를 벗어난 세션은 기억과 함께 버린다.
- 함대는 한눈 파일처럼 `glanceEntries`와 `fleetOf`가 만든다. 붙은 관제 터미널은 `/api/overview`의 행으로, 읽기 전용 관제 터미널은 스스로 읽은 인덱스의 행과 한눈 파일의 승인 요청으로, 품은 관제 터미널은 관제탑의 인덱스로 만든다. 어느 쪽이든 컨텍스트, 비용, 대기열, 메모의 수는 행의 것이다. 배지는 앞 회차의 함대에서 이어받는다. 포커스가 없으면 함대의 첫 세션(가장 급한 것)이다.
- 세션마다 행의 열쇠(마지막 시각, 상태와 이유와 그 시작, 증거, 서브에이전트, 대기 지시, 주의 신호, 수, 작업, 오류, 기다리는 승인 수)를 앞의 것과 견준다. 같으면 실시간 줄만 행에서 다시 만든다(상태, 신호, 활동, 컨텍스트처럼 시계로 바뀌는 것은 행이 싣는다). 다르거나, 그 세션의 `change`가 왔거나, 가진 상세에 자기 트랜스크립트로 일하는 서브에이전트가 있고 마지막으로 읽은 지 10초(`AT_WORK_EVERY_MS`)가 지났으면 상세를 읽어 `observe(mem, viewOf(d), { depth, checks, extraRules })`에 넘긴다(`watch`와 같은 규칙, [무엇을 따라가나](#무엇을-따라가나)). 10회차마다 늘 다시 읽지는 않는다(D38의 보충). 깊이는 포커스한 세션이 `phase`, 나머지가 `turn`이다(D36). 둘 이상을 따라가면 줄 앞에 세션을 붙인다. 100칸 이상이면 배지와 11칸 이름(`│ `까지 16칸)이다. 그보다 좁으면 꼬리말의 B 행이 그 배지로 부르는 세션(`footer.js`의 `fleetNamed`: 그 자리에서 `fleetPlan`이 그리는 세션)은 배지와 상태 기호(`1⚑│ `, 4칸)뿐이고, 이름은 그 세션의 `━━` 줄에 남는다. 줄 앞은 배지의 꼬리표 색(`TAG_STYLES`, 배지 번호로 번갈아)이고, 상태 기호만 그 상태의 스타일이다(D78). B 행이 부르지 않는 세션("외 n", "○ n"에 든 것, 배지가 없는 것)은 배지·기호·6칸 이름(12칸)이다. 줄 앞은 찍을 때의 것이다. `hello` 아래에는 행의 `meta`를 `metaWords`로 찍는다. `f`를 켠 동안 다른 세션의 박자는 기억만 하고 찍지 않는다. 다시 꺼도 그 줄은 나오지 않는다.
- 포커스를 옮기면 그 세션에서 포커스가 마지막으로 떠난 뒤의 프롬프트와 의도(`recap(view, { since })`, 여섯까지)를 머리 줄 아래 찍고, 그 세션을 국면 깊이로 다시 읽는다. 머리 줄 바로 아래에는 그 행의 `since`를 `sinceWords`로("마지막으로 본 뒤 · …") 찍는다.
- 흐름의 머리(`tellHead`): 첫 회차에 계정 띠(`accountWords`, 세션을 이름 대지 않은 계정의 것), 함대가 마지막으로 본 뒤 한 일(개요의 `fleetSince`를 `sinceWords`로. 페이지와 같은 합이다. 개요가 그것을 싣지 않으면 따라가는 행으로 센다), 그리고 행이 `hookErrorsGrew`를 말하면 `hookErrorsWords`를 찍는다. 그 뒤에는 바뀔 때만 다시 찍는다: 계정 띠는 멈춤이 시작되거나 그 세션이나 풀릴 때가 바뀔 때, 훅 오류는 늘지 않다가 다시 늘기 시작할 때다.
- 관제탑을 품거나 스스로 읽는 동안에는, 출력이 터미널이면 커서가 선 행에 무엇을 읽는지("세션 n개를 읽는 중 (x MB)…", `readingOf`) 찍고 다 읽으면 지운다. 흐름은 그 자리에서 시작한다.
- 말한 박자는 5,000개까지 시각과 함께 남긴다. `--away`분(기본 10) 동안 키가 없다가 키나 포커스가 오면 `awayDigest`가 그사이의 박자를 세어 한 번 찍는다. 보는 사람이 없어 게이트가 비켜선 승인(`passed`)은 터미널로 넘어간 승인과 따로 센다: 터미널로 간 것이 아니다.
- 종은 `chime(이전 함대, 함대, { followed, focused, bell })`이 정한 것과, 처음 보는 승인 요청 id에 울린다. 본 id와 말한 정책 문제처럼 요청마다 하나씩 느는 집합은 `commands.js`의 `remember()`로 가장 최근 1,000개(`KNOWN_MAX`)만 둔다(`watch`의 말한 승인 대기도 같다). 첫 회차에는 울리지 않고 `--bell off`면 울리지 않는다. 화면이 5초에 한 번까지로 줄인다. 창 제목은 나를 기다리는 세션과 안 읽은 보고의 수로만(`⚑2 ◆1 · centaur`), 작업 표시줄은 `chime`의 상태(훅과 같은 셋)로 쓴다(D45, D78).
- `look()`은 10초마다 그 앞에서 `health()`로 누가 보고 있는지(`watchers`, `you`), `console.presenceMinutes`, 지금 정책의 `gate`(승인 창에 넘긴다, 아래), 정책 문제(문장마다 한 번), 정책 파일 변경(확인할 때까지 한 번)을 읽는다. 행동을 잃은 동안은 로컬 읽기 포트의 것을 읽는다. 관제 신호(`POST /api/presence`)는 시작할 때, 키나 포커스가 올 때 10초에 한 번까지, 그리고 마지막 키나 포커스에서 `presenceMinutes` 안인 동안 회차마다 10초에 한 번까지 보낸다. 읽기 전용이면 보내지 않는다.

### 꼬리말

`footer.js`의 `footerRows(model, { cols, rows, now })`는 순수 함수다. 모델(함대, 포커스, 기다리는 승인, 포커스한 세션의 실시간 데이터, 대기 지시 수, 보는 사람, 관제탑의 건강이 말하는 게이트 정책, 행동할 수 있는지, 열린 줄, 전달의 말)에서 행을 낸다.

| 행 | 언제 | 무엇 |
|---|---|---|
| A | 승인 요청이 기다릴 때 | 가장 오래된 요청: 기다리는 수, 세션의 배지와 이름, 규칙, 명령의 첫 줄(`exact()`로, 승인 창과 같은 글자), 훅의 기한까지 남은 시간. 읽기 전용이면 명령 없이 "결정은 관제탑에서" |
| B | 늘 | `fleetLine`의 함대(자르는 차례는 [무엇이 새 소식인가](#무엇이-새-소식인가)의 `fleetPlan`)와 오른쪽의 보는 사람(`관제: 이 터미널·페이지`). 없으면 그때 승인 요청이 어디로 가는지를 게이트 정책대로, 페이지의 "자리를 비우면"(`cl.away.*`)과 같은 뜻으로 말한다: `whenUnwatched` `"ask"`면 "보는 사람 없음 — 승인은 터미널로", `"pass"`면 "보는 사람 없음 — 게이트가 비켜섬", 게이트가 꺼져 있으면 "보는 사람 없음 — 게이트 꺼짐". 어느 말도 `"ask"`의 말보다 넓지 않다(`footer.test.js`): 함대에 남는 자리는 어느 정책에서도 `"ask"`일 때보다 줄지 않는다. 행동할 수 없으면 그 대신 `ck.why.<이유>.short`. 편집기가 열려 있으면 `deliverOf`의 받는 세션과 전달의 말 |
| C | 늘 | 열린 줄(잠금, 확인 줄, 편집기, 복사 메뉴, 4초짜리 알림) 또는 포커스한 세션의 `liveLine`과 `⏎n`. 그 줄이 컨텍스트를 말하면 그 조각 바로 뒤에 다음 압축까지의 거리(`compactionWords`, `besideContext`)가 온다. 상태는 `stateLabel(state, basis)`로 그려 추정한 상태에 `(추정)`이 붙는다(세션 목록 창과 `watch`의 실시간 줄도 같다) |
| D | 창이 28행(`FOOTER_HINT_ROWS`) 이상일 때 | 모드에 맞는 키 안내(행동할 수 있음, 편집 중, 읽기 전용, 붙지 않음, 행동을 잃음). 폭이 모자라면 항목째 뺀다: 새 창의 키(`p`, `h`, `g`)를 먼저, 다음은 오른쪽부터, `s`는 그 뒤에. `?`와 `q`, 그 행의 일인 `A`·`Ctrl+S`·`Esc`는 남긴다. 편집기가 열려 있으면 C 위로 올라가 캐럿이 마지막 행에 선다 |

승인 요청이 기다리는 세션은 그 세션의 레코드가 무엇을 말하든 B와 C 행에서도 나를 기다린다(`waitingOf`). 상태와 신호는 코어의 규칙에서 온다: 데스크가 요청을 든 세션에 코어가 주는 상태(`approvalStatus`, 관측한 나를 기다림, 가장 이른 요청부터)와 그 상태에서 코어가 세우는 신호(`needsYouSignal`, 관측이면 등급 3)다. 그래서 C 행은 관제탑이 읽은 세션처럼 "승인 대기"를 말한다. 이미 나를 기다린다고 말하고 줄이 말하는 신호가 있는 세션은 제 말(얼마나, 왜)을 지킨다. 신호 없이 나를 기다리는 세션은 얼마나는 지키고 승인을 말한다.

행은 고른 글자(`steady()`)로 만들고 그린 칸으로 재어 `cols − 1`을 넘지 않는다. `--no-footer`면 C 하나만 그린다. 확인 줄은 숫자를 칠 수 있게 된 뒤에만 숫자를 보이고, 그때까지 남은 초를 센다. 그 시각에 맞춰 다시 그린다.

### 쓰기와 행동

- 키는 `press(k)`가 받는다. 티켓 편집기, 복사 메뉴, `A` 순으로 먼저 보고, 나머지는 `step(keys, k, { mode, overlay, editorText, editor, armed })`가 정한 것을 한다([터미널에서 결정하기](#터미널에서-결정하기)). 승인 창이 열려 있으면 확인 줄과 확인된 행동 말고는 창이 키를 받는다.
- 편집기(`tty/editor.js`)는 꼬리말의 C 행에 연다. 초안은 종류와 세션마다 남고, 지난 글은 종류마다 50개까지 ↑↓로 고른다. 검토 키의 확인 줄이 숫자를 받으면 지시와 다음 프롬프트는 `act.directive(sid, { text, when })`, 메모는 `act.memo(sid | '*', text)`, 북극성은 `act.pin`으로 간다. 받아들여지면 초안을 지우고 알림을 띄우고 그 세션을 다시 읽는다. 거절되면 `err.code.<코드>`의 말로 알리고 편집기는 그대로 둔다. 읽기 전용 모드면 편집기를 열지 않고 이유를 말한다. 401로 행동을 잃은 관제 터미널은 편집기를 열어 초안을 쓸 수 있고, 보내기에서 이유를 듣는다.
- 확인 줄의 말은 `commands.js`의 `whatOf`가 대상과 효과로 만든다. 관제탑을 품은 관제 터미널을 끝낼 때는 관제탑도 멈춘다는 것과, 기다리는 승인 수(터미널 질문으로)와 대기 지시 수(초안으로)를 말한다. 행동할 수 없는 관제 터미널에서 바깥으로 가는 키(끝내기 말고)는 확인 줄 대신 그 이유를 말한다. 링크나 티켓을 만드는 키(`o`, `T`, 승인 창의 `o`)는 포트의 `can.tickets`가 거짓이면(터미널 티켓으로 붙음) 확인 줄을 열기 전에 이 연결로는 만들 수 없다고 말한다.
- `o`는 `act.ticket('page', { next: '/s/<id>', launcher: true })`로 받은 일회용 링크를 브라우저 실행기(`src/cli/browser.js`의 `openBrowser`: Windows는 `rundll32 url.dll,FileProtocolHandler`, macOS는 `open`, 그 밖은 `xdg-open`)의 인자로만 넘긴다. 셸을 거치지 않는다. `cmd.exe`는 링크의 `&`를 명령 구분자로 읽기 때문이다. 관제탑의 `--open`도 같은 실행기를 쓴다. 실행기의 인자는 다른 프로세스가 읽을 수 있으므로 문은 `launcher: true`인 페이지 티켓을 `LAUNCHER_TICKET_MS`(30초)만 살게 한다(D32). `T`는 `act.ticket('terminal')`로 받은 티켓을 대체 화면의 창에만 그리고, `y`로 OSC 52 복사를 한다. 닫으면 화면에서 지워진다. 그 창의 글은 창 너비에서 낱말째 줄을 바꾼다. 창이 낮으면 창이 있는 까닭인 키 안내(`y`와 Esc, 늘 마지막 행)와 티켓이 먼저 남고, 빈 줄, 닫으면 지워진다는 말, 만료 시각, 안내 글(끝 줄부터), 제목, `y`가 한 일의 순서로 빠진다. 남는 행은 제 순서를 지킨다. `y`의 복사 메뉴는 재개 명령(`resumeLine`, 셸에 맞춰), 마지막 보고(보고가 있는 마지막 턴이 닫은 글(`final`), 없으면 그 턴 안에 남은 보고), 마지막 보류 지시를 OSC 52로 보낸다. 보고는 이야기가 둔 글이다: 이야기는 응답을 잘라 두므로([세션 모델](#세션-모델)), `cut`이 달린 보고는 더 긴 보고의 앞부분이고, 알림이 그렇다고 말한다(`ck.copy.reportCut`). 길이나 마지막 글자로 짐작하지 않으므로 꼭 그 길이에 제 `…`로 끝나는 보고는 보고라고 말한다. 나머지를 찾아 대화 기록을 다시 읽지 않는다. 보류 지시를 복사하면 페이지처럼 `act.copied(sid, id, rev)`로 "복사됨"을 남긴다. 그 뒤 같은 글의 사람 프롬프트가 오면 데스크가 손으로 전달된 것으로 본다(`observePrompts`). 행동할 수 없으면 복사만 하고 표시하지 못했다고 말한다.

### 겹쳐 보기와 승인 창

- 겹쳐 보기 창은 화면의 대체 화면에 그린다. 창의 마지막 행은 꼬리말의 C 행(`lineOf`)이라서 창 안에서도 확인 줄과 편집기가 보인다. C 행이 비어 있어도 그 행은 창에 주지 않는다. 편집기나 확인 줄이나 알림이 뜨고 사라져도 창의 크기가 그대로여야 승인 창이 크기가 바뀐 것으로 보고 장전을 풀거나 다시 자리 잡지 않는다. 그래서 거부 사유를 검토하면 거부가 장전된 채 창으로 돌아온다. 창은 `overlays/index.js`의 `overlayFor`가 고른다: 도움말(`help.js`, `bindings()`가 `KEYMAP`에서 만든 표를 종류별로), 세션 목록(`sessions.js`, 글자로 찾고 Enter나 배지로 포커스), 승인 창, 그리고 아래의 작업(`agents.js`, `g`)·흐름(`flow.js`, `h`)·대기열(`queue.js`, `p`)·파일(`files.js`, `w`)·브리핑(`brief.js`, `b`) 창.
- 승인 창은 `overlays/approval.js`가 `tty/approve.js`의 `createApproveOverlay`에 포트를 이은 것이다. 회차마다 id가 있는 기다리는 요청을 카드로 넘긴다(읽기 전용의 글랜스 항목은 id가 없어 카드가 되지 않고, `v`는 이유를 말한다). 개요가 머리만 실은 요청(`length`가 명령 길이와 다른 것)은 `approval(id)`로 전체를 받아 바꿔 넣는다. 머리만 있는 카드에는 결정할 수 없다(D41).
- 결정은 창이 계산한 그대로의 `shownLength`와 사유를 싣고 `act.decide`로 간다. 거절은 `{ ok: false, code, decidedBy, decision, message, said }`로 창에 돌아가, 창이 다른 곳에서 누가 어떻게 결정했는지 말한다. 결정을 전하지 못한 까닭(`said`)은 관제 터미널의 다른 거절과 같은 곳(`commands.js`의 `refusalOf`)에서 같은 말로 만든다: 포트 자신의 이유(자격이 거둬짐, 관제탑에 닿지 않음 따위)는 꼬리말의 `ck.why.<이유>.short`, 관제탑의 거절은 `err.code.<code>`. 바깥에서 온 글이 섞이면 그 부분만 창이 명령을 그리듯 그린다. 창이 다시 그려 달라고 하면(`repaint`) 화면을 지우고 창을 다시 그린다. 거부 사유 편집기에 친 키는 창의 쉼을 다시 센다(`typed`). 포커스 보고는 입력에서 창으로 간다. 허용이 무엇을 하는지는 요청의 `grants`로 말한다([승인 요청](#승인-요청)). 정책이 바뀌어도 그런 카드의 말과 그 카드에 장전된 결정은 그대로다. `grants`가 없는 요청만 `health()`가 읽은 지금 정책으로 말한다. 창을 열 때 한 번 더 읽고(`health({ opening: true })`), 값이 바뀌면 `grants()`가 그런 카드에 새 말을 준다. 결정은 화면의 카드에만 장전되고 사유도 그 카드에 쓰므로, 옛 뜻 아래에서 걸어 둔 것은 보던 카드에만 있을 수 있다. 그래서 보던 카드나 거부 사유를 쓰는 카드가 `grants` 없는 요청일 때만 `grants()`가 같은 카드로 창을 새로 만들어 장전 없이 다시 그리고 참을 낸다. 보던 카드가 `grants`를 실은 요청이면 창과 장전은 그대로이고 다른 카드의 말만 바뀐다. 사유를 쓰는 카드는 사유 키가 거부 사유 편집기를 연 카드다. 검토가 돌아오거나(`reason()`), 창이 닫히거나(`close()`), 창에 다시 키가 닿을 때까지 그렇다. 관제 터미널은 편집기가 앞에 있는 동안 창에 키를 주지 않으므로, 창에 닿은 키는 편집기가 검토 없이(Esc) 닫혔다는 뜻이다. 그래서 Esc로 편집기가 닫힌 뒤에도 창에 키가 닿기 전까지는 그 카드가 사유를 쓰는 카드다. 확인 줄을 여는 키(`o`)와 그 확인 코드는 창에 닿지 않는다. C 행에 정책이 바뀌었다고 띄우는 것(`ck.approval.policy`)은 바뀐 것이 사람에게 닿았을 수 있을 때뿐이다. `grants()`가 창을 새로 만들었고, 이 읽기가 시작되기 전부터 열려 있던 그 창이 아직 열려 있고, 장전된 결정이나 카드에 남긴 사유가 있거나(`held()`) 거부 사유 편집기가 열려 있어야 한다. 창을 여는 읽기는 띄우지 않는다. 닫힌 창에는 장전된 것이 없고, 지금 정책은 창의 말이 보여 준다. 사람이 쓴 것은 새 창으로 옮긴다. 옛 창에 넘긴 거부 사유는 `approval.js`가 카드 id별로 기억해 두었다가 새 창에 같은 키로 다시 넣는다. 사유 키(`approve.reason`)를 보내고 시각 없는 검토(`reason(text, null)`)로 돌려주면 창은 사유만 남기고 장전하지 않는다(`arming.armDeny`는 시각이 없으면 장전하지 않는다). 쓰던 사유가 있으면 그 카드에 사유 키를 다시 보내 두고, 다음 요청 키로 보던 카드로 돌아간다. 쓰던 사유를 검토하면 그 카드가 화면에 있는 한 사유는 남고 거부는 장전되지 않는다. 사람은 옛 뜻 아래에서 쓰기 시작했으므로 `d`부터 다시 하고, `reason()`은 `{ refused: 'policy' }`로 답해 C 행이 그렇게 말한다(`ck.approval.policy.reason`). 그 카드가 화면에 없으면 창의 말대로 보던 요청이 바뀌었다고 한다.
- 창은 `create(ctx)`가 만드는 `{ title(), render({ cols, rows }), key(k), refresh?() }`이다. `render`는 행을 내고, `key`는 받은 키면 참을 낸다. 관제 터미널은 한 번 볼 때마다 열린 창의 `refresh()`를 부른다. Esc와 `q`는 어느 창이든 닫고(세션 목록에서 찾기 글을 친 동안의 `q`는 글자다), 창 안의 `q`는 끝내기가 아니다. ctx는 포트, 포커스, 시계, 이 창이 아직 화면에 있는지(`shown()`), 확인 줄(`confirm(id, 말, 조각?)`, 숫자가 쳐지면 참, 창이 닫히면 거짓. 조각은 대기열 창의 것), 편집기, 복사(OSC 52), `redraw()`, `track(p)`(`cockpit.settle()`이 기다릴 일), `can()`, 보좌 세션의 상태(`assist()`), 관제 터미널이 도는 동안 남는 창의 것(`kept(key)`), 보좌 실행 지켜보기(`watchAssist`, `lastAssist`, `assistLost`), 세션 이름, 정책 파일 경로를 준다. 화면에 없는 창의 `confirm`은 묻지 않고 바로 거짓이다. 다른 행동의 확인 줄이 기다리는 동안에도 그렇다. 그 줄을 바꾸거나 취소하지 않는다. 같은 창이 앞서 연 자기 확인 줄만 바꾼다. 포트에서 읽는 창은 `frame.js`의 `loader`로 읽고, 읽기가 끝나면 다시 그린다. 사람이 숫자를 치기를 기다리는 것은 `track`에 넘기지 않는다. 숫자가 쳐진 뒤의 보내기만 기다릴 일이다. 행은 `frame.js`의 `createList`가 `cols − 1` 안에 놓는다. 넘치면 위치와 키 안내를 마지막 행에 둔다. 키 안내는 항목째 맞춘다: 들어가지 않는 항목은 오른쪽부터 빠지고, 창을 닫는 Esc와 `q`는 남는다. 세션 목록 창과 `T`의 티켓 창(`y`도 남는다), 승인 창(`a`와 `d`도 남고, 그 창이 쓰는 정해진 알파벳의 셈으로 잰다)의 키 안내도 그렇고, 꼬리말 D행과 같은 함수(`hints.js`의 `fitHints`)다. 글은 모두 `steady()`를 거친다.
- 작업 창(`g`)은 상세의 `jobs`(`core/jobs.js`)를 보인다. 워크플로 실행마다 상태, 근거(`jobBasisWord`, 관찰이 아니면 "(추정)"), 끝난 단계 수, 토큰, 단계별 에이전트를 보이고, 이어서 서브에이전트, 백그라운드 셸, 모니터를 보인다. 모든 행이 근거를 단다. 추정의 표시는 터미널과 같은 "(추정)"(`wd.inferred`) 하나다. 실행의 에이전트는 실행 기록이 있으면 그 기록에, 없으면 일지와 대화 기록을 읽은 추정에 선다. 서브에이전트는 끝났으면 세션의 대화 기록에 남은 것이고, 실행 중과 조용함은 피드의 에이전트 박자처럼 추정이다. 에이전트의 마지막 도구는 `lastTool`의 이름이다. 에이전트든 실행·셸·모니터든 창이 모르는 상태는 실행 중이 아니라 알 수 없음(받은 낱말과 함께)으로 보인다. 상태가 알 수 없음인 것은 무엇이든 흐르는 시계("…째")를 달지 않는다. 그 까닭(완료 알림도 실행 기록도 없음, 컨테이너가 다시 시작되기 전)은 코어가 알 수 없음이라고 읽은 것에만 붙는다.
- 흐름 창(`h`)은 `turnIndex`의 턴마다 한 줄을 보인다. 사람이 치지 않은 턴은 깨운 종류의 기호(`wakeGlyph`)와 그 말(`wakeLabel`)로 시작한다. 이어 돈 자동 턴은 `foldAuto`로 접고, 접힌 줄은 수만 말한다. 위에는 북극성과, 의도를 말한 마지막 턴의 의도 셋을 둔다. Enter로 턴을 펼치면 의도, 보고의 머리, 바꾼 파일이 나온다. 펼친 것은 `kept('flow:<id>')`에 남는다. `r`은 고른 턴의 원본 레코드를 그 턴 시작부터 40개까지 `port.raw`로 읽어 JSON으로 보인다(레코드마다 4000자까지). `d`는 `decisionsOf`를 가벼운 상세와 같은 입력(상세의 명령과 `prs`)으로 불러, 기계 밖으로 나간 푸시와 PR까지 페이지와 같은 말(`flow.kind.d.*`, `flow.ap.*`, `flow.out.*`, `item.held.*`, 푸시와 PR은 `outboundWords`)로 보인다.
- 대기열 창(`p`)은 상세의 지시를 전달 시점별(지금, 턴 끝은 보낼 순서대로, 보류)로 보인다. 이어서 끝난 것 여덟 개, 이 세션의 메모와 모든 세션의 메모(`port.memos`)를 보인다. 보류된 까닭은 `f.held.*`의 말로 쓴다. `t`는 시점을 지금 → 턴 끝 → 보류로 바꾸고(`editDirective`), `r`은 보류를 풀고(`release`), `Del`은 지시를 취소하거나 메모를 지우고, `c`는 복사한 뒤 복사됨으로 표시한다(`copied`). 이 넷은 `rev`를 싣고 확인 숫자 뒤에 간다. 저절로 풀리는 보류(`release.js`의 `SELF_LIFTING`)에서 `r`은 그렇다고 말만 한다. 이미 복사된 지시와 메모에서 `c`는 복사만 한다. 줄바꿈과 탭 밖의 제어 문자가 든 글은 `c`가 복사하지 않고(확인 숫자도 묻지 않는다) 까닭을 말한다. 관제 터미널의 `y` `h`(보류된 지시)와 `y` `l`(마지막 보고, 모델의 글)도 같은 검사로 거른다(`commands.js`의 `pasteRefusal`). 말은 관제 터미널의 것이다: 거기서 `v`는 승인 창이므로, 지시는 `p` 창의 `v`로, 보고는 `o`의 페이지에서 본다고 말한다. 붙여 넣으면 ESC가 붙여넣기를 끝내 나머지를 친 키로 만들고, 홀로 선 CR은 Enter가 되고, 양방향 제어는 보이는 글을 바꾼다. 파일 창의 `c`와 달리 줄바꿈은 받는다. 여러 줄 지시를 문에서 붙여 넣는 것이 훅 없는 세션에 지시가 가는 길이기 때문이다. 순서 바꾸기는 없다. 데스크에 없기 때문이다. 행은 글의 첫 줄과 남은 줄 수(`↵+n`, `oneLine`)를 보이고, 확인 줄도 첫 줄과 남은 줄 수를 말한다. 보인 것이 확인되는 것이다. 좁으면 잘리는 것은 첫 줄이다: 행은 `↵+n`이 들어갈 자리를 남기고 첫 줄을 자르고(첫 줄이 10칸으로 줄어도 모자라면 그 앞의 상태와 보류 까닭을 끝에서부터 자른다. 그래서 `↵+n`은 창이 그리는 어느 너비에서도 남는다), 확인 줄은 말을 조각(`confirm`의 셋째 인자 `{ lead, quote, keep, more, tail }`)으로도 받아 따옴표 안의 글을 자른다. 확인 줄에서 확인 숫자와 남은 시간은 잘리지 않는다. 따옴표 안의 글이 다 들어가지 않으면 숫자 없는 안내("차례로 누르면 합니다", "다른 키는 취소")가 먼저 빠지고, 따옴표 안의 글이 12칸도 들어가지 않을 때만 꼬리의 ` — ` 뒤 덧말이 빠진다(영어의 `release`처럼 꼬리가 덧말뿐이어도). 따옴표 안의 글은 남은 자리만큼 잘리므로, 덧말까지 빠진 뒤 한 글자라도 들어갈 자리가 있으면 `…`만 남지 않는다. 그래서 80칸에서도 남은 줄 수("외 2줄")와 키가 하는 일("취소함")이 남는다. 더 좁아 따옴표 안의 글을 `…`까지 줄여도 남은 줄 수가 들어가지 않으면, 남은 줄 수가 통째로 빠지고(닫는 따옴표는 남는다, 조각의 `more`) 그 자리는 따옴표 안의 글로 돌아간다. 그래서 남은 줄 수는 어느 너비에서도 통째로 있거나 없고, 키가 하는 일은 그 뒤에야 줄이 자른다(`footer.js`의 `confirmRow`). `v`는 고른 항목의 글 전체를 `steady()`로 그려 보이고, 다시 `v`로 돌아간다. 관제탑이 다시 시작될 때 디스크에서 되살린 지시와 메모(`fromDisk`)는 복원됨으로 표시하고, 그 기록이 적은 이름(`by`)은 관제 터미널이나 페이지의 것으로 보이지 않게 복원된 기록이라고 쓴다.
- 파일 창(`w`)은 이 트리에서 마지막으로 통과한 검사 뒤에 편집된 파일을 앞에, 그 전에 편집된 파일을 뒤에 둔다. 어느 검사가 서 있는지와 무엇이 그 뒤인지는 증거 상태와 같은 규칙이다(`evidence.js`의 `standingPasses`와 `isAfter`): 종류마다 이 트리에서 마지막으로 돈 실행이 통과했으면 서 있고, 서브에이전트가 돌린 것(줄이 없다)도 센다. 파일은 서 있는 검사 모두보다 뒤에 마지막으로 고쳤을 때만 검사 뒤 수정이다. 그래서 머리말이 검증됨이면 검사 뒤 수정인 파일이 없다. 임시 파일(`session.js`의 `changesProject`)은 증거가 세지 않듯 따로 표시한다. 마지막 편집은 상세의 이야기에서 편집 단계의 항목으로 얻고, 색인에 필드를 더하지 않는다. 항목은 단계마다 40개까지라서 그보다 많은 단계는 놓친 수로 센다. 창이 그 근거와 한계를 말한다. 편집 항목은 그 편집 때 세션이 있던 디렉터리(`cwd`, `cwdAt`)를 싣는다. 편집 단계도 싣는다: 이어진 편집 호출은 한 디렉터리에서 일어나므로(`cd`는 명령이라 단계를 끊는다) 단계의 디렉터리는 하나이고, 두 디렉터리에 걸친 단계는 `null`이다. 파일 이름은 그 디렉터리에 대해 만든 절대 `file://` URL(Windows는 드라이브 문자)의 OSC 8 링크다. 경로는 세션이 고른 것이고 링크를 누르면 터미널이 OS에 넘기므로, 링크를 걸지는 글자로만 정한다(`files.js`의 `linkFor`). 세션 트리(세션이 시작한 디렉터리) 안이어야 한다: `pathpolicy.js`의 `insideDir`가 네트워크·장치 경로, `..`, 루트와 트리 자체를 빼고, Windows 경로는 대소문자를 접어 Win32 규칙으로 본다. 여는 쪽이 열면서 실행하는 형식에도 걸지 않는다([D54](DECISIONS.md)). 형식은 이름의 마지막 점 뒤이고, 점으로 시작하는 이름(`.js`)도 Windows가 읽듯 그 뒤가 형식이다. 점이 없는 이름은 형식이 없어 거르지 못한다: 실행 권한이 붙은 `scripts/setup`에도 링크가 걸린다. 실행 권한은 글자에 없다([D54](DECISIONS.md)). 형식은 링크가 가리키는 경로, 곧 `fileUrl`이 끝의 구분자와 `.`을 떼고 만든 URL의 구성 요소에서 읽는다(`x.bat/`는 `x.bat`이다). 보는 것은 트리 아래의 구성 요소뿐이다: 트리의 경로는 사람이 고른 것이라, `acme.sh`나 `example.com`이라는 트리에서도 파일에 링크가 걸린다. 관제 터미널이 Windows나 WSL에서 돌거나(링크를 Windows가 연다) 경로가 Windows 것이면 Windows의 규칙이다: 파일이 `EXEC`(PATHEXT와 탐색기가 여는 순간 실행하는 형식, Git for Windows의 `.sh`, Python 런처의 `.py`, 그리고 Windows가 직접 들고 있는 처리기 가운데 열면 코드를 돌리거나 다른 호스트에 닿는 것: `.chm`, `.rdp`, 테마, 라이브러리와 검색 커넥터, 문제 해결 팩, 앱 패키지와 그 설치 파일, 고정 사이트, 그리고 Excel이 읽는 `.xll`)가 아니어야 하고, 8.3 짧은 이름일 수 있는 이름(`~` 뒤에 숫자, `SCRIPT~1.APP`)이 아니어야 한다. 짧은 이름은 어떤 형식의 파일이든 가리키므로 그 형식이 아무것도 말해 주지 않는다. 디렉터리는 보지 않는다: Windows는 `x.chm\` 안의 파일도 그 파일의 형식으로 연다(`node_modules/chart.js/README.md`에도 링크가 걸린다). 그 밖에서는 macOS `open`·Linux `xdg-open`의 규칙이다: 파일이 `OPENER`(Terminal.app의 `.command`·`.terminal`·`.tool`, `.app`, Automator의 `.workflow`·`.action`, Finder의 위치 파일 `.fileloc`·`.webloc`·`.inetloc`, `.desktop`, 설치 패키지 `.pkg`·`.mpkg`, AppleScript `.scpt`·`.scptd`·`.applescript`, 그리고 `.sh`)가 아니어야 하고, 트리 아래의 디렉터리가 여는 쪽이 디렉터리째 실행하는 번들(`BUNDLE`: 그 가운데 `.app`, `.workflow`, `.action`, `.scptd`, `.pkg`, `.mpkg`)이 아니어야 한다. 그래서 번들 안의 `Tool.app/Contents/MacOS/Tool`은 링크가 없고, `a.sh/readme.md`는 링크가 걸린다. 두 목록 모두 거르는 목록이다: 무엇이 안전한지는 설치된 프로그램이 정하므로 허용 목록은 쓸 수 없다. 단계가 40개 밖으로 넘겨 항목이 없는 파일은 세션 모델이 둔 마지막 편집의 디렉터리(`editCwd`, 작업 공간 탭과 같다)로, 그것을 싣지 않은 상세에서는 그 단계의 디렉터리로 만든다. 어느 단계였는지는 남지 않으므로, 편집 단계가 모두 한 디렉터리였으면 그것이고, 아니면 파일을 마지막으로 건드린 줄(`lastLine`)을 홀로 담은 단계가 편집 단계일 때 그 단계의 것이다(단계를 시작한 줄 순으로 놓고 이분 탐색으로 찾으므로 파일마다 로그 시간이다). 세션이 나중에 다른 디렉터리로 옮겨도 고친 파일을 가리킨다. `c`는 그 절대 경로를 복사한다. 링크가 없는 파일도 `c`는 그 절대 경로를 복사한다. `editCwd` 없이 어느 디렉터리로도 놓을 수 없는 상대 경로(그 뒤에 읽혔거나, 그 줄을 다른 단계와 나눴거나, 두 디렉터리에 걸친 단계의 것)는 링크가 없고 보이는 대로 복사한다. 경로는 따옴표 없이 보이는 대로 복사한다: 모든 셸에 맞는 따옴표는 없다. 셸이 읽는 글자(`$` `` ` `` `;` `|` `&` `<` `>` `(` `)` `*` `?` `[` `]` `{` `}` `!` `'` `"` `\`와 공백)가 들었으면 알림이 복사했다는 말 뒤에 셸에는 따옴표로 감싸 넣으라고 말한다. 경로에 제어 문자(줄바꿈 포함)가 있으면 복사하지 않고 까닭을 말한다. 알림 줄의 알림은 복사했다는 말 — 상대 경로라는 말 · 따옴표로 감싸라는 말 — 그 까닭의 순서로 선다. 다 들어가지 않으면 붙여 넣을 때의 위험으로 매긴 순위가 낮은 것부터 비킨다(`frame.js`의 `fitNotes`, 알림마다 위의 순위가 남긴 자리만 쓴다): 순위는 (1) 복사했다는 말, (2) 경로에 셸이 읽는 글자가 있을 때의 따옴표 알림, (3) 상대 경로라는 말이고, 따옴표 알림의 까닭이 그다음이다: 따옴표 알림이 있을 때만, 위의 셋이 남긴 자리에 통째로 들어가면 언제나 그 뒤에 들어가고, 아니면 빠진다. 상대 경로라는 말은 한 낱말이라도 들어가면 낱말 경계에서 잘리고 `…`가 붙으며, 아니면 빠진다. 따옴표 알림은 통째로 들어가거나 빠지고, 상대 경로라는 말이 다 빠져도 들어가지 않을 때만 빠진다. 복사했다는 말은 맨 나중에, 그것도 줄보다 길 때만 줄이 자른다. 거절(제어 문자, 복사 실패)은 ` — `나 ` · ` 뒤의 조각이 앞의 것부터 통째로 들어가거나 빠진다.
- 브리핑 창(`b`). `b`의 바깥 확인 줄을 여는 자리에서 관제 터미널이 대신 이 창을 연다. `COMMANDS.brief`의 종류는 그대로다. 창은 `port.assistPreview`로 받은 미리보기의 값(크기, 가린 수, sha, 한도, 시간, 설정, 이 시간에 남은 횟수)을 `src/cli/brief.js`의 `previewRows`로 보이고 자기 확인 줄(`assist.send`)을 연다. 숫자가 쳐지면 그 미리보기의 sha로 `act.assist`를 보낸다. 미리보기가 말한 것이 도는 것이다. 도는 동안은 그렇다고 말하고, 볼 때마다 `assistList`를 읽는다. 답은 `centaur brief`와 같은 렌더러(`answerRows`)로 보이고, 창에서는 `## ` 절을 접는다. 창을 닫아도 실행은 계속된다. 관제 터미널은 창이 보낸 실행과 스트림의 `assist`(running)가 알린 실행을 지켜보다가, 답이 남으면 피드의 `assist` 박자(ready 또는 failed)로 흐름에 한 번 알린다. 그 뒤의 `b`는 그 답에서 연다. 지켜보기에는 끝이 있다. 실행은 끝났어야 할 때까지 답 목록에 나오지 않으면 지켜보기에서 빠진다. 그때는 실행의 시간 한도(창이 보낸 것은 미리보기의 `timeoutSec`, 들은 것은 정책이 허락하는 가장 긴 `ASSIST_TIMEOUT_MAX_SEC`)에 `run.js`가 죽이기 전에 주는 유예(`runLastsMs`)와 읽을 여유 30초를 더한 때다. 지켜보는 것이 없으면 보기는 바뀌지 않은 세션을 다시 건너뛴다. 빠진 실행에서 `b`는 답하는 중이라 하지 않고 답을 읽지 못했다고 말한다. 미리보기가 창이 닫히거나 포커스가 옮겨 간 뒤에 오면 확인 줄을 열지 않는다. 키 안내는 상태마다 제 것이다. "계속 돕니다"는 실행이 도는 동안만 말한다. 못 부르면 까닭을 말한다. 꺼져 있으면(`can.brief`가 거짓) 정책 파일과 `assist.enabled`를, 원격에서 막혔으면 `assist.remote`를, 읽기 전용이면 붙는 법을 말한다. 거절은 코드의 말로 하고, 관제탑이 준 수(`extra`, 예: `err.code.assist_rate`의 `{limit}`)를 같이 넣는다.

### 끝내기와 한 화면

- `stop()`은 타이머와 구독을 멈추고, 기다리던 확인과 편집기를 닫고, 키 입력을 돌려주고, 포트와 로컬 읽기 포트를 닫고, 품은 관제탑을 멈추고(`tower.stop()`, `tower.json`을 지운다), 화면을 되돌린 뒤 끝난다. `bin/centaur.js`는 SIGINT, SIGTERM, SIGHUP에 `stop()`을 부르고, 끝난 뒤 2초 안에 프로세스를 끝낸다.
- 입력이나 출력이 터미널이 아니면 뜨지 않고 `watch`나 `--frame`을 가리킨다(D34). `--frame`은 읽기 전용 포트로 한 번 읽고, TTY가 아닌 출력으로 만든 화면에 흐름과 꼬리말을 한 번 찍고 끝난다. 관제탑을 띄우지 않고 키를 읽지 않는다. 출력이 터미널이면 그 화면의 폭을 `cols − 1`로 두어, 마지막 칸에서 줄을 넘기는 터미널에서도 빈 줄이 끼지 않는다.

### 시험하는 곳

`test/unit/cockpit.test.js`는 시각을 단 키를 `press()`로 넣어 모드, 티켓, 401·관제탑 재시작·닿지 않음과 다시 연결, 결정과 지시의 왕복, 포커스와 다시 보기, 자리 비움, 끝내기를 본다(`tickMs: 0`이면 회차를 테스트가 `refresh()`와 `tick()`으로 돌린다). `footer.test.js`는 꼬리말을 폭마다, `port.test.js`는 세 포트를 본다. `test/render/cockpit.test.js`는 VS Code, Windows Terminal, reflow 모델과 120·80·60칸에서 창 크기를 바꿔 가며 꼬리말, 편집기, 승인 창을 xterm.js headless로 읽는다. `test/e2e/cockpit.test.js`는 Linux에서 python3의 pty로 `cockpit --demo`를 실제 터미널처럼 띄우고, 훅(`centaur hook PreToolUse`)이 건 요청을 승인 창에서 허용하고, 지시를 보내 `PostToolBatch` 훅이 넘기게 하고, 그동안 도움말 창을 열고 닫아도 흐름이 그대로인지 본다. 떠 있는 관제탑 옆에서 연 관제 터미널이 티켓 자리에서 SIGTERM을 받으면 터미널 모드를 되돌리는지도 본다. 주입할 수 있는 것: `out`, `inp`, `now`, `rand`, `env`, `tickMs`, `open`(브라우저), `screen`(화면을 만드는 함수), `uptime`(인덱스에 그대로 넘긴다. `watch`와 `glance`도 받는다).

## 작업 공간과 마크다운

세션이 쓰는 문서와 파일을 관제탑에서 읽는다. 읽기만 하고, 연 파일 자체를 보고 판단하며, 열쇠는 보여 주지 않는다(D40). 마크다운은 나무로 만들어 그리고 HTML로 만들지 않는다(D39). 경로와 이름만으로 정하는 규칙은 `src/core/pathpolicy.js`(디스크를 묻지 않는다), 디스크에 묻는 일은 `src/store/workspace.js`, HTTP는 `src/server/routes/workspace.js`(세션이 파일에 한 일은 `src/server/routes/jobs.js`, 그 일을 찾는 것은 `Index#fileEdits`), 페이지는 `web/js/workspace.js`(보기), `web/js/mdparse.js`(아무것도 가져오지 않는다)와 `web/js/markdown.js`, `web/js/diff.js`(줄 비교. 아무것도 가져오지 않는다), 모양은 `web/css/workspace.css`와 `web/css/markdown.css`다.

### 경로

다섯 경로 모두 GET이고 범위는 `read-sensitive`, 행위자는 페이지·관제 콘솔·터미널이다. 관제탑이 루프백 밖에서 들으면 정책 `workspace.remote`가 켜져 있을 때만 답하고(`loopback_only`), `workspace.enabled`가 꺼져 있으면 모두 403 `workspace_off`다. 응답은 `cache-control: no-store`다.

| 경로 | 답 |
|---|---|
| `/api/sessions/:id/workspace` | 세션의 디렉터리들과 그 종류, 세션이 바꾼 파일, 통째로 읽는 크기(`maxFileKiB`) |
| `/api/sessions/:id/workspace/list?root=&path=` | 한 폴더 |
| `/api/sessions/:id/workspace/file?root=&path=` · `?touched=<절대 경로>` | 파일 하나 |
| `/api/sessions/:id/jobs/:taskId/output` | 백그라운드 셸 출력의 끝 64 KiB |
| `/api/sessions/:id/files/edits?path=<절대 경로>` | 이 세션이 그 파일에 한 Edit·MultiEdit·Write·NotebookEdit 호출([세션이 파일에 한 일](#세션이-파일에-한-일)) |

거절은 코드와 이유를 함께 낸다: `path_refused`(403, 없는 파일은 404), `too_large`(413), `not_text`(415, 크기와 시각은 알려 준다), `output_refused`(403·404). 이유(`why`)는 낱말이고 페이지는 `ws.why.<why>`로 말한다: `traversal`, `absolute`, `drive`, `unc`, `stream`, `bad_char`, `trailing`, `device`, `short_name`, `not_a_path`, `outside`, `link_outside`, `link`, `loop`, `secret`, `secret_dir`, `not_file`, `not_dir`, `missing`, `unreadable`, `broad_root`, `refused_root`, `unknown_root`, `not_touched`, `no_output`, `bad_output`, `changed`(확인한 뒤 여는 사이에 경로가 바뀜).

### 어디서부터 읽나

- 뿌리는 세션의 지금 디렉터리와 시작 디렉터리다(상세의 `resume.cwd`와 `cwd`). 요청의 `root`는 그 가운데 하나와 글자까지 같아야 한다(`unknown_root`).
- 디렉터리는 트랜스크립트에서 오므로 믿지 않는다. `rootKind`가 셋으로 가른다. **넓음**: 파일 시스템의 뿌리(`/`, `C:\`, `\\server\share`), 홈 디렉터리와 그 위, 홈의 설정 폴더(`~/.config`, `~/.local`, `~/.local/share`, `~/Library`, `~/Library/Application Support`, `AppData`와 그 `Roaming`·`Local`·`LocalLow`), 임시 폴더의 뿌리, 시스템 폴더(`/etc`, `/usr`, `/var`, `/opt`, `C:\Users`, `C:\Windows`, `C:\Program Files` 같은 것). 둘러보지 않고 세션이 쓴 파일만 연다. **거절**: 자격 증명 폴더나 `.git` 안, 자격 증명을 두는 프로그램 폴더 안(`.config/gh`, `.config/gcloud`, Chrome·Chromium·Edge·Brave·Firefox의 프로필 폴더, `Library/Keychains`, `AppData\Roaming\GitHub CLI`. 브라우저는 모든 배포 채널을 각 OS에서 실제로 쓰는 폴더 이름으로 찾는다: Chrome과 Edge의 Beta·Dev·Canary와 Chrome for Testing(Windows에서 Canary는 `Chrome SxS`·`Edge SxS`, Linux에서는 `google-chrome-beta`·`google-chrome-unstable`·`google-chrome-canary`·`google-chrome-for-testing`·`microsoft-edge-beta`·`microsoft-edge-dev`), Ubuntu의 snap Chromium(`snap/chromium`), Flatpak의 Chrome·Chromium·Edge·Firefox 앱 폴더(`.var/app/com.google.Chrome` 같은 것). Firefox는 Developer Edition과 Nightly의 프로필도 같은 폴더에 두고, Linux의 Firefox 147부터는 `~/.mozilla/firefox`가 없으면 프로필을 `~/.config/mozilla`에 둔다(XDG). 같은 종류의 파일을 두는 다른 폴더도 같다: Thunderbird, LibreWolf, Zen, Waterfox, Tor Browser의 프로필, Vivaldi와 Opera, GNOME 키링(`.local/share/keyrings`), 1Password와 Bitwarden의 폴더(Linux·macOS·Windows에서 실제로 쓰는 이름으로). 폴더 이름의 연속으로 찾으므로 어느 홈 아래든 같고, 뿌리가 그 연속의 중간에 있어도 그 아래는 열리지 않는다. 같은 이름의 연속을 가진 프로젝트 폴더(`…/packaging/snap/chromium` 같은 것)도 열리지 않는다), `~/.claude`와 Claude Code의 설정 디렉터리(기본 디렉터리 `CLAUDE_CONFIG_DIR`와 관제탑이 `--root`로 읽는 디렉터리 모두, `inClaudeDir`. 이 디렉터리들과 `~/.claude`는 적힌 대로와 실제 경로 둘 다로 잰다: 사람이 정한 디렉터리이므로 `envOf`가 디렉터리마다 처음 한 번 디스크에 묻는다. 그래서 다른 폴더를 가리키는 링크로 둔 설정 디렉터리도 그 실제 경로로 거절된다)나 Centaur의 상태 디렉터리 안, `/proc`·`/sys`·`/dev` 안, 절대 경로가 아닌 것. 아무것도 열지 않는다. **프로젝트**: 나머지. 뿌리의 실제 경로도 다시 잰다: 홈 디렉터리를 가리키는 링크는 홈 디렉터리다.
- 판단은 `canonicalPath`가 정한 한 가지 철자로 한다. POSIX의 `//x`는 `/x`, `\\?\C:\x`와 `\\.\C:\x`는 `C:\x`, `\\?\UNC\srv\share`는 `\\srv\share`이고, 드라이브 문자는 대문자, 구분자는 한 가지로, `.`은 뺀다. 다른 장치 이름공간(`\\.\pipe\x`, `\\?\GLOBALROOT`), 스트림, 점이나 공백으로 끝나는 이름, 장치 이름, `..`은 그 이유로 거절한다(`resolveIn`과 같은 낱말). Linux나 macOS의 관제탑에서 POSIX 꼴 경로는 `..`만 거절한다(1단계의 규칙과 같다). 8.3 짧은 이름은 그대로 둔다. 긴 사용자 이름의 Windows는 임시 폴더부터 `RUNNER~1`처럼 쓰고, 그 이름이 무엇을 가리키는지는 디스크만 안다. 그래서 그런 경로는 실제 경로(긴 이름)로 한 번 더 판단한다. 백슬래시가 없는 `//`로 시작하는 경로는 POSIX 경로로 읽는다. 비교는 경로를 글자로 정규화해서 하고, Windows 경로와 홈 아래 폴더의 이름은 대소문자를 접는다.

### 경로를 받는 법

1. **글자로**(`resolveIn`). Windows 규칙은 관제탑이 Windows에서 돌 때, 그리고 Windows 꼴의 뿌리(드라이브 문자, UNC)일 때 적용한다. Windows의 관제탑은 POSIX 꼴 경로도 현재 드라이브의 경로로 열기 때문이다. Linux나 macOS의 관제탑은 POSIX 꼴 뿌리 아래의 경로를 POSIX 규칙으로 읽으므로, 거기서는 `aux.c`, `10:00.md`, `notes.`가 보통 이름이고 `..`만 거절한다. 함수에 플랫폼을 말하지 않으면 Windows 규칙을 쓴다(조심스러운 쪽). Windows 규칙은 이것들을 거절한다: UNC·장치 경로(`\\server`, `\\?\`, `\\.\`, `//host`), 드라이브 경로(`C:\x`, `C:x`), 콜론(NTFS 대체 데이터 스트림), Windows가 이름에 허락하지 않는 글자와 제어 문자, 점이나 공백으로 끝나는 이름(Windows는 떼고 열어서 `.env.`가 `.env`를 연다), 예약된 장치 이름(`CON`, `NUL.txt`, `COM1`, `LPT¹`, `CONIN$`), 8.3 짧은 이름(`PROGRA~1`). 절대 경로는 받지 않는다. `\`도 구분자다. 안에 머무는 `..`은 풀고, 뿌리 위로 나가면 `traversal`이다. 1,024자를 넘으면 경로가 아니다.
2. **디스크로**. 뿌리와 대상의 실제 경로(`realpath`)를 구하고 대상이 뿌리 안에 있어야 한다. 안을 가리키는 링크는 따라가 실제 경로로 보여 주고, 밖을 가리키는 링크는 `link_outside`, 링크의 고리는 `loop`다. 목록의 항목이 파일·폴더·링크 가운데 무엇인지는 디렉터리 목록이 주는 종류가 아니라 항목마다 `lstat`으로 정한다. Node 20의 Windows(CI)에서 밖을 가리키는 링크가 `link_outside` 없이 목록에 나온 일이 있다(읽기는 그때도 거절됐다). 이름 규칙은 요청한 경로와 실제 경로 모두에 적용한다. 실제 경로는 뿌리를 재듯 통째로도 잰다(`placeRefusal`): 자격 증명 폴더의 이름 연속이 뿌리 위에서 시작하면(뿌리가 `…/Application Support/Google`이나 `AppData\Local\Google`이고 그 아래가 `Chrome/…`) 그 아래는 `secret_dir`이고, 목록의 항목과 안을 가리키는 링크에도 그 이유가 붙는다. 실제 경로가 1,024자를 넘으면 뿌리 안의 경로가 짧아도 판단할 수 없어 `not_a_path`로 거절한다(닫힌 쪽으로).
3. **연 것으로**. `open(O_RDONLY | O_NONBLOCK | O_NOFOLLOW)`(플랫폼에 있는 것만)로 열고 그 기술자의 `fstat`으로 판단한다. 보통 파일만 읽는다. FIFO는 쓰는 쪽을 기다리지 않고 열려서 거절되고, 소켓은 열리지 않으며, 장치와 디렉터리도 `not_file`이다. 목록을 본 뒤 FIFO로 바뀐 파일은 바뀐 대로 판단된다. Windows에는 이 두 플래그가 없고 `windowsRefusal`과 `fstat`이 정한다.
4. **확인한 그것인지**. 연 것이 확인한 파일이어야 한다. 열기 바로 전에 확인한 실제 경로를 `lstat`하고, 연 기술자의 `fstat`과 (dev, ino)가 온전한 수로 같아야 하며([이어 읽기](#인덱스)의 까닭. 파일 ID가 0이거나 모든 비트가 1인 파일에서는 이 견줌이 아무것도 가리지 않는다), Linux에서는 `/proc/self/fd/<fd>`가 그 실제 경로를 가리켜야 하고, 연 뒤에도 그 경로의 실제 경로가 그 자신이고 같은 파일이어야 한다. 하나라도 어긋나면 `changed`다. 가는 길의 폴더가 확인과 열기 사이에 링크로 바뀌어도 밖의 파일을 내주지 않는다. 목록은 폴더를 `O_DIRECTORY`로 열어 같은 확인을 하고, Linux에서는 그 기술자(`/proc/self/fd/<fd>`)로 읽으며, 다 읽은 뒤 실제 경로와 (dev, ino)를 다시 본다.

모든 읽기는 비동기다. 느린 디스크는 그것을 물은 요청만 붙잡는다. 디코딩과 가리기는 CPU에서 동기로 돌아서, 큰 파일 하나를 통째로 읽는 동안에는 관제탑도 기다린다.

### 이름

- **거절**(어느 폴더에 있든): 열쇠와 자격 증명 파일. `id_rsa` 계열, `.pem .key .p12 .pfx .p8 .jks .keystore .ppk .kdbx .gpg .asc`, `.netrc`·`_netrc`, `.git-credentials`, `.pgpass`, `.htpasswd`, `credentials(.json)`, `token(s)`·`secret(s)`의 `.json .yaml .yml .txt .env`, `known_hosts`, `authorized_keys`, `kubeconfig`, `.vault-token`, `ssh_host_*_key`, `shadow`·`gshadow`, 셸과 REPL의 기록(`.bash_history`, `.zsh_history`, `.python_history`, PowerShell의 `ConsoleHost_history.txt`. 명령줄에 친 비밀이 남는다), 브라우저와 메일 클라이언트가 저장한 비밀번호와 그것을 여는 열쇠와 쿠키(`logins.json`, `key4.db`·`key3.db`, `signons.sqlite`, `cookies.sqlite`, Chromium 계열의 `Login Data`·`Web Data`)와 GNOME 키링(`*.keyring`): 프로필이 아래의 폴더 밖(옮겨 다니는 사본, 기본이 아닌 `XDG_CONFIG_HOME`, 목록에 없는 갈래)에 있어도. 그리고 이 폴더 안의 모든 것: `.ssh .gnupg .aws .azure .kube .docker gcloud .password-store .git .centaur`(`.git`은 원격 주소에 토큰이 실릴 수 있고 훅이 코드라서).
- **값을 가림**: `.env`로 시작하는 모든 이름(`.env.local`, `.envrc`, `.env-production`, `.env_local`, 예시 파일 `.env.example`도. 예시에도 진짜 값이 붙여 넣어질 수 있다)과 `.env`로 끝나는 이름, `.npmrc`, `.pypirc`, `.yarnrc(.yml)`, `*.tfvars`, `.terraformrc`, `terraform.rc`는 줄마다 값(`KEY=…`, `key: …`, `export KEY = …`, npmrc의 `//host/:_authToken=…`, HCL)을 `‹redacted›`로 바꾼다. 여러 줄에 걸친 값은 통째로 가린다: 닫히지 않은 따옴표에서 닫는 따옴표까지, 히어독, YAML 블록 스칼라(`key: |` 아래 더 들여쓴 줄), `[`나 `(`로 연 목록의 항목, 이름 없이 값만 있는 줄. 키 줄보다 더 들여쓴 줄은 그 자신이 YAML 키(`key:`, `key: …`, `- key: …`, 따옴표 키 포함)가 아니면 그 키의 값이 이어지는 것이라(YAML의 여러 줄 평문 스칼라와 다음 줄의 `[ … ]`·`{ … }`, INI의 이어지는 줄) 안에 `=`나 `:`가 있어도 줄 통째로 가린다. 매핑이 아닌 YAML 목록 항목(`- …`)은 들여쓰기와 상관없이 값이고, 그 항목보다 더 들여쓴 줄은 그 항목의 값이 이어지는 것이다(`-` 하나만 있는 줄 아래의 값, 여러 줄 평문 스칼라의 다음 줄, `- |`·`- "…`·`- [ …`로 시작한 값). 키와 같은 들여쓰기에 선 목록 항목(YAML의 compact 시퀀스, `key:` 다음 줄의 `- a`)도 그 키의 값이다. HCL의 `= {`로 연 객체 안의 줄은 키와 값으로 읽는다. INI 섹션(`[pypi]`)은 줄 맨 앞에서 따옴표·쉼표·`=` 없이 괄호로 싼 이름일 때만 남긴다. `appsettings*.json`, `local.settings.json`, `settings.local.json`, `*.tfvars.json`, `*.tfstate(.backup)`은 키가 아닌 모든 문자열과 숫자·참거짓을 배열 안까지 `‹redacted›`로 바꾼다. 이름, 주석, 모양은 남는다.
- 대소문자를 접어 비교한다(`.ENV`도 `.env`다). 하드 링크(`nlink` 2 이상)는 거절하지 않고 그 수를 보여 준다: pnpm의 `node_modules`가 정당하게 쓴다. 이름이 아는 열쇠가 아닌 하드 링크 속 비밀은 아래의 `redact()`가 아는 모양만큼만 가린다.

### 무엇을 보여 주나

- **가리는 차례**. 모든 글은 적힌 그대로 먼저 `redact()`를 지나고(마스킹 규칙은 [마스킹](#마스킹). 개인 키는 BEGIN 줄이 있어야 알아보므로 값 가리기보다 먼저다. END가 없으면 글 끝까지 가린다), 값을 가리는 파일은 그다음 값을 가린다.
- **잘린 곳에 비밀 조각이 없다**. 앞부분만 보일 파일은 크기 안의 마지막 줄바꿈에서 날 글을 먼저 자르고 그것을 가린다. 잘린 자리에 걸친 비밀은 잘린 뒤에는 가리개가 알아보지 못할 수 있으므로, 앞부분에 8 KiB를 더 읽어 가린 글과 글자마다 같은 데까지만 남기고, 둘이 갈라지는 곳에서는 그 앞의 줄바꿈까지 물린다(줄바꿈이 없는 긴 줄, 압축한 JSON은 갈라지는 곳 바로 앞까지). 가리기가 글을 줄여도(긴 토큰이 `‹redacted›`가 되어도) 보이는 앞부분은 날 글의 크기로 잰다. 응답의 `masked`는 보이는 글에서 값을 가린 수(`values`)와 `redact()`가 가린 수(`patterns`)다.
- **크기**: 정책 `workspace.maxFileKiB`(기본 1,024)까지는 통째로, 넘으면 앞 256 KiB(그보다 작은 설정이면 그 크기)만 `truncated`로. 16 MiB를 넘으면 읽지 않는다(`too_large`). 처음 8 KiB에 NUL이 있거나 해석할 수 없는 글자가 1%를 넘으면 글이 아니다(`not_text`). BOM이 있는 UTF-16(Windows PowerShell의 출력)은 풀어 읽는다.
- **그림**: 이름이 PNG, JPEG, GIF, WebP이고 첫 바이트(매직 넘버)도 그 형식일 때만 그림이다(`imageTypeOf`). 2 MiB까지 첫 바이트가 말하는 형식으로 `data:` URL로 보낸다(CSP가 `img-src data:`를 허용한다). 값을 가리는 이름(`.env.png`)은 그림이 되지 않고, 바이트를 글자로 읽어 `redact()`가 무언가를 가리는 그림(키를 덧붙인 PNG)도 보내지 않는다. 그림이 아닌 것은 다른 글과 같은 길로 모든 가리개를 지난다(그림 이름의 키 사본은 가려진 글로, 바이너리는 `not_text`로). SVG는 글로 보인다.
- **종류**: `.md .markdown .mdx .mdown`은 `markdown`, 나머지 글은 `text`.
- **제어 문자**: 파일의 글과 목록의 이름은 제어 문자를 그대로 둔 채 나간다(서버에서 고치는 것은 작업의 출력뿐이다). 터미널에 찍는 쪽은 모두 `safe()`를 거친다.
- **목록**: 한 번에 한 폴더, 2,000개까지 읽고 넘으면 `truncated`다. 폴더가 먼저, 이름 순이다. 항목마다 종류(`dir`, `file`, `link`, `other`), 크기와 시각, 열리지 않을 이유, 값을 가리는 파일 표시, 안을 가리키는 링크의 실제 경로, 생성물 폴더 표시(`node_modules`, `dist`, `build`, `target`, `.venv`, `vendor` 같은 것. 열 때만 읽는다)가 붙는다. 재귀로 걷지 않는다.

### 세션이 쓴 파일

`touched()`는 세션 모델의 파일 가운데 Edit나 Write가 한 번이라도 간 것(500개까지, 많이 바뀐 것부터)을 `canonicalPath`의 철자로 된 절대 경로로, 같은 경로는 한 번만(수를 더해) 낸다. 세션 모델은 그때 있던 디렉터리에 대한 상대 경로로 파일을 두고, 고친 파일에는 마지막 편집을 쓴 디렉터리(`editCwd`)도 둔다. 결과가 오류인 편집은 그 디렉터리를 앞의 편집 것으로 되돌리되, 같은 파일을 그 뒤에 고친 편집이 있으면 그 편집이 쓴 것을 둔다. 그 편집이 아직 답을 기다리면 앞의 디렉터리를 넘겨받아 자기도 실패할 때 쓴다. 한 파일의 편집을 낸 순서대로 잇고 실패한 편집만 빼므로, 결과가 오는 순서와 상관없다. 그래서 `placeFiles`는 고친 파일의 상대 경로를 그 디렉터리에 붙인다: `cd` 뒤에 다른 디렉터리에서 같은 상대 경로를 읽었어도 고친 파일을 가리킨다. 그 디렉터리를 싣지 않은 상세에서는 그 파일을 마지막으로 건드린 레코드(`lastLine`)를 트랜스크립트에서 다시 읽어 `normalize()`로 그 레코드의 `cwd`를 얻고, 상대 경로를 거기에 붙인다. 작업 트리로 옮겨 가 쓴 파일은 지금 디렉터리가 아니라 그 작업 트리에서 찾는다. 디렉터리를 알 수 없는 상대 경로는 목록에 없다. `scratch`는 `isScratchPath`가, `outside`는 프로젝트 뿌리 밖인지가 정한다. `?touched=`는 받은 경로를 먼저 `canonicalPath`로 바꾸고(바꿀 수 없으면 그 이유로 거절) 이 목록에 글자까지 같은 경로만 받는다. 가는 길의 어느 폴더도 링크가 아니어야 하며(위에서부터 `lstat`, 8.3 이름은 링크가 아니다), 이름 규칙과 Claude 설정 디렉터리(`~/.claude`, 기본 디렉터리, `--root`로 읽는 디렉터리 모두. 그 안이면 `secret_dir`), 그 폴더의 `rootKind` 거절(Centaur의 상태 디렉터리 포함)을 지나고, 실제 경로가 그 경로 자신이어야 하며(Windows에서는 8.3 이름이 긴 이름으로 풀린 것과, 연결한 네트워크 드라이브나 SUBST 드라이브의 뿌리가 그 대상(`H:\`는 `\\srv\share\`)으로 풀린 것만 다를 수 있다. 뿌리의 실제 경로는 그때 디스크에 묻고, 나머지 폴더는 그대로 같아야 한다), 그 실제 경로도 같은 이름 규칙과 `rootKind`를 지나야 하고, 위의 4처럼 연 것이 확인한 그것이어야 한다. 넓은 뿌리에서 시작한 세션의 계획서나 스크래치 폴더의 보고서가 이렇게 열린다.

### 세션이 파일에 한 일

`Index#fileEdits(id, path)`는 받은 절대 경로를 `canonicalPath`로 바꾸고, 그 경로와 (디스크에 있으면) 실제 경로가 이름 규칙의 거절(`secret`, `secret_dir` 같은 것), Claude 설정 디렉터리 안(`~/.claude`, 기본 디렉터리, 관제탑이 `--root`로 읽는 디렉터리 모두. `secret_dir`), 그 폴더의 `rootKind` 거절(`refused_root`)에 걸리면 그 이유로 거절한다(403 `path_refused`). 사람이 고른 이 경로는 위의 읽기와 같은 규칙을 따른다. 그다음 세션과 그 서브에이전트의 세션 모델에서 Edit·MultiEdit·Write·NotebookEdit 호출을 찾는다. 호출마다 세션 모델이 남긴 경로를 그 레코드의 `cwd`(그때 있던 디렉터리)에 붙여 절대 경로로 만들고(Git Bash·Cygwin·WSL의 드라이브 철자는 Windows 철자로, `.`·`..`은 풀고), `canonicalPath`의 철자로, Windows 경로는 대소문자와 구분자를 접어 비교한다. 이름이 같은데 철자가 다른 후보는 실제 경로로도 비교한다(링크로 이어진 폴더. 한 요청에 64번까지). 다만 디스크에 묻는 후보는 세션이나 그 서브에이전트가 서 있던 디렉터리(세션 모델의 `cwd`, `cwdNow`, `cwdLog`) 안이거나 물은 파일의 폴더(적힌 대로와 실제 경로) 안에 있는 것뿐이다(`insideDir`, `src/core/pathpolicy.js`). 그 밖의 후보는 트랜스크립트가 고른 경로이므로 철자로만 맞춰 보고 `realpath`에도 다른 어떤 `fs` 호출에도 넘기지 않는다. 찾기만 해도 마운트되거나 호스트에 닿을 수 있는 경로(autofs의 `/net/<호스트>/…`, AFS의 `/afs/<셀>/…`, 필요할 때 마운트되는 `/mnt/…`·`/Network/Servers/…`, 네트워크 드라이브일 수 있는 `X:\`)가 그렇다. 트랜스크립트가 네트워크나 장치 경로로 쓴 후보도 같다. 구분자 둘로 시작하는 철자 모두다: UNC(`\\host\share\…`, `//host/share/…`, `\\?\UNC\…`, `\\.\UNC\…`)와 장치 경로(`\\?\…`, `\\.\…`). 철자는 `canonicalPath`가 고치기 전의 것으로 본다(`isNetworkPath`). 그런 경로는 세션이 서 있던 곳이라도 묻지 않는다. 여는 것만으로 트랜스크립트가 고른 호스트에 사용자의 자격 증명으로 닿을 수 있어서다. 시각 순으로(같으면 세션 자신이 먼저) 줄 세워 최근 50개를 남기고 그 앞의 수를 `earlier`로 낸다. 남긴 호출은 트랜스크립트의 그 줄을 다시 읽어(`Tail.readRange`, 2 MiB를 넘는 줄은 읽지 않고 `too_large`) `normalize()`를 거친 입력에서 다시 경로를 확인한다. 턴 번호는 세션 자신의 호출이면 그 줄이, 서브에이전트의 호출이면 그 시각이 든 턴이다. 글(Write의 내용, Edit의 옛 글과 새 글, NotebookEdit의 새 소스)은 먼저 세션의 마스킹 규칙과 `redact()`, 값을 가리는 이름이면 값 가리기를 지나고, 그다음 호출 하나에 20 KB를 나눠 자른다(가린 뒤 자른다). 호출마다 도구, 줄, 시각, 턴, 서브에이전트, 실패·대기 여부, 가린 수, 잘렸는지와 원래 크기가 붙는다. NotebookEdit는 파일의 글이 아니라 셀 하나의 편집이므로 `content` 없이 `cell`(셀 id, 방식 `replace`·`insert`·`delete`, 셀 종류, 가린 새 소스)을 싣는다. `shellsBefore`는 앞의 호출과 이 호출 사이(세션 자신과 서브에이전트의 것을 같은 차례로 세운 데서)에 돈 명령 가운데 `analyzeCommand`가 프로젝트 파일을 바꾼다고 본 것(세션 모델의 `commands[].mutating`)의 수다. 첫 호출은 0이다. 돌지 않은 명령은 세지 않는다: 사람이 거절했거나 권한 규칙·자동 모드 분류기·`PreToolUse` 훅이 막은 명령(`commands[].denied`. `normalize()`가 결과 레코드의 `toolDenialKind`나 사람의 거절·훅의 거부를 말하는 결과 글로 정한다). 돌다가 실패한 명령은 실패하기 전에 파일을 바꿨을 수 있으므로 센다. 같은 (세션, 경로)의 읽기는 한 번에 하나다: 그것이 도는 동안 온 같은 요청은 그 읽기를 기다려 같은 답을 받는다. 디스크를 바꾸지 않고 파일 자체를 읽지도 않는다.

### 보기

`WorkspaceTab`(작업 공간 탭)은 탭을 열 때 `/workspace`를 읽고, 가벼운 상세의 파일 목록(많이 바뀐 50개의 경로, 수정·쓰기 수, 마지막 시각)이나 파일 수, 세션이 한 편집·쓰기 호출 수(`fileCalls`, 결과가 오류인 호출도 센다), 그 가운데 결과를 기다리지 않게 된 호출 수(`fileSettled`: 결과가 왔거나, 세션이 기다리기를 그만둔 호출)가 움직이면 그것과 연 폴더, 연 파일, 그 파일에 한 일을 다시 읽는다. 두 호출 수는 늘기만 하고, 하나로 더하지 않고 따로 비교하므로 한쪽이 다른 쪽을 상쇄하지 못한다. 그래서 목록의 50개 밖에 있는 연 파일도, 세션이 그 파일을 고치는 호출을 할 때와 그 결과가 올 때 다시 읽는다. 결과가 호출과 같은 스캔에 오든 나중 스캔에 오든, 실패든(파일의 수정·쓰기 수에서는 빠진다) 성공이든 그렇다: 편집 칸의 "결과를 기다리는 중"은 결과가 오면 실패나 완료로 바뀐다. "다시 읽기"는 연 파일을 다시 읽는다.

- **왼쪽**: 맨 위가 세션이 바꾼 파일(`touched`, 200개까지 그린다)이다. 이름, 폴더, 수정·쓰기 수, 스크래치와 프로젝트 밖 표시가 붙고, 누르면 `?touched=`로 연다. 그 아래는 세션의 디렉터리 가운데 둘러볼 수 있는 뿌리의 한 폴더인데, 사람이 "폴더 둘러보기"를 누를 때에야 읽는다. 기록이 말하는 디렉터리가 이 디스크에 없을 수 있어서다(다른 기계의 세션, 데모). 뿌리가 여럿이면 고르고(목록의 이름은 `legibleText()`로), 넓거나 거절된 뿌리는 그 까닭과 함께 보일 뿐 고를 수 없다. 이유가 붙은 항목은 그 이유(`ws.why.<why>`)와 함께 눌리지 않는 글로, 값을 가리는 파일은 표시와 함께 보인다. 연 파일과 폴더는 세션마다(50개 세션까지) 페이지의 메모리에 남아 탭을 다시 열면 그대로다.
- **오른쪽**: 연 파일. 마크다운은 `MarkdownDoc`이 `memoryKey` `ws:<세션 id>:<절대 경로>`로 그린다. 다시 읽는 동안에도 앞의 글을 그대로 두어 같은 보기가 이어지므로, 보는 동안 세션이 고친 절에 "바뀜"이 붙는다. 프로젝트 뿌리 안의 문서는 그 뿌리를 `base`로 다른 파일의 링크를 이 보기 안에서 따라가고(`open`), 뿌리 밖의 문서(스크래치의 계획서)는 상대 링크를 따라가지 않는다. 글은 `legible()`로, 그림은 `data:image/(png|jpeg|gif|webp)` URL일 때만 그린다. 잘림, 가린 수, 하드 링크 수가 머리에 붙고, 거절은 그 이유로 말한다.
- **세션이 이 파일에 한 일**: 연 파일마다 `/files/edits`를 읽는다(파일 읽기가 403으로 거절되면 묻지 않는다). 세션이 바꾼 파일이면 언제나, 둘러보다 연 파일(서브에이전트만 고친 파일처럼 `touched`에 없는 것)이면 호출이 있을 때만 이 칸이 보인다. 한 파일의 읽기는 페이지에서도 한 번에 하나다: 읽는 동안 세션이 움직이면 그 읽기가 끝나기를 기다렸다가, 그동안의 물음을 모두 한 번의 읽기로 다시 읽는다. 칸은 편집·쓰기 도구 호출만 보인다고 먼저 말한다(셸 명령이 바꾼 것은 없다). 호출마다 머리(도구, 턴, 서브에이전트(`marked()`), 시각, 실패·대기·가림·잘림)와 줄 비교가 온다. 앞의 호출 뒤에 프로젝트 파일을 바꾸는 셸 명령이 돌았으면(`shellsBefore`) 그사이 이 파일이 바뀌었을 수 있다고 말한다. 바뀌었다고는 말하지 않는다. Write는 앞의 호출들이 남긴 파일과 비교한다(`rebuild()`, `web/js/diff.js`): 잘리지 않은 Write 다음에 옛 글을 한 번만 찾을 수 있는 Edit(모두 바꿈이면 몇 번이든)만 이어 적용할 수 있고, 그렇지 않으면 모르는 것으로 두어 모든 줄을 더한 것으로 보인다. 앞을 모르는 Write가 빈 글이면 빈 파일을 썼다(0줄)고 말한다. 다시 짓는 글은 `REBUILD_MAX`(4 MiB, 글자 수. 실제 파일은 이만큼 길지 않다)를 넘지 않는다. 모두 바꿈은 적용하기 전에 결과의 길이를 세고, 넘을 호출이면 거기서 다시 짓기를 멈춘다: 그 호출은 제 글로 보이고 여기서 다시 짓기엔 너무 크다는 한 줄이 붙으며, 다음 Write까지 파일은 모르는 것이다. 길이의 한도만으로는 일이 묶이지 않는다: 몇 KB의 모두 바꿈이 4 MiB에 가까운 글을 수백 번 훑게 할 수 있다. 그래서 한 답을 다시 짓고 그 결과로 비교하는 일에 예산이 있다(`REBUILD_WORK`, `REBUILD_MAX`의 32배). 편집이 훑거나 짓는 글자 하나가 1, 모두 바꿈의 일치 하나가 32(`MATCH_COST`), Write가 비교되는 앞 글의 줄 하나가 256(`LINE_COST`)이다. 각각이 대략 그만큼의 글자를 다루는 시간이 든다. 이 예산은 짓고 비교하는 일만 센다. 그린 글자는 아래의 그리기 예산이 따로 묶는다. 실패했거나 잘린 Write도 앞 글과 비교해 그리므로 셈에 든다. 일은 하기 전에 세고, 예산을 넘을 호출에서 다시 짓기를 멈춘다: 그 호출에 여기서 더 다시 짓기에는 일이 너무 많다는 한 줄이 붙고, 그 호출부터 답의 끝까지 호출마다 제 글로 보인다. 실제 파일의 최근 50번 호출은 이 예산에 한참 못 미친다. 다시 지은 글과의 비교는 그릴 것만 한다(아래의 `DRAW_ROWS`). NotebookEdit는 셀 하나의 편집으로 그린다(방식, 셀 id, 종류, 제 소스). 줄 비교를 하지 않고, 다시 짓기는 노트북 호출을 건너뛴다: 다음 Write는 노트북이 아닌 호출이 남긴 마지막 글과 비교한다. 셀의 소스는 비교의 한 줄처럼 아래의 그리기 예산을 쓴다: 처음에는 `LINE_CHARS`자까지, 예산을 넘으면 길이와 그리기 단추만 보인다. Edit는 옛 글과 새 글을 비교하고, 그 줄 번호는 파일의 것이 아니므로 보이지 않는다. 비교(`diffLines`)는 같은 앞뒤를 떼고 가운데를 LCS로 맞춘다. 가운데가 1,500줄을 넘으면 맞추지 않고 옛 줄을 모두 지우고 새 줄을 모두 넣은 것으로 보이며 그렇다고 말한다. 줄은 줄바꿈(`\n`, `\r\n`)에서 나누므로, 두 글이 다른데 바뀐 줄이 없으면 수(`+0 −0`) 대신 무엇이 바뀌었는지 말한다(`quietChanges()`: 줄 끝이 CRLF·LF 사이에서 바뀜, 마지막 줄바꿈이 생기거나 없어짐). 두 글이 같으면 같다고 말한다. 바뀐 줄이 끝에 단 공백, 탭, 공백(U+0020)이 아닌 공백 구분자(`AS_SPACE`, `\p{Zs}`: 줄바꿈 없는 공백 U+00A0, U+202F, U+2007, U+2000–U+200A, U+3000, U+1680 등)는 `·`, `→`, `⍽`로 그리고(`trailOf()`·`trailDrawn()`), 그런 공백 구분자가 있으면 그 수와 코드 포인트(`trailSpaces()`, 한 번씩 코드 포인트 순)를 툴팁이 말한다. 그래서 끝에 그런 문자 하나를 단 줄도, 공백을 그런 문자로 바꾼 줄도 지운 줄과 다르게 보인다. 바뀐 곳마다 지운 줄과 넣은 줄을 차례로 짝지어, 보이는 글(`seenAs()`: 빈칸으로 그려지는 공백 구분자를 공백으로 읽고 서식 문자 `\p{Cf}`를 뺀 글)이 같은 짝이면 넣은 줄에 보이지 않는 문자만 다르다고 적는다(`markUnseen()`). `AS_SPACE` 가운데 U+1680(오검 공백 표시)만은 줄 안에서 눈에 보이는 줄표로 그려지므로 거기서는 공백으로 읽지 않는다: 줄 안의 공백을 그것으로 바꾼 줄에는 그 말이 붙지 않는다. 줄 끝 구간에서는 그것도 `⍽`로 그려지므로 다른 공백 구분자처럼 공백으로 읽는다. 빈칸으로 그려지는 공백 구분자, ZWJ, ZWNJ, 소프트 하이픈처럼 표시로 그리지 않는 문자만 다른 줄도 그렇게 드러난다. 바뀐 줄 둘레 세 줄만 남기고 접는다(`foldRows`). 무엇을 그릴지는 `drawPlan()`(`web/js/diff.js`)이 정한다. 줄 수만으로는 그리는 일이 묶이지 않는다: 다시 지은 글의 한 줄은 `REBUILD_MAX`만큼 길 수 있고, 한 줄을 그리는 시간은 그 글자 수만큼 든다. 그래서 그리기 예산은 줄과 글자를 함께 센다. 처음에는 답 전체에서 `DRAW_ROWS`(2,000)줄과 `DRAW_CHARS`(400,000)자까지, 최근 호출부터 그린다. 비교 하나는 처음에 `FIRST_ROWS`(120)줄까지, 한 줄은 `LINE_CHARS`(10,000)자까지다(이 프로젝트 문서의 가장 긴 줄이 7,000자쯤이다). 한 줄은 그려지는 글자만큼 글자 예산을 쓴다. 표시로 그려지는 숨은 문자(`legible()`이 ⟨U+202E⟩로 그리는 것, `MARKS`는 `format.js`의 것과 같은 문자 집합이고 단위 테스트가 둘을 맞춰 본다)는 하나하나가 요소이므로 `MARK_COST`(32)자를 더 쓴다. 셀 소스의 줄바꿈도 그렇다. 셀 소스는 여러 줄이 한 행이고 그 줄 하나하나가 요소다. 남은 글자에 들지 않는 줄을 만나면 예산이 거기서 끝난다. 예산을 넘은 비교는 줄 수와 그리기 단추만, 예산이 남지 않은 호출은 도구·바꾼 곳의 수·펼치기 단추의 한 줄로 접히고, 그런 비교는 물을 때까지 계산하지도 않는다. 단추를 누를 때마다 한 쪽씩 더 그린다: `PAGE_ROWS`(500)줄, 그리고 `PAGE_CHARS`(100,000)자를 넘지 않는다(큰 글을 쓴 Write도, 접힌 호출을 펼칠 때도 그렇다). 한 쪽은 그 값이 얼마든 적어도 한 줄을 그린다. `LINE_CHARS`보다 긴 줄은 남은 글자 수와 그 줄을 `LINE_CHARS`씩 더 그리는 단추를 붙인다. 사람이 누른 것은 처음 예산 위에 더해진다. 그래서 처음 그리는 일은 예산 밖의 호출 수로도, 줄의 길이로도 늘지 않는다. 세션이 움직여 다시 읽은 답이 글까지 같으면 다시 짓지도 다시 그리지도 않고, 바뀌었으면 한 번 다시 짓는다.
- **배치**: 창이 1200px 이상이면 두 칸, 좁으면 왼쪽이 위로 간다. 좁을 때 사람이 파일을 열면 그 파일의 이름(`h3`)이 스크롤되는 칸의 보이는 자리로 오고 초점이 그 이름으로 간다(화면 읽기 프로그램이 어느 파일이 열렸는지 듣는다). 연 직후에는 이름 아래에 글이 없어 이름을 칸의 위까지 올릴 수 없으므로, 그 파일의 첫 읽기가 오면 한 번 더 이름을 칸의 위로 올려 글이 그 아래에 이어지게 한다. 이미 읽은 파일을 다시 열 때와 그 뒤의 읽기는 움직이지 않는다. 두 칸일 때는 아무것도 움직이지 않고, 탭을 다시 열어 앞의 파일이 돌아올 때도 그렇다. 가벼운 상세의 파일 표(읽은 파일 포함)는 맨 아래 접힌 칸에 있다. 스냅샷에서는 그 표와 이 보기가 없다는 한 줄만 보이고 아무것도 묻지 않는다. 작업 공간을 읽지 못하면(`workspace_off`, 루프백 밖) 그 까닭과 그 표를 보인다.

### 작업의 출력

`outputOf`는 상세의 `jobs.shells`에서 그 `taskId`의 `outputPath`를 찾아 정확히 이 모양일 때만 받는다: 이름이 `<taskId>.output`이고 `taskId`가 `[A-Za-z0-9]{1,64}`, 부모 폴더가 `tasks`, 그 부모가 이 세션의 id(GROUND-TRUTH §2). 네트워크나 장치 경로의 철자(`isNetworkPath()`)면 글자로만 보고 거절한다(`bad_output`). `tail`은 가는 길에 링크가 없고 실제 경로가 그 경로 자신일 때만(에이전트의 출력은 자기 트랜스크립트를 가리키는 링크다. 드라이브 뿌리는 위와 같이 본다) 보통 파일을 연 것이 확인한 그것인지 본 뒤 끝 64 KiB에 8 KiB를 더 읽는다. 파일 중간에서 시작한 창의 첫 줄은 무언가의 조각이므로 먼저 버린다(줄바꿈이 없는 창은 아무것도 보이지 않는다). 그다음 CRLF를 줄바꿈으로, SGR(색)은 떼고, 다른 제어 문자는 `safe()`처럼 `⟨U+XXXX⟩`로 바꾸고, 창이 개인 키 한가운데서 시작했으면(BEGIN 없이 END가 먼저 나오면) 처음부터 그 END 줄까지를 가리고(`maskKeyTail`), `redact()`로 가린 뒤 앞에서 줄바꿈에 맞춰 64 KiB로 자른다.

페이지는 출력을 사람이 셸마다 "출력 보기"를 누를 때만 읽고, 펼쳐 둔 동안에는 셸 머리의 출력 크기가 움직일 때마다 다시 읽는다(스냅샷에는 단추가 없다). 받은 글의 `⟨U+XXXX⟩`는 둘레와 다르게 그린 표시로, 나머지는 `marked()`로 그린다. 글을 HTML로 넣지 않으므로 출력에 든 방향 제어 문자나 이스케이프는 표시로만 보인다.

### 하지 않는 것

파일을 쓰지 않고, 프로젝트에서 `git`이든 무엇이든 실행하지 않는다(저장소 설정이 명령을 실행할 수 있다). HTML과 SVG를 그리지 않는다. 스냅샷에 넣지 않는다(`buildSnapshot`은 작업 공간을 모른다). `/proc/self/fd`가 없는 macOS와 Windows에서는 연 것을 확인하는 일이 (dev, ino)와 열기 앞뒤의 실제 경로에 기대므로, 확인과 열기 사이와 그 뒤에 폴더를 링크로 바꿨다가 되돌리기를 거듭하는 같은 사용자 권한의 프로세스를 다 막지는 못한다([보안](#보안)의 범위 밖). 세션 모델이 파일을 상대 경로 하나로 두므로, 한 디렉터리에서 쓰고 다른 디렉터리에서 같은 상대 이름의 파일을 마지막으로 읽기만 했다면 그 다른 디렉터리에 붙는다. 서브에이전트가 쓴 파일은 아직 목록에 없다.

### 마크다운

`mdparse.js`의 `parse(text)`는 블록과 인라인 노드의 나무를 낸다. 세션과 프로젝트가 쓰는 CommonMark·GFM의 부분이다: ATX와 setext 제목, 문단, 펜스와 들여쓴 코드, 인용(게으른 이음 포함), 중첩·순서·작업 목록, GFM 표(정렬과 `\|`), 수평선, 참조 링크; 코드 스팬, 강조, 굵게, 취소선, 링크, 그림(링크로만, 불러오지 않는다), 자동 링크, 맨 URL, 강제 줄바꿈, 백슬래시 이스케이프, 엔터티. 날 HTML은 글로 남는다. 노드의 키는 파서의 것뿐이고 값은 데이터다.

- **나무**: `{ body, sections }`. 절은 제목과 다음의 같거나 높은 제목 앞까지의 블록, 그 안의 절이다. 접는 단위다. 절마다 문서 순서의 번호 `n`과 `slug`가 있다. `outline(tree)`는 제목들이다.
- **슬러그**: GitHub처럼 소문자로, 문장 부호를 빼고 공백을 `-`로 만들되 어느 문자든 글자는 남기고(한국어 제목도 제 낱말로), 앞에 `md-`를 붙인다. 그래서 문서의 id가 페이지의 다른 이름(`app`, `__CENTAUR_SNAPSHOT__`)을 덮지 못한다. 같은 제목은 `-1`, `-2`가 붙는다.
- **상한과 속도**: 중첩 24단, 문단 40,000자(넘으면 서식 없이 글로), 참조 정의 1,000개, 링크 대상 2,048자. 강조는 CommonMark의 "process emphasis"대로 짝을 찾고, 짝이 된 사이의 구분자는 목록에서 빼며 짝을 못 찾은 닫는 쪽은 바닥을 올린다. 대괄호도 스택에서 꺼내기만 한다. 코드 스팬의 닫는 줄은 미리 센 표에서 찾는다. 같은 제목의 번호도 이어 센다. ATX 제목, 표 구분 줄, 참조 정의, 줄 끝의 공백과 강제 줄바꿈은 정규식의 되짚기 없이 한 번 훑어 읽고, 맨 URL 끝에서 떼는 괄호는 한 번 센 수를 줄여 가며 센다. 표의 줄은 머리보다 짧아도 채우지 않고 가진 칸만 둔다. 그래서 어떤 입력도 선형보다 빨리 늘지 않는다(`growth()`로 18가지 인라인과 16가지 블록 입력: 넓은 표, 제목·구분 줄·정의·문단 안의 긴 공백, 닫는 괄호가 긴 URL 포함). 닫는 `#`만 있는 제목(`### #`)은 CommonMark대로 빈 제목이다.
- **링크**(`linkOf(href, { base, inRoot })`): 엔터티를 풀고 제어 문자·공백·보이지 않는 문자(방향 표시, 폭 없는 문자, 줄·문단 구분자, BOM)를 뺀 대상으로 판단한다. 바깥으로는 `http`, `https`, `mailto`만, 그리고 그렇게 뺀 글과 적힌 글이 같고 `<`, `>`, `"`, 백틱, `\`가 없을 때만 나간다. 그 밖의 스킴(`javascript:`를 어떤 대소문자로 쓰든, 탭이나 NUL을 끼우든, `&colon;`으로 쓰든), `//host`, `\\host`, `/\host`, 드라이브 경로는 막는다. `#…`는 이 문서의 절이다. 상대 경로는 문서가 작업 공간의 파일일 때(`inRoot`)만 `base`에 붙여 작업 공간의 다른 파일이 되고, 뿌리 위로 나가면 막는다. 보고서처럼 작업 공간 밖의 글에서는 상대 링크를 따르지 않는다.

`markdown.js`의 `toVnodes(tree, h, opts)`는 받은 `h`로만 그린다. 핸들러도 `style`도 붙이지 않고, 문서에서 오는 속성은 셋뿐이다: 제목의 `id`(언제나 `md-…`), `linkOf`가 허락한 바깥 링크의 `href`(`target="_blank" rel="noopener noreferrer nofollow" referrerpolicy="no-referrer"`), 순서 목록의 `start`(정수일 때만). 작업 공간의 다른 파일로 가는 링크의 `href`는 페이지의 `hrefOf(path)`가 문서의 경로로 만든 주소이고, 페이지 안에 머물 때(`#…`나 `/` 하나로 시작하고 공백·제어 문자·`\`가 없을 때)만 쓰며 아니면 이 문서 자신의 주소(`self`)다. 글은 `marked()`, 코드 스팬과 코드 블록은 `legible()`로 그린다(D26). 막힌 링크는 링크의 말과 그 대상을 글로 보여 준다. 접기, 작업 공간 안의 링크, 복사는 바깥 컨테이너의 클릭 하나가 맡고, 그 처리기는 `data-md-*` 속성에서 숫자(절 번호, 문서 안 링크와 코드 블록의 차례)만 읽는다. 40줄이 넘는 코드 블록은 앞 24줄을 보이고 "모두 보기"를 둔다. `mermaid` 같은 다이어그램은 원문으로 보인다.

- `MarkdownDoc({ text, base, open, memoryKey, hrefOf, self, foldFrom })`: 목차(셋 이상의 제목일 때), "모두 펼치기", "N단계까지"(그 단계와 더 깊은 절을 접는다), "모두 접기". 150줄이 넘는 문서는 3단계 절을 접고 연다. 목차를 누르면 그 절과 그것을 담은 절을 펴고 그리로 간다. 보이는 동안 다시 쓰인 절에는 "바뀜"이 붙는다. 접은 상태는 `memoryKey`마다 이 브라우저의 `localStorage`에 슬러그로 남는다. 보기는 `memoryKey`(없으면 `base`)를 키로 그려서, 같은 자리에 다른 문서를 보이면 처음부터 다시 시작한다: 그 문서가 기억한 접힘(없으면 긴 문서의 기본값)으로 열리고, 앞 문서와 슬러그가 같은 절에 "바뀜"이 붙지 않는다. `open(path, slug)`이 있어야 작업 공간의 다른 파일로 가는 링크가 산다. 페이지의 키(접기·펴기)는 목차의 `data-md-level` 단추를 누르면 된다.
- `Markdown({ text, clamp, memoryKey, foldFrom })`: 보고서나 결과처럼 좁은 곳. 목차가 없고, `clamp`줄을 넘으면 그만큼만 보이고 "더 보기"를 둔다. `memoryKey`가 바뀌면 `MarkdownDoc`처럼 처음부터 다시 시작한다.

모양은 `web/css/markdown.css`에 있고 색은 페이지의 변수를 쓴다. 화면 문구는 `web/js/strings/md.js`의 `md.*`, `ws.*`, `err.code.*`다.

## 보좌 세션

사람이 부를 때 한 번 도는 `claude -p`에 세션 하나(또는 함대)의 다이제스트를 보내고 답을 의견으로 보인다(D43). 다이제스트는 `src/core/digest.js`, 한 번의 실행은 `src/assist/run.js`, 찾기는 `src/assist/locate.js`, 시스템 프롬프트는 `src/assist/prompts/<종류>.<ko|en>.md`, 기록은 `src/store/assistlog.js`, 경로는 `src/server/routes/assist.js`, 터미널은 `src/cli/brief.js`다. 보좌 세션의 글은 상태, 증거, 주의 신호, 승인, 데스크의 어디에도 들어가지 않는다. 스냅샷에도 실리지 않는다.

### 무엇을 보내나

`maskedSession()`은 관제탑의 인덱스가 아니라 그 자리에서 만든 인덱스로 세션 하나를 읽는다. 이 인덱스는 스냅샷처럼 글을 자르기 전에 가리고(`mask`), 데스크는 읽는 메서드만 넘겨받는다(`observePrompts`·`observeDelivered`는 아무것도 하지 않고 `sweep`은 빈 목록이다). 그래서 미리보기가 데스크의 저널을 건드리지 않는다. 세션 id는 앞부분만 줘도 되고(맞는 것이 여럿이면 가장 최근 것), 그 세션만 남기고 읽은 상세를 통째로 다시 가린다. 함대는 `maskedFleet()`이 인덱스 전체의 개요로 같은 일을 한다.

`digestOf(maskedDetail, { now, max, kind, ask, fence, lang, include })`는 입출력 없이 글 하나를 만든다. 같은 입력과 같은 울타리면 같은 글이다.

- **절.** 머리(세션 id, 프로젝트와 브랜치, 기준 턴·줄·시각), `## 상태`(상태와 근거·이유·시작 시각, 증거와 그 뒤의 편집 수, 종류별 마지막 검사, 컨텍스트, 비용), `## 북극성`, `## 사람의 프롬프트`, `## 턴 목록`, `## 검사`, `## 작업`, `## 주의`, `## 관제탑`(기다리는 승인, 대기 중인 지시, 규칙별 결정), 고른 경우의 `## 메모`, `## 이 다이제스트에 없는 것`(절마다 길이 때문에 뺀 줄의 수, 그리고 늘 없는 것: 도구의 입력과 출력 본문, 파일 내용과 diff, 서브에이전트의 트랜스크립트, 가린 값, 만든 뒤의 일), 그리고 맨 뒤에 사람의 질문. 함대는 세션마다 한 줄(`S<n>`)이다.
- **표식.** 줄마다 `T<n>`(턴), `C<n>`(검사), `J<n>`(작업), `A<n>`(주의 신호), 함대에서는 `S<n>`이 붙는다. 결과가 가려진 검사는 `masked`로, 종료 코드가 무엇이었든 통과로 쓰지 않는다. `digestOf`가 내는 `markers`는 다이제스트가 울타리 밖, 질문 앞에 보이는 표식 전부다. 옮긴 글이나 사람의 질문에만 있는 표식은 들지 않는다. `citationsOf(answer, markers)`가 답이 인용한 표식의 수와 그 가운데 다이제스트에 없는 것의 수를 센다.
- **크기.** 기본 24,000자(`DIGEST_MAX`)를 질문까지 넘지 않는다. 다른 `max`를 주어도 그 길이(UTF-16 단위, `String.length`)를 넘지 않는다. 프롬프트·북극성·질문·보고·명령·제목은 저마다의 길이로 자른다. 목록 절은 남은 자리를 나눠 가장 최근 것부터 남기고(함대는 앞에서부터), 그래도 넘으면 한 줄씩 덜어 다시 맞춘다. 고정된 줄만으로도 넘는 작은 `max`에서는 질문이 먼저다. 질문이 제목과 함께 들어가면 그대로 두고 본문은 남는 자리에 위에서부터 줄 단위로 담는다. 질문이 들어가지 않으면 본문 없이 질문을 `max`에 맞게 자르고(UTF-16 단위, 서로게이트 쌍을 가르지 않고, 가린 뒤에 자르고 자른 뒤에 다시 가린다), 제목 바로 아래에 `(길이 한도로 뺀 것: 이 질문의 뒷부분)` 줄을 두고, 자른 자리에 `…`를 붙인다. 질문은 여전히 맨 끝이다. 제목과 그 줄과 질문의 한 글자도 들어가지 않는 `max`면 다이제스트는 비고, 제목만 남는 일은 없다. 옮긴 글은 한 줄 안에서 열고 닫으므로 줄 단위로 자르면 울타리가 열린 채 남지 않는다. 턴이 2,000개인 세션에서도 걸리는 시간은 턴 수에 비례한다(`digest.test.js`의 `growth()`).
- **울타리.** 트랜스크립트에서 옮긴 글(프롬프트, 보고, 명령, 이름)과 세션 id는 `⟦q:<울타리>⟧ … ⟦/q:<울타리>⟧` 안에 넣는다. 세션 id는 트랜스크립트 파일 이름에서 오므로 다른 옮긴 글처럼 믿지 않는다. 울타리는 실행마다 새 6바이트 난수다. 옮긴 글 안의 `⟦`·`⟧`는 `〚`·`〛`로, 줄바꿈(줄·문단 구분 문자 포함)은 ` ⏎ `로, 제어 문자와 양방향 제어 문자는 빈칸으로 바꾸므로 글이 울타리를 닫거나, 새 줄을 시작하거나, 보이는 순서를 뒤집지 못한다. 상태·이유 같은 짧은 값도 같은 방식으로 편다.
- **가리기.** 가린 인덱스가 자르기 전에 가리고, 다 짠 글을 다시 가린다. 이 두 번째는 울타리 표식과 줄바꿈 사이의 조각마다 따로 해서, `password=`로 끝나는 글이 뒤따르는 닫는 울타리까지 삼키지 않게 한다. 질문도 가린다. `masked`는 보이는 글에서 가린 값의 수다. 가린 값이 무엇인지 설명하는 `## 이 다이제스트에 없는 것`의 고정 줄은 세지 않는다.

`previewOf()`가 다이제스트에 질문을 붙여 보낼 바이트(`stdin`)와 그 SHA-256(UTF-8 바이트), 가린 곳의 수, 표식, 기준, 그 종류와 언어의 시스템 프롬프트, 그리고 실행 값(`run`: `runValues(policy)`, 명령줄에 오르는 `model`·`maxUsdPerRun`·`settingSources`와 시간 상한 `timeoutSec`)을 낸다. 미리보기가 실행을 정한다. 실행은 이 값으로 돌고, 보낼 때 정책의 이 값이 달라졌으면(`changedSince`) 보내지 않는다. 시스템 프롬프트는 도구가 없다는 것, 울타리 안의 글은 데이터라는 것, "검증됨"은 증거 줄이 그렇게 말할 때만 쓰고 가려진 검사는 통과가 아니라는 것, 관측과 추론을 가르고 추론에는 "(추론)"을 붙이라는 것, 표식을 인용하라는 것, `‹redacted›`를 짐작하지 말라는 것, 사람 대신 정하지 말라는 것을 적는다.

### 어떻게 돌리나

`locateClaude({ env, platform, exists })`는 `CENTAUR_CLAUDE`가 있으면 그것만 본다(절대 경로이고 있어야 한다. 아니면 찾지 못한 것이고 `PATH`로 넘어가지 않는다). 없으면 `PATH`의 절대 경로 항목에서 찾는다. Windows에서는 모든 항목의 `claude.exe`를 먼저, 다음에 `claude.cmd`를 찾고 확장자 없는 `claude`는 띄우지 않는다.

`assistArgv()`가 명령줄 전체다. 상수와, 정책 읽기가 이미 검사했고 여기서 다시 검사하는 값 셋(`assist.maxUsdPerRun`, `assist.settingSources`, `assist.model`)과 실행마다 새 UUID뿐이다.

```
-p --output-format json --no-session-persistence --max-turns 1 --tools "" --strict-mcp-config --disable-slash-commands
--permission-prompts none --setting-sources <assist.settingSources> --max-budget-usd <n> --session-id <uuid>
--system-prompt-file system.md [--model <assist.model>]
```

값 하나라도 맞지 않으면 아무것도 띄우지 않고 예외다. 트랜스크립트나 사람이 쓴 글은 명령줄에 오르지 않고 stdin으로만 간다. Windows의 `.cmd`는 `shell: true`로만 띄울 수 있어서(GROUND-TRUTH §6) `commandFor()`가 파일 경로와 빈 인자·구분 문자가 든 인자를 큰따옴표로 감싸 명령줄 한 줄로 만들고, 인자 목록 없이 넘긴다(인자 목록과 `shell: true`를 같이 쓰면 Node 24가 DEP0190 경고를 낸다). 인자에는 따옴표와 `%`가 들 수 없다.

`assistOnce()`가 한 번의 실행이다. 상태 디렉터리의 `assist/run-<uuid>/`(0700)를 만들어 `system.md`(0600) 하나만 두고, 그 옆에 이 실행을 가진 프로세스를 적은 `assist/run-<uuid>.pid`를 둔다. 잠금과 같이 pid와 그 프로세스의 시작 시각(`procStartOf`), pid 네임스페이스(`pidNamespace`)를 적는다(`ownerHere`). 그 디렉터리를 작업 디렉터리로 `runAssist()`를 부르고, 보좌 세션의 환경에는 쓰는 상태 디렉터리를 `CENTAUR_HOME`으로 넣는다. 그래서 보좌 세션 안에서 Centaur의 훅이 쓰는 곳이 이 실행이 치우는 곳과 같다. 훅이나 게이트를 끄는 스위치는 없다. 실행이 끝나면, 또는 정상적인 멈춤(`killAll`: 관제탑의 stop, `centaur brief`의 신호)이 오면 그 자리에서 동기로 그 디렉터리, 훅이 그 세션 id로 만든 `sessions/<uuid>/`와 `events/<uuid>.jsonl`, 마지막으로 pid 파일을 지운다. 그리고 부른 쪽의 `keep(result)`을 한 번 부른다(멈춤이면 `error: 'stopped'`). 부른 쪽은 거기서 기록을 남기고 잠금을 놓는다. 강제로 끝난 프로세스(SIGKILL, 충돌)가 남긴 것은 다음 `assistOnce()`가 시작할 때 지운다. pid 파일이 없거나 읽을 수 없거나, 프로세스가 가질 수 없는 pid(0, 음수, 안전한 정수를 넘는 수: 0과 -1은 물으면 프로세스 그룹이나 모든 프로세스가 대답한다)를 적었거나, 그 프로세스가 없거나, 그 pid를 지금 시작 시각이 다른 프로세스가 쓰거나, 이 프로세스의 pid인데 지금 돌지 않는 실행이면 지운다. 다른 pid 네임스페이스에서 적은 실행은 여기서 판단할 수 없으므로 두고, 살아 있는 프로세스의 실행도 둔다. 판단은 잠금과 같은 `judgeOwner`가 한다. pid만 적은 앞 형식의 pid 파일은 pid만으로 판단한다.

`runAssist()`는 POSIX에서 프로세스 그룹을 따로 만들어 띄운다. `assist.timeoutSec`이 지나면 그룹에 SIGTERM, 5초 뒤에도 남았으면 SIGKILL을 보낸다. Windows에서는 `taskkill /T /F`로 트리째 끝낸다(`stopTree`). 사람이 멈추면(`signal`) 같은 길로 끝낸다. 도는 실행은 모듈의 목록에 있고, `killAll()`이나 프로세스가 끝날 때(`exit`) 모두 끊긴다. 표준 출력은 4 MiB까지 읽고, JSON 하나에서 `result`, `total_cost_usd`, `is_error`, `subtype`, `modelUsage`(가장 많이 쓴 모델 id)만 읽는다. 끝나는 길은 이름이 있다.

| `error` | 언제 |
|---|---|
| `null` | 0으로 끝났고 `result`가 글이다 |
| `timeout` | `assist.timeoutSec` 안에 끝나지 않았다 |
| `budget` | `subtype`이 비용 상한을 말한다 |
| `is_error` | `is_error: true` |
| `exit` | 0이 아닌 종료, `claude`를 찾지 못함, 띄우지 못함 |
| `parse` | 0으로 끝났지만 출력이 JSON 객체가 아니거나 `result`가 글이 아니다 |
| `cancelled` | 사람이 멈췄다 |
| `stopped` | 관제탑이나 `centaur brief`가 끝나면서 멈췄다(`killAll`) |

표준 오류는 가린 뒤 이스케이프 시퀀스와 제어 문자를 지우고 300자로 잘라 `stderrHead`로만 남긴다.

### 경로와 기록

| 경로 | 범위 | 하는 일 |
|---|---|---|
| `GET /api/sessions/<id>/assist/preview?kind=&ask=&lang=&memos=1` | spend | 보낼 바이트와 `chars`, `masked`, `sha`, 실행 값(`model`, `maxUsd`, `timeoutSec`, `settingSources`), 시스템 프롬프트, 기준, `claude`(찾았는지), `maxRunsPerHour`, `runsLeft`. `memos=1`이면 가린 메모도 넣는다 |
| `POST /api/sessions/<id>/assist {sha}` | spend | 그 미리보기를 보낸다. 202 `{runId}` |
| `GET /api/sessions/<id>/assist` | read-sensitive | 남은 답. 저마다 `stale.turns`(기준 턴 뒤로 지난 턴 수)와 `fromDisk`(이 관제탑이 돌린 것이 아님) |
| `GET /api/assist/fleet/preview` · `POST /api/assist/fleet` · `GET /api/assist/fleet` | spend · spend · read-sensitive | 함대에 대해 같은 일 |

모든 경로는 `page`, `console`, `terminal`이 부를 수 있고 `remote: 'assist.remote'`다. 미리보기에 `lang`이 없으면 한국어(`ko`)다. 페이지의 클라이언트(`api.js`의 `assistPreview`, `fleetPreview`)는 언어를 따로 받지 않으면 페이지의 언어를 보내고, `memos=1`은 `{ memos: true }`를 받았을 때만 보낸다. 함대의 지난 답은 `fleetList`가 읽는다. 클라이언트의 거절(`ApiError`)은 관제탑이 보낸 `code`와 `why`(작업 공간이 경로를 열지 않는 까닭 같은 낱말)를 그대로 지닌다.

미리보기는 `assist.enabled`가 아니면 403 `assist_off`, 관제탑이 파일 이름으로 쓰지 않는 id의 세션이면(답을 `assist/session-<id>.jsonl`에 남길 수 없다) 400 `unsafe_id`, 세션의 미리보기에서 `kind`가 `brief`·`decide`·`drift`가 아니면(함대의 `fleet`도) 400 `assist_kind`, `assist/runs.json`을 읽을 수 없으면 409 `assist_unreadable`, 지난 한 시간의 실행이 `assist.maxRunsPerHour`이면 429 `assist_rate`(`limit`)다. 미리보기는 관제탑마다 한 번에 하나만 만든다. 만드는 중에 같은 요청(같은 범위·종류·언어·메모·질문)이 오면 그 결과를 같이 받고, 다른 요청은 409 `assist_busy`다. 관제탑은 보여 준 미리보기를 그 SHA-256으로 10분, 32개까지 기억한다. 범위는 세션이면 `session:<id>`, 함대면 `fleet`이라, `fleet`이라는 id의 세션도 함대와 섞이지 않는다.

실행은 그 SHA를 받아 그 바이트만, 미리보기가 정한 실행 값으로 보내고 미리보기를 지운다(한 번만 쓴다). 그런 id의 세션이면 무엇보다 먼저 400 `unsafe_id`이고, 그 밖의 거절은 이 순서다.

1. 꺼져 있으면: 이 관제탑이 보여 준 미리보기의 SHA면 409 `stale_preview`, 아니면 403 `assist_off`.
2. 이 관제탑이 그 범위에 보여 주고 아직 지닌 미리보기가 아니면 409 `preview_unknown`. 모르는 SHA, 다른 범위의 것, 이미 보낸 것(두 번 누른 것, 다른 탭에서 보낸 것), `stale_preview`로 거절된 것, 더 새로운 32개에 밀려난 것, 10분이 지난 것, 관제탑이 다시 시작하기 전의 것이 모두 여기에 온다. 그때의 조건이 바뀌었다는 뜻이 아니므로 `stale_preview`와 코드가 다르고, 관제탑의 문장과 페이지의 글(`err.code.preview_unknown`)도 정책이나 한도를 탓하지 않는다. 미리보기는 한 번만 보낼 수 있다는 것과 이 경우들을 말하고 다시 미리 보라고 한다.
3. 정책의 실행 값이 미리본 것과 다르거나, 미리 본 뒤 정책 파일이 바뀌었으면 409 `stale_preview`. 미리볼 때 정책을 읽기 전에, 시스템이 `config.json`이라는 이름으로 찾는 파일(링크를 따라가는 `stat`)의 장치, inode, 크기, 수정·변경 시각(`State.configStamp`)을 적어 두고 보낼 때 견준다. 그 이름까지 가는 길에서 만나는 심볼릭 링크마다(이름 자신, 그것이 가리키는 링크, 가리키는 곳 안의 디렉터리 링크, 이름 위의 디렉터리 링크인 상태 디렉터리 자신) 그 링크 자신의 inode, 변경 시각, 가리키는 곳도 적는다. 링크를 다른 곳으로 돌렸다가 되돌리면 읽는 파일은 그대로이고 다시 만든 링크의 변경 시각만 다르기 때문이다(inode는 다시 쓰일 수 있다). 길은 `realpath`처럼 뿌리에서 한 이름씩 걷고, 링크가 가리키는 상대 경로는 그 링크가 실제로 있는 디렉터리에서 푼다. 디렉터리 링크를 거쳐 닿은 링크의 `..`는 시스템처럼 그 디렉터리 링크가 가리키는 쪽에서 올라간다. 쓰기, 다른 파일을 그 이름으로 옮겨 놓기, 링크를 다른 곳으로 돌리기, 권한·소유자 바꾸기가 모두 이것을 바꾼다. 권한만 바꾼 것은 변경 시각만 바꾸어, 쓰고 나서 수정 시각을 되돌린 것(`cp -p`)과 가를 수 없으므로 둘 다 바뀐 것으로 본다. 관제탑은 파일이 바뀌었다는 것만 알고 그사이 무엇이었는지는 모르므로, 보좌 세션을 껐다 다시 켠 것과 다른 키를 고친 것이 같다. 시계가 거친 파일 시스템에서는 한 틱 안의 두 쓰기를 놓칠 수 있다. 알려진 한계로, 길 위에서 링크가 아닌 디렉터리는 적지 않는다. 그런 디렉터리를 다른 이름으로 옮기고 다른 디렉터리를 그 자리에 두었다가 되돌려 놓으면, 끝에 읽는 파일이 손대지 않은 같은 파일인 한 그사이 꺼져 있던 정책을 알아채지 못한다. 디렉터리 자신의 시각은 그 안의 쓰기마다 움직이고 상태 디렉터리에는 늘 무언가를 쓰므로 적지 않는다.
4. 이 관제탑에서 도는 실행이 있거나, 이 상태 디렉터리의 잠금을 다른 프로세스가 잡고 있으면 409 `assist_busy`. 그 잠금을 다른 pid 네임스페이스에서 잡았으면 409 `assist_lock_elsewhere`.
5. `assist/runs.json`을 읽을 수 없으면 409 `assist_unreadable`.
6. 미리 본 뒤 한 시간 횟수를 다 썼으면 409 `stale_preview`.

잠금은 `assist/run.lock`이다. `wx`로 만들어 잡은 프로세스의 pid와 그 시작 시각, pid 네임스페이스, 토큰을 적는다. 잡은 프로세스는 인덱스가 레지스트리의 pid를 보듯 판단한다(`judgeOwner`). 다른 pid 네임스페이스에서 적은 잠금(컨테이너와 호스트, 또는 `/proc`가 있는 쪽과 없는 쪽)은 그 pid가 여기서 무엇이든 판단하지 않고 잡힌 것으로 본다. 그래서 거절하되, `assist_busy`가 아닌 제 코드 409 `assist_lock_elsewhere`로 한다. 잡은 프로세스가 그쪽에서 죽었으면 이 잠금은 저절로 풀리지 않으므로, 그 글(`err.code.assist_lock_elsewhere`)은 "조금 뒤에 다시"가 아니라 다른 컨테이너나 호스트에서 잡은 잠금이라는 것, 그쪽에서 보좌 세션이 돌지 않으면 상태 디렉터리의 `assist/run.lock`을 지워도 된다는 것, `centaur doctor`가 그 파일을 알려 준다는 것을 말한다. `centaur brief`도 그 파일과 `centaur doctor`를 말하며 거절한다. 같은 네임스페이스에서는 그 pid의 프로세스가 없거나, 있어도 시작 시각이 적힌 것과 다르거나(pid 재사용), 이 프로세스의 pid인데 이 프로세스가 잡은 토큰이 아니면(같은 pid를 쓰던 앞 프로세스) 낡은 것으로 보고 옆으로 옮겨 지운 뒤 잡는다. 시작 시각을 읽을 수 없는 곳(`/proc`가 없는 플랫폼)이나 시작 시각·네임스페이스를 적지 않은 잠금은 pid만으로 판단한다. 읽을 수 없는 잠금 파일은 5초 동안은 쓰는 중으로 본다. 관제탑과 `centaur brief`가 같은 잠금을 잡는다. 횟수를 세고(`runsSince`) 실행을 적는(`noteRun`) 일은 잠금 안에서 하므로 두 프로세스가 사이에 끼어 세지 못한다. 잠금은 기록을 남긴 뒤에 놓는다. `centaur doctor`는 잠금이 있으면 `Assisting session` 줄에 그 파일을 말한다(`--json`의 `checks[].name`도 같다). 잡은 프로세스가 돌고 있으면 ok, 없거나 그 pid를 다른 프로세스가 쓰거나 읽을 수 없으면(다음 실행이 이어받는다) 지워도 된다는 warn, 다른 pid 네임스페이스면 그쪽에서 돌지 않을 때 지우라는 warn이다. 이 줄은 `CENTAUR_LANG`이 `ko`면 한국어, 아니면 doctor의 다른 줄처럼 영어다.

`runs.json`이 없으면 0번이다. 있는데 읽을 수 없거나, 보통 파일이 아니거나(디렉터리, FIFO), 시각 목록이 아니면 횟수를 모르는 것이고, 그때는 보내지 않는다(`assist_unreadable`, 파일 이름을 말한다). 실행은 시작할 때 세고(`centaur brief`와 같이 쓴다), SSE `assist`(`{ sessionId, runId, state: running|done|failed }`)로 알린다.

답은 `assist/session-<세션 id>.jsonl`(함대는 `fleet.jsonl`, 0600)에 한 줄씩 붙고 최근 20개(`KEPT`)만 남는다. 줄은 `{ runId, kind, lang, at, model, costUsd, ms, text, error, stderrHead, citations, basis, sha, by }`이고 `text`는 가린 글이다. 찢어진 줄은 건너뛴다.

### 페이지

`web/js/assist.js`. 레일의 `AssistCard`(세션 하나)와 브리핑의 `FleetAssist`(함대)가 같은 카드를 쓴다. 건강의 `assist.enabled`가 거짓이면 켜는 법만 말한다. 미리보기의 답에서 보내는 곳, `chars`, `masked`, `sha`의 앞 12자, 실행 값, 한 시간 횟수(`runsLeft`)를 보이고, 보낼 바이트(`stdin`)와 시스템 프롬프트는 `format.js`의 `legible()`로 그려, 숨은 문자는 표시로 보이고 줄마다 실행되는 순서대로 보인다. 질문이나 종류를 바꾸면 미리보기를 버린다. 보내기는 그 `sha`만 싣는다(`byHand`). 202 뒤 카드는 실행을 기다리고, SSE `assist`가 이 카드의 범위(함대면 `sessionId`가 없는 것)에서 실행이 끝났다고 알리면 실행 목록을 다시 읽는다. 실행은 끝났다고 알리기 전에 기록되므로, 다시 읽은 목록에 그 실행이 있으면 끝난 것이고 없으면 아직 도는 것이다. 끝났다는 소식이 왔는데 없을 때만 찾지 못했다고 말한다. 끝났다는 소식이 202보다 먼저 와도 같다: 카드는 제 범위에서 끝났다고 들은 실행(최근 20개)을 기억하고, 202가 말한 실행이 그 안에 있으면 바로 다시 읽는다. 끊겼다 다시 이으면(`assisted.gap`) 실행을 기다리는 카드와 지난 답을 이미 읽은 카드만 다시 읽는다. 실행 없이 `gap`만 지닌 `assisted`는 어느 실행의 소식도 아니다. 지난 답은 사람이 카드로 갈 때(`b`, "지난 답 보기")와 이 카드의 범위에서 실행이 끝났을 때만 읽고, 덱을 연다고 읽지 않는다. 끝난 실행마다 한 번이다: 페이지는 답을 읽은 끝(범위와 실행 id, 최근 50개, `firstHeard`)을 모듈에 기억하므로, 덱을 다시 열어 새로 그려진 카드가 같은 마지막 소식을 다시 받아도 읽지 않는다. 답은 `markdown.js`로만 그린다. "초안으로 옮기기"는 `POST /api/pool {text, origin: 'assistant'}` 하나다. 4,000자(지시 하나의 한도)를 넘으면 서로게이트 쌍을 가르지 않고 자르고 그렇다는 줄을 붙인다. 카드의 뿌리는 마지막 소식을 `data-assist-session`·`data-assist-run`·`data-assist-state`로 지닌다. 스냅샷에서는 카드도 함대 브리핑도 그리지 않고 `b`도 쉰다. 창이 1200px보다 좁을 때의 레일 서랍은 승인 띠가 지금 화면에서 끝나는 곳(`--dock-edge`)에서 시작하므로 카드가 띠 위에 놓이지 않는다. 띠의 높이(`--dock-h`)로는 모자란다: 띠 위의 머리줄과 경보 띠가 띠를 내리고, 페이지가 스크롤되면 띠가 창 위쪽에 붙는다. 서랍이 열린 동안 `pending.js`의 `useDockEdge`가 띠의 `getBoundingClientRect().bottom`(창 높이 안으로 자른 값)을 `--dock-edge`로 두고, 스크롤(어느 요소든)·창 크기·머리줄과 띠 위 요소의 크기가 바뀔 때 한 프레임에 한 번 다시 잰다. 띠가 없으면 0이다.

### 터미널

`centaur brief`(`runBrief`)는 입출력이 모두 터미널일 때만 돈다. 정책이 꺼져 있거나, `runs.json`을 읽을 수 없거나, 한 시간의 횟수를 다 썼거나, `claude`가 없으면 세션을 읽기 전에 2로 끝난다. 데스크는 읽기 전용으로 연다. 세션을 주지 않으면 `watch`처럼 지금 폴더의 가장 최근 세션을 고른다. 미리보기(실행 값과 설정 출처까지)를 브리핑 창과 같은 `previewRows`로 찍고 그 제목 아래에 세션의 프로젝트와 id를 단 뒤 확인 줄을 연다(`keymap`의 `ask()`·`step()`·`pending()`: 2.5초 쉼 뒤에 세 자리 번호, 10초 안에). 다른 키는 확인을 닫는다.

번호가 다 들어오면 다시 확인한다. 아직 켜져 있는지, 정책의 실행 값이 미리본 그대로인지(`changedSince`), 미리 본 뒤 정책 파일이 바뀌지 않았는지(관제탑과 같은 `configStamp`), 그다음 잠금을 잡고, 잠금 안에서 횟수를 세어 남았으면 적는다. 하나라도 아니면 까닭을 말하고 보내지 않은 채 2로 끝난다. 그러고 나서 미리보기의 실행 값으로 `assistOnce()`를 부르고, `keep`에서 기록을 남기고 잠금을 놓는다. 보내는 길에서 무엇이 던져지든(상태 디렉터리에 쓸 수 없는 것 같은) 까닭을 말하고, 터미널을 돌려주고, 1로 끝난다.

`v`는 보낼 바이트를 쪽으로 보이고 `q`로 확인으로 돌아간다. Esc·Ctrl+C는 쪽 보기에서도 보내지 않고 끝낸다. 터미널이 원시 모드라 Ctrl+C는 키로 오고, 실행 중이면 그 실행을 멈춘다(`cancelled`). 신호(`bin/centaur.js`의 SIGINT·SIGTERM·SIGHUP)는 `killAll()`을 먼저 불러 실행이 만든 것을 그 자리에서 지우고 `stopped` 기록을 남긴 뒤 끝낸다. 터미널이 사라져 쓰기와 읽기가 EIO를 내도 그 오류는 삼키고, 터미널을 돌려주는 쓰기는 1초만 기다린다. 답은 브리핑 창과 같은 `answerRows`로 틀(머리 줄, `│ `로 시작하는 본문, 모델·비용(추정)·시간·인용·기준 턴·보낸 이의 꼬리 줄) 안에 찍는다. 꼬리 줄(`metaOf`)의 시간과 보낸 이는 페이지의 답 카드와 같은 말이다: 시간은 인터페이스의 시간 말(`words.js`의 `dur`, 1초 아래는 "1초 미만")이고 기록에 없으면 빠진다. 보낸 이는 "보낸 이: terminal"처럼 기록의 `by`다. 창은 대체 화면에서 그린 칸을 재므로 고른 글자(`steady()`)로 그리지만, `centaur brief`는 다시 그리거나 재지 않는 터미널 기록에 찍으므로 `even: false`로 `safe()`가 남기는 글자(타이 문자, 아랍 문자 같은)를 그대로 찍는다. 제어 문자는 어느 쪽이든 코드 포인트로 보인다. 터미널 기록에는 펼 곳이 없으므로 `## ` 절은 모두 편 채로 찍고, 실패는 틀 안에서 까닭(`as.err.<error>`)과 stderr의 앞부분으로 말한다. 관제탑과 같은 기록에 `by: 'terminal'`로 남긴다.

`--demo`는 임시 디렉터리에 데모 함대와 그 데스크를 만들고 끝나면(실패해도) 지운다. 켜져 있는지, 한 시간 횟수와 그 기록, 잠금, 실행 디렉터리와 `CENTAUR_HOME`은 실제 상태 디렉터리(`--home`)의 것이다. 데모 세션에 대한 답만 임시 디렉터리에 남는다.

## 스냅샷

`centaur snapshot`은 관제탑 없이 같은 화면을 파일 하나로 만든다. 브라우저가 관제탑에 닿지 않는 곳, 예컨대 포트를 바깥에 넘길 수 없는 클라우드 컨테이너를 위한 것이다(D10). 포트를 넘길 수 있으면 관제탑을 그대로 쓴다([GUIDE](GUIDE.md#브라우저가-다른-기계에-있을-때-클라우드-컨테이너)).

1. 인덱스를 만들어 한 번 훑는다. 데스크는 읽기 전용이라 저널을 보여 주기만 한다. `--demo`면 데모 함대를 쓰고, 데모의 지시·승인 요청·고정 북극성을 넣으려고 데스크도 쓴다. `--session`은 읽기 전에 파일 이름만으로 세션을 정한다(`scope.js`의 `resolveSession`): id 전체나, 한 세션의 id만 그것으로 시작하는 앞부분을 받는다. 둘 이상의 세션에 맞거나 어느 세션에도 맞지 않으면 아무것도 읽기 전에 거절하고, 맞으면 그 id를 가진 프로젝트 폴더만 읽는다.
2. `buildSnapshot`이 `/api`가 내는 것과 같은 모양의 데이터를 모은다: 개요, 세션마다 상세, 트랜스크립트가 있는 서브에이전트의 상세, 최근 6시간의 타임라인, 건강. `--session`이면 그 세션만이고, 개요의 함대 since(`fleetSince`)도 그 세션의 행으로 다시 합한다(브리핑이 파일에 없는 세션의 일을 말하지 않게). 세션의 상세에는 가벼운 상세가 싣는 턴 색인과 결정 장부(`flow`)도 함께 간다. 장부는 가린 상세로 가벼운 상세와 같은 입력(명령과 `prs`)을 받아 `decisionsOf`가 만들므로 푸시와 PR도 담는다. 개요의 행에는 상태 줄이 남긴 `meta`(effort, PR의 번호·주소·상태, 워크트리의 이름·브랜치, 버전)와 비용이 실시간인지(`cost.live`)가 일부러 함께 간다. 덱이 보이는 것과 같은 것이어야 하기 때문이다. PR 주소와 워크트리의 이름·브랜치는 아래의 마스킹을 거친다(테스트가 확인한다). 사람의 메모는 글도 수도 싣지 않는다: 살아 있는 관제탑의 행과 상세에 있는 메모 수(`memos`, 한눈이 쓴다)를 개요의 행과 상세에서 뺀다(테스트가 확인한다).
3. `renderSnapshot`이 데이터(`<`와 줄 구분 문자를 이스케이프한 JSON), 벤더링한 Preact·hooks·htm, `boot.js`, 번들한 UI를 각각 인라인 `<script>`로, 페이지가 링크한 시트를 그 차례로(`styles.css`, `dj/theme.css`, `css/*.css`) 글꼴은 data URL로 넣어 인라인 `<style>` 하나로 담는다. 그래서 스냅샷도 테마를 입는다. 외부 참조가 없다.

- **번들**: `file://`에서는 모듈 스크립트가 서로를 불러오지 못하므로 `bundle.js`가 `web/js`의 모듈을 일반 스크립트 하나로 묶는다. UI가 쓰는 두 형태만 안다: `import { a } from './x.js';`와 `export function`·`const`·`let`·`class`. 다른 형태나 상대 경로가 아닌 import를 만나면 실패한다. 서로를 가져오는 모듈도 그 경로를 적어 실패한다(`import cycle: ./a.js → ./b.js → ./a.js`). 묶은 모듈은 import를 모듈 머리에서 한 번 묶으므로, 순환하면 한쪽이 브라우저와 달리 `undefined`를 읽기 때문이다. `doctor`도 번들을 만들어 본다.
- **CSP**: 문서에는 `<meta>`로 `default-src 'none'`을 걸고, 스크립트는 인라인 스크립트 각각의 sha256 해시만, 스타일은 인라인, 이미지와 글꼴은 `data:`만 허용한다. `base-uri`와 `form-action`은 `'none'`이다. 프래그먼트에는 이 줄이 없다. 프래그먼트를 씌우는 호스트가 자기 정책을 건다.
- **라우팅**: 라우팅은 메모리에서 하고 주소창의 해시는 따라 맞추기만 한다(`route.js`). 그래서 해시 변화를 전하지 않는 호스트에 프래그먼트로 넣어도 움직인다.
- **페이지**: 페이지는 담긴 데이터를 읽는다. 개입 컨트롤, 검색, 보관된 세션, 원본 레코드는 내지 않는다. 세션 얼굴도 그리지 않고 키 시트에 그 스위치가 없다. 번들에 `faces.js`와 키트가 들어가지 않는다(D83).

### 마스킹

내보내기는 기본으로 자격 증명을 가린다(끄는 옵션과 이메일까지 가리는 옵션은 GUIDE의 명령). 아는 형태만 가리는 최선의 노력이고 보증이 아니다(D20). 도구도 그렇게 말한다("known credential patterns masked").

어떻게 가리는가(D23):

- 내보내기는 살아 있는 관제탑과 같은 코드로 같은 모델을 만들고, 레코드는 적힌 그대로 읽는다. 가린 스냅샷도 가리지 않은 것과 같은 상태, 같은 증거, 같은 주의 신호를 말해야 하기 때문이다.
- 마스킹 함수는 인덱스와 세션 모델에 넘어간다. 둘은 화면에 남길 글만 자르기 전에 가린다: 프롬프트, 응답, 도구 결과의 앞부분, 명령, 스텝의 라벨, 도구 이름, 파일 경로, 제목, 브랜치, 버전, 서브에이전트의 설명, 작업 제목, 세션 이름, 고정한 북극성. 프로젝트 이름과 트랜스크립트 경로는 가린 작업 디렉터리에서 다시 만든다.
- 읽기에 쓰는 값(id, 상태, 모델 id)은 가리지 않은 모델이 두는 그대로(자르는 자리까지 같게) 둔다. 그 값이 비밀의 조각을 보일 수 있으면, 곧 마스킹 함수가 그 안에서 무언가를 알아보거나, 가림 표시를 이미 담았거나, 잘렸으면, 통째로 대체 표기 `‹redacted›#<그 값의 SHA-256 앞 128비트>`로 바꾼다(`redact.js`의 `keptId`·`sealed`). 같은 값은 같은 대체 표기가 되므로 호출과 결과, 작업과 갱신, 에이전트와 알림의 짝이 가리지 않았을 때와 똑같이 맞는다. 컨텍스트 창 크기는 적힌 모델 id로 판단한다.
- 다 만든 데이터를 `redactDeep`로 한 번 더 가린다. 객체의 키도 값처럼 가린다(도구 집계, id로 묶은 표). 세션과 서브에이전트의 열쇠는 행이 보이는 id로 만든다.

`redact()`는 아래 규칙을 이 차례로 적용한다. 무엇이든 가렸으면 모든 규칙을 적힌 글에도 다시 적용하고, 두 읽기가 가린 자리를 모두 가린다(D27). 그래서 짧은 토큰 규칙이 더 긴 자격 증명 안에서 먼저 걸려도, 적힌 글에서 긴 쪽 규칙이 맞으면 긴 쪽 전체가 가려진다. 적힌 글에서 더 찾은 것이 없으면 결과는 차례로 적용한 것과 바이트까지 같고, 아무 규칙도 걸리지 않는 글은 그대로다. 가린 자리에는 `‹redacted›`가 들어간다.

- 개인 키 블록(`-----BEGIN … PRIVATE KEY-----`부터 `END`까지).
- 모양으로 알아보는 토큰: `sk-ant-`, `sk-`, Stripe의 `sk_`·`rk_`, GitHub의 `ghp_` 계열과 `github_pat_`, GitLab의 `glpat-`·`glptt-`, `whsec_`, `npm_`, `hf_`, Google의 `AIza`, AWS 키 id `AKIA`, Slack의 `xoxb-` 같은 토큰, JWT, `Bearer` 토큰. 토큰은 글자나 숫자가 아닌 문자(`_` 포함) 뒤에서 시작할 수 있다. `Bearer` 토큰은 `Bearer`라는 낱말까지 가린다.
- 자리로 알아보는 비밀: Slack 웹훅 URL, `Authorization: Basic`, URL의 `user:password@`, 한 줄로 쓴 `.netrc` 항목.
- 명령의 자격 증명 플래그: HTTP를 다루는 줄의 `curl -u`·`--user`, httpie의 `-a`·`--auth`, mysql 계열의 `-p<비밀번호>`, `sshpass -p`, `docker login -p`, `vault login <토큰>`, 비밀이나 토큰 이름에 주는 `aws configure set`.
- 자격 증명을 뜻하는 키(`api_key`, `secret`, `token`, `password`, `passwd`, `credential`, `mysql_pwd`가 든 이름) 아래의 값: `key = value`, `key: value`, JSON, YAML의 다음 줄 값, `--token value` 같은 플래그. 자리표시자(`$NAME`, `${…}`, `<…>`, `xxx` 같은 것), 값 전체가 호출이나 인덱스인 코드(`getToken()`, `os.environ["TOKEN"]`), 6자 미만의 값, `true`·`null` 같은 낱말, 콜론 뒤의 숫자는 두고 넘어간다.
- 자리표시자 `$(…)`, `${…}`, `{{…}}`는 그대로 두지만 그 안은 바깥 글처럼 다시 읽는다. 그래서 `${NAME:-x}`, `${NAME-x}`의 기본값 `x`는 `NAME` 자체가 자격 증명을 뜻하는 이름일 때만 가린다: `password=${DB_PASSWORD:-x}`의 `x`는 가리고 `password=${PW:-x}`의 `x`는 남는다.
- 이메일 주소를 가리라고 하면 `‹email›`로 바꾼다. URL 비밀번호 뒤의 호스트는 `password@host`가 주소로 읽혀 함께 가려진다.

모르는 형식의 토큰, 줄을 넘어 놓인 값, 짧은 값, 코드처럼 생긴 비밀은 남는다. 확인한 한계는 [VERIFICATION의 알려진 한계](VERIFICATION.md#알려진-한계)에 있다. 가린 스냅샷도 밖에 내놓기 전에 사람이 읽어야 한다.

## 보안

로컬 도구지만 지시 기능은 AI 세션에 글을 써넣는 통로이고 게이트는 사람의 결정을 세션에 전하는 통로다. 그렇게 다룬다. 서버는 기본으로 `127.0.0.1`에서만 듣는다(`--host`로 바꾼다).

모든 요청은 먼저 `Host` 검사를 거친다. 그 뒤로 자격 없이 받는 것은 셋이다: `/hook/*`(아래 표), 일회용 티켓을 내미는 `POST /api/claim` 하나, `web/`의 정적 파일(세션 데이터가 없는 앱 껍데기, GET과 HEAD만). 나머지 `/api`는 모두 행위자를 요구한다: 실행 토큰을 가진 페이지, 또는 자격 증명을 가진 관제 터미널이나 연결된 터미널이다([행위자와 경로](#행위자와-경로)). `--no-auth`면 `/api` 전부가 자격 없이 페이지로 열리고, 관제탑은 시작할 때 이를 경고한다.

| 경계 | 방어 |
|---|---|
| 다른 출처의 웹 페이지 (CSRF, DNS 리바인딩) | 모든 요청의 `Host`가 관제탑이 아는 이름이어야 한다: `localhost`, `127.0.0.1`, `[::1]`, 묶인 주소, `--allow-host`로 준 이름. 모든 주소(`0.0.0.0`, `::`)에서 들으면 이 기계의 주소들이, 루프백이 아닌 주소에서 들으면 호스트 이름도 더해진다. 모르는 이름이면 403이다. `/api`는 `x-centaur-token`(페이지)이나 `x-centaur-client`(터미널) 헤더를, `/api/claim`은 `x-centaur-ticket` 헤더를 요구한다. 토큰과 자격 증명은 SHA-256 다이제스트를 상수 시간에 비교하고(자격 증명은 저장된 것을 모두 비교한다), 티켓은 SHA-256 다이제스트를 키로 찾는다. 커스텀 헤더라 다른 출처의 요청은 프리플라이트를 거쳐야 하는데, 관제탑은 CORS 헤더를 내지 않는다. `/api`의 GET이 아닌 요청에 `Origin`이 있으면 `http://<Host>`나 `https://<Host>`와 글자 그대로 같아야 하고(Host는 이미 관제탑이 아는 이름이다. https는 Host를 그대로 넘기는 TLS 프록시를 위한 것이다), 다르면 403 `origin_refused`다 |
| 같은 호스트의 다른 포트 | 쿠키를 쓰지 않는다. 쿠키는 포트를 가리지 않고 같은 호스트의 다른 서버로 나간다(D8) |
| 트랜스크립트 속 악성 문자열 (XSS) | UI는 문자열을 HTML로 넣지 않는다. htm 템플릿에 글자로만 넣고 `innerHTML`을 쓰지 않는다. 정적 파일의 CSP는 `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`이고 `referrer-policy: no-referrer`가 붙는다. API 응답에는 `x-content-type-options: nosniff`, `cache-control: no-store`. 스냅샷은 인라인 스크립트의 해시만 허용한다 |
| 명령 속 숨은 문자 (Trojan Source) | 페이지는 명령을 셸이 실행하는 순서대로 그린다(D26). 아래 |
| 터미널 제어 문자 | 정제된 터미널은 트랜스크립트의 제어 문자를 그대로 내보내지 않는다. 아래 |
| 접근 토큰과 링크 | 토큰은 실행마다 새로 만드는 24바이트 난수다. 관제탑 프로세스의 메모리(`auth.js`)에만 있고 출력하지도, 상태 디렉터리나 명령줄이나 환경 변수에 두지도 않는다. 터미널에 찍는 링크에는 `#ticket=`로 일회용 티켓이 실리고, 줄 끝에 그 만료 시각이 붙는다. 터미널에 찍는 링크는 시작할 때의 하나(`--open`이면 없다)와 관제탑 터미널에서 사람이 청한 것뿐이다. 페이지의 `boot.js`는 첫 그림 전에 그 티켓을 `POST /api/claim`으로 내고 토큰을 받아 관제탑 주소의 `localStorage`로 옮긴 뒤, 성공하든 실패하든 주소창에서 티켓을 지운다. 관제탑이 이미 열린 탭에 링크를 붙여 넣어도 그렇다(`hashchange`에서 받고 다시 읽는다). `localStorage`는 브라우저 프로필 안, 곧 디스크에 있다. 관제탑이 다시 시작하면 토큰, 티켓, 자격 증명 모두 쓸모가 없어진다. `--open`은 30초짜리 티켓 링크를 브라우저 실행기에만 넘기고 터미널에는 티켓 없는 주소를 찍는다. 실행기의 인자는 프로세스 표에서 누구나 읽으므로 브라우저보다 먼저 쓸 수 있지만, 그러면 브라우저의 시도가 410으로 거절되고 경보가 뜬다(D8, D32). 주소의 `#token=`은 받지 않고 지운다. 관제탑은 토큰을 찍지 않으므로 그런 링크는 다른 곳에서 온 것이고, 받으면 다른 사이트의 페이지가 브라우저를 그 주소로 보내 이 브라우저가 가진 토큰을 갈아 끼울 수 있다 |
| 관제탑 터미널의 키 | 새 링크와 터미널 티켓은 `t` 다음에 화면에 나온 2–9의 숫자를 5초 안에 쳐야 생긴다([관제탑의 터미널](#행위자와-경로)). 다른 창에 칠 Enter는 아무것도 만들지 못하고, 화면을 보지 못하고 밀어 넣은 키가 숫자를 맞혀 찍게 한 링크는 화면에만 나온다. 관제탑이 터미널의 뒤에서 돌 때는 키를 읽지 않는다 |
| 훅 엔드포인트 (`/hook/*`) | 토큰 없이 받는다(D16). 브라우저는 부르지 못한다: `Origin`이 있거나 `x-centaur-hook: 1` 헤더가 없으면 403이다. 이 경로로 할 수 있는 일은 데스크가 내주기로 한 지시와 이번 실행에서 확인된 북극성을 받는 것, 관제탑이 이 기계에서만 닿을 때 판을 알리는 요청이 세션의 첫 요청(1,500자까지)을 받는 것([북극성](#북극성), D61), 승인 요청을 올리고 결정을 기다리는 것, 그 요청을 거두는 것뿐이다. 훅은 요청마다 제 판을 `x-centaur-hook-version` 헤더로 싣는다. 관제탑은 그 헤더를 첫 요청을 줄지 말지 정하는 데만 쓴다. 누구나 보낼 수 있는 헤더라 권한을 정하지 않는다(D62). 허용과 거부는 행위자가 있는 `/api`에서만 내린다. 관제탑이 모르는 세션 id에는 아무것도 내주지 않고 승인 요청은 404로 거절한다. 모르는 id 때문에 디스크를 다시 훑는 것은 2초에 한 번까지다 |
| 요청이 늘릴 수 있는 것 | 아래 표의 상한. 훅 엔드포인트로 늘릴 수 있는 것(본문, 명령, 대기 요청, 기다리는 연결, 저널)에는 모두 상한이 있다 |
| 파일 이름이 되는 값 | 세션 id는 영숫자로 시작하는 128자 이하의 `[A-Za-z0-9_.-]`이고 `..`을 담지 않을 때만 상태 디렉터리의 경로가 된다. 정적 파일 경로가 `web/` 밖을 가리키면 404다. 페이지는 세션 id를 주소에 `encodeURIComponent`로 적고(`route.js`의 `sessionHash`) 한 번 풀어 읽으므로, `%`·`#`·탭이 든 id도 제 세션을 연다 |
| 다른 로컬 사용자 | 관제탑과 훅이 만드는 디렉터리는 0700, 파일은 0600이다(POSIX 권한). Windows에서는 Node가 이 모드로 접근을 막지 않는다. 그곳에서는 상태 디렉터리가 놓인 폴더의 ACL이 정한다(기본 자리는 사용자 프로필 아래) |
| 훅이 묻는 주소 | `tower.json`의 주소가 IP 리터럴이면 그 주소, 아니면 `127.0.0.1`이다. 이름은 따르지 않는다(D17) |

**명령이 보이는 순서.** 승인 카드에서 사람이 읽는 순서와 셸이 실행하는 순서가 다르면 사람은 다른 명령을 허용하게 된다. `format.js`의 `legible()`은 명령의 줄마다 따로 `<bdo dir="ltr">`로 감싸고, 글의 순서를 바꾸는 방향 제어 문자 12개(U+202A–U+202E, U+2066–U+2069, U+200E, U+200F, U+061C)와 문단이나 줄을 끝내는 문자(홀로 선 CR, U+001C–U+001E, U+0085, U+2028, U+2029), 보이지 않게 글을 가르는 BOM(U+FEFF), 폭 없는 공백(U+200B), 단어 결합자(U+2060)를 경보 모양의 `⟨U+XXXX⟩` 표시로 그린다. ZWJ·ZWNJ와 줄바꿈 없는 공백은 이모지와 여러 문자 체계의 글에 늘 들어 있어 표시로 그리지 않는다(편집 칸은 그런 문자만 다른 줄을 따로 말한다). LF와 CRLF는 줄바꿈이다. 풀이(`title`)에는 `legibleText()`가 같은 표시를 글로 넣는다. 복사 단추는 실제 문자를 복사한다. 사람이나 AI의 말은 `marked()`로 표시만 하고 글의 방향은 그대로 둔다. 명령으로 그리는 곳은 다음과 같다.

- 늘 명령으로: 승인 카드(실행하려는 명령 전체, 규칙에 걸린 부분, 작업 디렉터리), 접힌 승인 요청 영역의 첫 요청, 덱의 검증 줄과 그 풀이, 명령 탭, 재개 명령, 스토리의 실행 스텝과 그 호출, 원본 레코드 창, 에이전트 탭의 백그라운드 작업 이름, 검색 결과 가운데 도구 호출에서 찾은 것.
- 명령일 때만: 브리핑의 목록, 스트립의 지금 줄, 덱의 상태 줄. 그 글이 검사, 실패하는 호출, 세션이 기다리는 셸 명령일 때 명령으로 그리고(`rack.js`의 `isCommand`), 그 밖에는 `marked()`다. 레일(`pending.js`)의 "걸려 있는 것" 카드는 결정 없이 끝난 승인 요청(터미널로 돌아간 것과 보는 사람이 없어 비켜선 것)과 이름 없이 명령을 지닌 작업을 명령으로, 대기열의 항목과 작업의 이름을 `marked()`로 그린다. 작업 카드는 작업의 이름이나 설명을 `marked()`로, 둘 다 없을 때의 명령을 명령으로 그린다.
- `marked()`로: 검색 결과의 나머지(프롬프트와 응답 속 일치, 프로젝트와 제목), 브리핑 목록의 항목과 읽지 못한 세션의 목록이 세션을 부르는 이름(`nameOf`)·제목, 보관된 세션 목록의 제목과 프로젝트, 모든 세션의 작업(`#/jobs`)과 스냅샷의 세션별 작업 수에 붙는 세션의 이름·제목, 타임라인의 레인, 랙의 스트립이 세션을 부르는 이름과 제목, 공유하는 말의 조각(`Pieces`. 워크트리 이름과 브랜치처럼 세션이 쓴 말이 든다), Flow 탭의 턴 목록과 결정 장부(승인 말고 모든 항목: 프롬프트, 대기열의 지시, 계획. 그리고 모든 항목의 결과, 곧 푸시가 간 원격까지)와 턴의 결정 줄, 고른 턴의 "이 턴에서"가 적는 바꾼 파일, 보고 탭이 보고마다 다는 프롬프트. 결정 장부의 승인은 명령으로 그린다. 스토리(`story.js`)에서 실행 스텝 말고 모든 것: 턴의 프롬프트, 단계의 제목과 메모, 보고(턴이 끝난 곳과 끝났다고 말한 뒤 이어 간 곳), 다른 스텝의 이름과 호출. 호출의 도구 이름은 실행 스텝에서도 `marked()`다. 덱의 제목, 프로젝트·이름·브랜치, 세션의 북극성(덱과 승인 카드. 카드의 풀이는 `legibleText()`), "최근 단계", 할 일 칩의 진행 중인 항목, 명령 탭의 명령 설명, 할 일 탭의 항목. 서브에이전트 덱의 제목과 종류.

**터미널.** 터미널은 출력에 든 이스케이프 시퀀스를 실행한다: 색, 위 줄을 덮어쓰는 커서 이동, 창 제목, 클립보드 쓰기. `term.js`의 `safe()`는 탭을 공백으로 바꾸고, 그 밖의 C0 제어 문자(LF, CR, ESC 포함), DEL, C1 제어 문자, 방향 제어 문자 12개, U+2028, U+2029를 모두 `⟨U+XXXX⟩`로 바꾼다. 정제된 터미널이 찍는 글은 조각마다 이 함수를 지나고, 색은 그 뒤에 프로그램이 붙인다.

| 상한 | 값 | 넘으면 |
|---|---|---|
| 요청 본문 | 64 KiB, 승인 요청은 256 KiB | 413 `body_too_large`(쓰기 페이지는 4,000자를 넘는 글도 쥐고 있으므로 페이지가 제 말로 적는다). 그 8배를 넘으면 답하고 연결을 끊는다 |
| 승인 요청의 명령 · 걸린 부분 | 60,000자 · 4,000자 | 413. 훅은 보내기 전에 길이를 재고 터미널에 묻는다 |
| 승인 요청의 다른 칸 | 도구 200자, 규칙 id 100자, 이유 500자, 작업 디렉터리 1,000자, 에이전트 id 200자 | 자른다 |
| 기다리는 승인 요청 | 세션마다 3, 전체 30 | 429. 훅은 터미널에 묻는다 |
| 결정을 기다리는 연결 | 100, 한 번에 30초 | 기다리지 않고 지금 상태로 답한다 |
| 메모리의 끝난 승인 요청 | 200 | 오래된 것부터 잊는다 |
| 승인 저널 `approvals.jsonl` | 4 MiB | 최신 절반만 남긴다 |
| 저널에 아직 쓰지 못한 결정 | 100 | 가장 오래된 것을 포기한다 |
| 지시 · 북극성 · 거부 사유 (`/api`) | 4,000자 · 2,000자 · 500자 | 지시와 북극성은 400, 사유는 자른다 |
| 기다리는 티켓 | 8 | 가장 오래된 것이 물러나고, 그 티켓은 410 `ticket_evicted`로 답한다 |
| 쓰였거나 물러났거나 만료된 티켓의 기억 | 그때부터 10분. 기다리는 티켓과 합쳐 512 | 10분이 지나면 잊고, 잊힌 티켓은 모르는 티켓(401)이 된다. 512에 닿으면 새 티켓은 429 `ticket_limit`이고 경보가 한 번 뜬다 |
| 자격 증명 (관제 터미널과 연결된 터미널) | 16 | 429 `client_limit` |
| 틀린 티켓 | 1분에 20번 | 모르는 티켓은 1분 동안 429 `throttled`. 살아 있는 티켓은 그동안에도 받는다 |
| 경보 | 50 | 오래된 것부터 잊는다. 같은 티켓의 거듭된 재사용은 경보 하나의 횟수가 되고, 1·2·4·8번째만 알린다 |

**범위 밖.** 당신과 같은 사용자 권한으로 돌면서 Centaur를 겨냥하는 프로세스는 막지 못한다. 그런 프로세스는 Claude Code의 설정에서 훅을 지울 수 있고, `config.json`을 고쳐 게이트를 끄거나 `gate.approveGrants`를 켤 수 있고(관제탑은 실행 중의 변경을 브리핑에 띄우는 데까지 한다), `tower.json`을 고쳐 훅을 다른 IP의 가짜 관제탑으로 보낼 수 있다(D6, D17). 관제탑이 도는 동안 브라우저 프로필에서 토큰을 꺼낼 수 있고, 프로세스 표에서 `--open`의 30초 티켓을 읽어 브라우저보다 먼저 쓸 수 있다. 앞의 것은 드러나지 않고, 뒤의 것은 브라우저의 시도가 거절되면서 경보로 드러난다(D8, D32). 연결 창에서 복사한 터미널 티켓도 OS 클립보드에 남으므로, 같은 사용자의 프로세스(지켜보는 세션의 셸도)가 그것을 읽어 사람보다 먼저 쓸 수 있다. 그러면 사람이 붙여 넣은 티켓은 410 `ticket_used`로 거절되고 경보가 뜬다. 드러나지만 그 티켓이 이미 쓰인 뒤다. 관제탑의 창을 읽고 키도 넣을 수 있으면(`tmux`의 `capture-pane`과 `send-keys` 같은 것) 숫자를 읽고 새 링크를 청해 쓸 수 있고, 이것은 그 창에 찍힌 줄로만 드러난다. `/hook`으로 관제탑이 아는 세션의 가짜 승인 요청을 상한까지 올리거나 기다리는 지시를 가로챌 수 있고(D16), 그 세션의 첫 요청을 읽을 수 있다(D61).

이 설계가 지키는 것은 두 가지까지다.

- 상태 디렉터리에 파일을 써서는 사람의 지시나 결정을 만들 수 없다. 훅은 그 파일을 사람의 말로 받지 않는다(D6).
- 기본 설정(`gate.approveGrants: false`)에서는 허용이 위조되어도 브레이크만 풀리고 권한은 늘지 않는다(D7).

토큰을 꺼낸 프로세스는 `/api`로 지시와 결정을 지어낼 수 있고, 가짜 관제탑은 지시와 북극성을 지어내 세션에 넣을 수 있다(D8, D17). `approveGrants`가 켜져 있으면 위조된 허용은 Claude Code의 권한 확인까지 건너뛴다. 격리는 OS 수준의 샌드박스가 해야 한다(CHARTER 4절).

`--host`로 루프백 밖에서 들으면 그 포트에 닿는 사람은 링크만 있으면 트랜스크립트를 읽고 세션을 조종할 수 있고, 훅 엔드포인트에는 링크 없이도 닿는다. 그때 훅 엔드포인트는 세션의 첫 요청을 내주지 않는다. 연결은 평문 HTTP다. 관제탑은 시작할 때 앞의 것을 경고한다. 바깥에서 쓰는 관제는 씨앗이다([SEEDS](SEEDS.md) S7).

## 자기 관찰 (P9)

- **드리프트 센서**: 메인 트랜스크립트에서 최상위 `type`을 모르는 레코드를 종류별로 세어 `/api/health`, 브리핑의 상태 줄("포맷 드리프트: …"), `doctor`에 올린다. 새 `attachment.type`과 `system.subtype`은 세지 않는다(GROUND-TRUTH §1). 리듀서가 소화하지 못한 레코드와 JSON이 아닌 줄도 센다. 포맷이 달라 보일 때 고치는 순서는 [CLAUDE.md](../CLAUDE.md)에 있다.
- **정책**: 관제탑은 시작할 때 `config.json`의 지문을 기억하고, 실행 중에 바뀌면 브리핑과 관제 터미널에 띄운다. 사람이 "확인했음"(관제 터미널은 `P`)을 누르면 그때의 지문이 기준이 되고, 파일이 기준의 내용으로 돌아가도 알림이 꺼진다. 적힌 대로 쓰지 못한 값은 시작 출력, 브리핑, `doctor`에 나온다.
- **쓰기**: 하트비트와 승인 저널의 쓰기가 실패하면 그 이유가 `/api/health`에 남고 브리핑이 알린다. 디스크가 가득 차도 하트비트는 이미 있는 `tower.json`을 제자리에서 덮어써 이어 간다. 훅이 관제탑을 잃지 않게 하려는 것이다. 저널에 쓰지 못한 결정은 하트비트마다 다시 쓴다.
- **훅 오류**: 훅은 `handleHook` 밖으로 나온 예외를 `hook-errors.log`에 쌓고 0으로 끝난다(안에서 잡은 연결 실패와 기록 실패는 쌓지 않는다). 훅의 모듈을 불러오지 못하면(이 Node가 모르는 구문, 반쯤 갱신된 플러그인) `bin/centaur.js`가 그 실패를 같은 파일에 남기고 0으로 끝난다. 그 파일은 일반 파일일 때만 덧붙이고, 링크를 따르거나 FIFO에서 기다리지 않는다. `doctor`가 그 수를 센다.
- **`centaur doctor`**: Node 버전, 설정 루트와 레지스트리(이 플랫폼에서 생존을 관측으로 볼 수 있는지), 세션 수, 포맷 드리프트, 깨진 줄, 상태 디렉터리 쓰기, 정책, 관제탑, 훅 신호, 훅 판, 훅 오류, 상태 줄 경로, UI 번들을 점검한다. 실패가 하나라도 있으면 1로 끝난다.
  - **훅 판**(`Hook version`, D62): 최근에 바뀐 텔레메트리 20개에서, 파일마다 끝의 1 MiB만 읽어, 마지막 `SessionStart`가 남긴 훅의 판을 이 체크아웃의 `package.json`과 견준다. 가장 새로 시작한 세션이 다른 판의 훅으로 시작했으면 경고하고(플러그인을 갱신하고 열린 세션에서 `/reload-plugins`를 돌리라고 말한다), 그 앞의 세션만 다르면 그렇다고 적는다. 보이기만 한다. 그 텔레메트리는 이 기계의 무엇이든 쓸 수 있다(D16). `/reload-plugins`는 훅을 새 사본의 경로로 바꾸지만 `SessionStart`를 다시 일으키는지는 재지 않았으므로(GROUND-TRUTH §3), 경고는 새 세션이 그 판으로 시작할 때까지 남을 수 있다.
  - **상태 줄 경로**(`Status line path`, `staleStatusLines`): 루트마다 사용자 설정(`settings.json`)의 상태 줄 명령이 플러그인 캐시(GROUND-TRUTH §1)의 판 디렉터리 안을 부를 때 두 경우에 경고한다. 그 경로가 없으면(갱신으로 옮겨져 상태 줄이 아무것도 보이지 않는다), 그리고 경로는 있지만 그 판 디렉터리에 Claude Code가 대체한 판의 표시 `.orphaned_at`이 있으면(설치된 플러그인이 남아 있는 동안 14일 뒤에 지워지고, 그때까지 옛 판의 코드가 돈다)이다. 표시는 일반 파일인지만 `stat`으로 보고 읽지 않는다. 캐시는 경로의 `…/plugins/cache/`로 알아보고, `CLAUDE_CODE_PLUGIN_CACHE_DIR`가 정해져 있으면 그 디렉터리의 `cache/` 아래도 캐시로 본다(`plugincache.js`의 `inPluginCache`, `--setup`과 같은 판단). 명령의 단어는 셸이 넘긴 그대로 경로 하나다. 빈칸이 있어도 그렇고(`--setup`은 `C:/Users/John Smith/…` 아래의 bin을 한 단어로 친다), `--x=<경로>`는 `=` 뒤가 경로다. 명령줄로 나눠 보는 것은 `--then`의 값(`--then '<명령>'`, `--then=<명령>`)뿐이다. centaur 자신의 상태 줄 명령(`statusline`이 `centaur`나 centaur의 bin 바로 뒤에 오는 것, `statuslineAt`)에서 `statusline` 뒤에 온 `--then`은 빈칸이 든 값이면 `splitCommand`로 나눠 그 단어들을 한 겹만 같은 규칙으로 본다. 다른 프로그램의 `--then` 값은 경로처럼 시작하면(`/`, `~`, `$HOME`, `${HOME}`, `%USERPROFILE%`, 드라이브, 공유 폴더, `./`·`../`) 빈칸이 있어도 경로 하나이고, 아니면(`node "<경로>"` 같은 명령) 같은 규칙으로 명령줄로 읽는다. 경로처럼 시작하고 빈칸이 든 값이라도 그 이름의 파일이 없고, 명령줄로 읽으면 첫 단어 뒤의 단어나 옵션의 `=` 뒤가 캐시의 파일을 가리키면 명령줄로 읽는다(`/usr/bin/node "<캐시>/x.js"`, `./run.sh <캐시>/x.sh`, `/usr/bin/node --script=<캐시>/x.js`). 캐시의 파일이 프로그램 자신인 값(`<캐시>/x.sh --flag`)은 빈칸 든 경로 하나와 가르지 못해 경로 하나로 읽고, 그 파일이 있어도 없다고 경고한다(`splitCommand`는 프로그램을 기본 이름으로 준다). 앞머리의 `~`, `$HOME`, `${HOME}`은 상태 줄 명령에서도 `CLAUDE_CODE_PLUGIN_CACHE_DIR`의 값에서도 홈으로 풀고, 다른 변수는 짐작하지 않는다. `--integrations`는 관리·프로젝트·로컬 설정도 본다.
- **`npm run check`**(`scripts/check.js`): 코드와 매니페스트와 문서가 서로 어긋나지 않는지 본다. 구문(`node --check`), 매니페스트(`package.json`과 `plugin.json`의 버전, 마켓플레이스의 플러그인 목록, `hooks.json`의 이벤트마다 훅 런타임이 그 이벤트를 다루고 그 이름으로 부르는지, 스킬의 머리말), 훅 닫힘(훅이 도는 코드, 곧 `bin/centaur.js`와 그것이 훅보다 먼저 정적으로 불러오는 모듈, `src/hooks/hook.js`와 그것이 따옴표 친 상대 경로로 불러오는 모듈 전부, 그 모듈들의 폴더에 있는 `package.json`, `hooks/hooks.json`의 해시가 `scripts/hook-closure.json`에 적힌 마지막 출시 판의 것과 다른데 판이 그대로인지: `scripts/hook-closure.js`, [D62](DECISIONS.md). 닫힘은 ES 모듈(`.js`·`.mjs`)과 JSON만 받는다. CommonJS나 TypeScript 모듈, 닫힘의 폴더에 있는 `package.json`(그 "type"이 `.js`를 CommonJS로 돌게 할 수 있다)은 그 자체로 실패한다. ES 모듈은 주석, 문자열·템플릿의 글, 정규식을 빼고 읽는다(`jsPieces`가 그 자리를 준다). 닫힘이 따라가는 불러오기와 판정하는 불러오기는 이 한 읽기(`readModule`)에서 나오므로, 주석이 이름 댄 파일은 닫힘에 들지 않고 주석이 끼인 불러오기도 따라간다. 해시가 따르지 못하는 불러오기가 있으면 파일과 줄을 대며 실패한다: 따옴표 친 글 하나가 아닌 `import(`, Node 자신의 모듈도 닫힘의 파일을 가리키는 따옴표 친 상대 경로(`?`·`#`·`%` 없이)도 아닌 경로(`#` 경로, 패키지 이름, 절대 경로, `file:`, 저장소 밖, 닫힘이 따르지 않은 것), 다른 불러오기를 모두 품은 `node:module`, 그것에 닿는 `getBuiltinModule`, `createRequire`, `require(`, `createRequire`나 `getBuiltinModule`의 이름을 쓴 문자열이나 템플릿(`process['getBuiltinModule']`, 이스케이프와 줄 이음을 풀어 본다), 이스케이프로 쓴 이름. 나눗셈이 정규식으로 읽힌 곳에서도 숨지 않게, 정규식이 시작하는 곳부터 그 줄 끝까지의 따옴표 친 인자를 받은 `import(`는 읽는다. `bin/centaur.js`는 같은 규칙으로 읽되 동적 `import(`는 명령줄의 몫이라 보지 않는다. 그래서 훅을 불러오기 전에 둔 동적 불러오기는 보지 못하고, 어느 코드가 훅보다 먼저 도는지는 읽지 않아 명령의 가지 안에 쓴 `createRequire`도 실패한다. 실행 중에 조각을 이어 짓는 불러오기(이어 붙인 키, eval, `new Function`, vm, Worker, 자식 프로세스, 네이티브 애드온)도 보지 못한다. `plugin.json`의 판이 기록의 판이 아니면 통과하고 그 판은 아직 기록되지 않았다고 말한다), UI 문자열(`i18n.js`의 한·영 키가 맞는지, `web/js`와 `src/cli`가 글자 그대로 쓰는 키가 정의돼 있는지, 그리고 어떤 코드도 쓰지 않는 키가 없는지: `scripts/string-use.js`. 키가 `web/js`, `src`, `bin`, `hooks`, `test/measure`의 코드에 따옴표 친 글로 나오면 쓰인 것이고, 주석 속의 이름은 세지 않는다. 코드가 실행 중에 짓는 키(`` t(`ev.${state}`) ``)는 그 접두어가 `DYNAMIC_PREFIXES`에 까닭과 함께 있어야 쓰인 것이다. 쓰는 키가 없는 접두어나 다른 접두어 안에 든 접두어도 실패다), 스타일시트(`web/styles.css`와 `web/css/*.css`의 규칙마다 그 선택자가 요구하는 클래스와 id를 페이지가 그리는지: `scripts/css-use.js`. `web/js`(문구 표와 주석은 빼고), `web/index.html`, `src/snapshot`에 그 이름이 단어로 나오거나 `CLASS_PREFIXES`의 접두어로 시작하면 그린다고 본다. `:not()`·`:is()`·`:where()`·`:has()` 안의 클래스는 세지 않는다. 단어로만 보므로 코드의 평범한 낱말과 이름이 같은 클래스는 죽어도 잡히지 않는다), 문서(상대 링크가 가리키는 파일이 있는지, `#절`을 단 링크가 GitHub가 그 문서의 제목에 주는 앵커에 닿는지: `scripts/anchors.js`), 단위 테스트. 하나라도 어긋나거나 테스트가 하나도 돌지 않으면 1로 끝난다. 훅 이벤트를 더하면 `hooks.json`과 `hook.js`를, UI 문자열을 더하면 두 언어를 같이 고쳐야 이 검사를 지난다. 실행 중에 키나 클래스를 짓는 새 접두어는 `DYNAMIC_PREFIXES`나 `CLASS_PREFIXES`에 더해야 한다. 보좌 세션의 이름은 `test/unit/assist-name.test.js`가 지킨다: 문구 표, 스킬, 에이전트, 훅, 보좌 세션의 프롬프트, `bin`과 `src`의 문장에서 그 개념을 다른 말(도우미, 보조, helper, assistant 같은 것)로 부르면 실패한다.
