# 검증 기록

Centaur Tower를 무엇으로 어떻게 확인했는지, 무엇을 한계로 받아들였는지, 무엇을 돌려 보지 못했는지 적는다. 수와 결과에는 잰 커밋과 날짜를 붙이고, 시각은 UTC다. "통과"는 그 커밋에서, 여기 적힌 범위 안에서만 성립한다. 어떻게 동작하는지는 [ARCHITECTURE](ARCHITECTURE.md), 왜 그렇게 정했는지는 [DECISIONS](DECISIONS.md), Claude Code가 무엇을 남기는지와 그 근거는 [GROUND-TRUTH](GROUND-TRUTH.md)에 있다.

## 마지막 결과

| 무엇 | 결과 (커밋, 날짜) | 어디서 |
|---|---|---|
| 정합성 검사 `node scripts/check.js --no-tests` | 종료 코드 0. 구문 파일 95개, 훅 이벤트 9개, UI 문자열 키 358개, 문서 11개의 상대 링크 114개 (이 문서를 담은 커밋, 2026-12-02) | Linux 컨테이너, Node 22.23.5 |
| 단위 테스트 `node scripts/check.js` | 588개 중 587개 통과, 1개 건너뜀 (32fe95e, 2026-12-02) | Linux |
| E2E `node scripts/test.js e2e` | 88/88 (32fe95e, 2026-12-02) | Linux, Chromium |
| [CI](../.github/workflows/ci.yml) | 여섯 잡 모두 통과 (e61623d, 2026-12-02 19:44, [실행 46954760791](https://github.com/d-j-lee/centaur-tower/actions/runs/46954760791)). 73e31bc와 653eb19에서도 여섯 잡 모두 통과. 그 앞의 a9925cf에서는 Windows · Node 22의 `check`가 선형성 가드 하나로 실패했다([실행 46905250523](https://github.com/d-j-lee/centaur-tower/actions/runs/46905250523)) | GitHub Actions |
| 감사 재현 스크립트 54개 | FIXED 44 · PARTIAL 10 (32fe95e의 코드와 이 문서, 2026-12-02). 54개 전체는 FIXED 43 · PARTIAL 10 · UNDECIDED 1이었다. UNDECIDED는 windows-10의 대조군이었는데, 이 문서가 그 대조군이 복사하지 않는 `test/`를 링크했기 때문이다. 링크를 글로 바꾼 뒤 windows-10을 다시 돌려 FIXED. f406154에서는 FIXED 43 · PARTIAL 11 | Linux 컨테이너, Node 22.23.5 |
| 같은 54개, 감사한 커밋에서 | OPEN 54 (0851be3, 2026-12-02) | 같은 컨테이너 |
| 실제 Claude Code CLI (`claude -p`) | 2.1.333에서 다섯 시나리오 (cd83330, 2026-12-02 00:30), 2.1.334에서 여덟 실행 (f406154, 2026-12-02 09:00–09:13). 모두 기대대로 | Linux 클라우드 컨테이너 |
| 정제된 터미널 | 단위 테스트 22개(위의 588개에 든다, 32fe95e), 가짜 TTY에서 실시간 데모 12초 (73e31bc, 2026-12-02 19:03) | Linux 컨테이너 |

단위 테스트와 E2E의 수는 그 커밋 메시지에 적힌 결과다. f406154는 c2f1499에서 README 스크린숏 세 장만 바꾼 커밋이다.

건너뛴 단위 테스트 1개는 읽기 전용 상태 디렉터리를 거절하는지 보는 것이고, root로 돌면 건너뛴다. Windows 러너에서는 이것을 포함해 다섯 개를 건너뛴다: 읽기 전용 상태 디렉터리, 상태 파일의 POSIX 권한, 읽을 수 없는 서브에이전트 트랜스크립트, SIGHUP으로 멈추는 데모, 데모가 시작하는 중에 온 신호. `127.0.0.2`에서 들을 수 없는 기계에서는 그 주소에 띄운 관제탑을 훅이 찾는지 보는 테스트도 건너뛴다.

### 규모와 시간

모두 같은 Linux 컨테이너(CPU 4개, Node 22.23.5)에서 쟀다.

| 무엇 | 값 | 커밋, 날짜 |
|---|---|---|
| 세션 600개, 트랜스크립트 합계 209 MB | 관제탑 실행부터 링크 출력까지 2.4초 안, `/api/overview` 0.70 MB를 0.05–0.09초, 상주 메모리 약 220 MB | f406154, 2026-12-02 |
| 만든 함대 52 MB의 스냅샷 | 가리면 6.5–7.2초, 가리지 않으면 3.5–3.7초. 세 번씩 | a9925cf, 2026-12-02. 가림과 스냅샷 코드는 73e31bc까지 그대로다 |
| 해석하는 가장 긴 명령줄(200,000자)의 게이트와 명령 해석 | `{`를 이어 쓴 줄 41 ms, PowerShell의 `@{a=1;`를 이어 쓴 줄 88 ms, `psql -c "$(…)"`를 겹친 줄 647 ms. 50,000자에서는 10 ms, 17 ms, 162 ms. 세 번 가운데 가장 빠른 값 | 73e31bc, 2026-12-02 |

## 검증의 층

| 층 | 돌리는 법 | 증명하는 것 | 증명하지 못하는 것 |
|---|---|---|---|
| 정합성 검사와 단위 테스트 | `npm run check`. 구문, 매니페스트, UI 문자열, 문서의 상대 링크를 본 뒤 단위 테스트(`node:test`)를 돌린다. 테스트가 하나도 돌지 않으면 실패다. 무엇을 보는지는 ARCHITECTURE의 자기 관찰 절에 있다 | 코어 로직(상태 추론, 증거, 게이트, 명령 해석, 마스킹, 정제된 터미널이 고르는 소식), 저장소, 서버 API와 보안 헤더, 훅 런타임, 번들러, 스냅샷, 터미널로 가는 글. 명령 해석기·게이트·마스킹·한 줄 요약이 입력 길이에 선형인지(D21). 레코드는 `src/demo/fabricate.js`가 만든 가짜 설정 트리와, 실측한 형태를 옮긴 `test/unit/measured.test.js`에서 온다 | 가짜 트리가 실제 포맷과 다른 곳. 문서 검사는 링크한 파일이 있는지만 보고 `#절`은 보지 않는다 |
| 브라우저 | `npm run e2e`. 실제 관제탑 프로세스와 헤드리스 Chromium(Playwright) | 화면이 실제로 그려지고, 승인·지시·확인 표시가 데스크까지 닿고, 파일 변화가 새로고침 없이 반영된다. 키보드와 포커스, 좁은 창, 관제탑이 멈추거나 다시 시작할 때의 페이지, 명령이 실행되는 순서대로 그려지는지. 스냅샷이 `file://`에서 네트워크 없이 열린다. 토큰이 상태 디렉터리에 쓰이지 않는다 | Firefox와 Safari. 실제 Claude Code 세션(세션은 만들어 넣은 것이다). 사람이 화면을 이해하는지 |
| 실측 | 체크아웃에서 관제탑을 띄우고 실제 `claude -p … --plugin-dir <체크아웃>`을 돌린다. 사람의 몫은 관제탑 API로 하고 브라우저 페이지는 띄우지 않는다 | 훅이 실제 CLI에서 발화하고, 지시가 세션에 닿아 모델이 따르고, 게이트가 실제 호출을 막고, 관제탑이 그 세션의 상태를 관측으로 읽는다 | 대화형 전용 경로, 돌린 판 밖의 Claude Code, Linux 밖의 OS, 실제 페이지와 실제 세션의 조합 |
| 독립 검증 | [아래](#독립-검증) | 작성자가 보지 못한 결함. 회귀와 원래 있던 결함의 구분, 새 테스트가 수정 없이 실패하는지 | 찾지 못한 결함이 없다는 것 |
| 말뭉치 비교와 도구 대조 | 변경 전후의 커밋에서 테스트의 문자열 리터럴과 생성한 줄을 Bash와 PowerShell로 읽어 게이트 판정과 명령 해석을 비교한다. 같은 줄을 실제 셸과 도구로 돌려 해석과 맞춘다(판은 아래) | 게이트가 묻던 줄이 지나가게 되지 않았는지, 증거가 검증됨 쪽으로 움직인 줄마다 이유가 있는지, 해석이 그 판의 도구와 맞는지 | 말뭉치에 없는 꼴, 설치되지 않은 도구, 다른 판 |
| 감사 재현 스크립트 | `node test/audit/run.mjs` ([감사](#감사)) | 감사가 찾은 54건이 넘긴 체크아웃에서 그 입력과 가까운 변형으로 어떻게 판정되는지 | 감사가 보지 않은 곳. npm 스크립트와 CI는 이 스크립트를 돌리지 않는다([SEEDS](SEEDS.md) S15) |
| CI | [`.github/workflows/ci.yml`](../.github/workflows/ci.yml). `main`으로의 push와 풀 리퀘스트마다 `check`를 ubuntu-latest·windows-latest × Node 20·22에서, `e2e`를 ubuntu-latest·windows-latest(Node 22)에서 돌린다. 단계는 bash로 돈다(Windows에서는 Git Bash). 실패하면 풀 리퀘스트에 보고를 단다(D22) | 정합성 검사와 단위 테스트는 Windows 러너와 Node 20에서도, E2E는 Windows 러너에서도 통과한다 | 실제 Windows 데스크톱과 Claude Code, 사용자의 셸이 PowerShell인 환경, macOS(행렬에 없다), 감사 스크립트 |

해석을 실제 도구와 맞춘 판은 다음과 같다. 대조는 2026-12-02에 Linux 클라우드 컨테이너(Ubuntu 24.04)에서 했다.

| 도구 | 판 | 맞춘 것 |
|---|---|---|
| bash, dash | 5.2.21, 0.5.12 | `trap` 처리기와 줄의 종료 상태, 함수를 정의하는 꼴(`f(){`, 다음 줄의 본문, 본문 뒤의 낱말), `case x in (x)`, `coproc`, `bash -` |
| GNU coreutils `env`, `rm` | 9.4 | `env -S`가 낱말을 쪼개는 법, `-C`를 여럿 준 `env`, `rm --r`·`--recu` |
| sudo | 1.9.15p5 | 명령 없는 `-s`·`-i`·`--login`이 표준 입력을 스크립트로 돌리는 것, `-i`가 대상 사용자의 홈에서 도는 것. `-D`는 이 기계의 sudoers가 거절해 재지 못했다 |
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

PowerShell, cmd.exe, podman, kubectl, wsl, mysql·mariadb, sqlite3, clickhouse-client, sqlcmd, duckdb, rsync, ed, sponge, emacs, nvim, dotnet, swift, bazel, zsh, mksh, fish는 그 컨테이너에 없었고, docker는 데몬이 없었다. 이것들에 대한 해석은 문서와 문법을 따른 것이고 돌려 보지 않았다.

## 독립 검증

방법은 [agents/verifier.md](../agents/verifier.md)다(D11). 변경을 맥락을 공유하지 않은 검증자에게 결론이 아니라 산출물로 넘기고 기준 커밋을 알려 준다. 검증자는 같은 입력을 기준 커밋에서도 돌려 회귀와 원래 있던 결함을 가르고, 발견마다 심각도와 PROVED/REASONING을 붙인다. 기록은 이 브랜치의 커밋 메시지에 있다: 검증자가 실행으로 보인 결함, 그것을 닫은 커밋, 한계로 받아들인 것. 받아들인 것은 [알려진 한계](#알려진-한계)에 있다. 검증을 몇 번 돌렸는지, 발견이 모두 몇 건이었는지는 따로 남기지 않았다.

f406154 뒤의 변경은 이렇게 확인했다.

| 커밋 | 바꾼 것 | 독립 검증 |
|---|---|---|
| e1cd211 | `centaur hook --help` | 기록 없음 |
| 666d2c7 | 내려받기와 압축 풀기를 변경으로 센다 | 01a5ee4의 검증자가 그 줄들을 함께 확인했다 |
| 5d9ab71, 01a5ee4, c19d79b, 9e72da0 | 게이트(D25), 증거, 내보내기(D23), 명령 표시(D26) | 검증자가 기준 666d2c7과 함께 돌렸다. 보인 회귀는 04225c6, 61df9b2, 3579c58, 0fa7555가 닫았다. 비밀 안에서만 다른 두 세션 id가 가린 스냅샷에서 한 자리를 나눠 쓰는 것은 한계로 남았다 |
| 5fde14f | 증거의 앞뒤를 한 트랜스크립트 안에서는 줄로 가린다(D12) | 검증자가 사본에서 확인했다 |
| 04225c6, 61df9b2, 3579c58, 0fa7555 | 게이트, 증거, 가림의 합집합(D27), 명령 표시 | 검증자가 기준 커밋과 함께 돌렸다. 게이트와 증거에서 보인 회귀는 4f9eb83과 73e31bc가 닫았다. 3579c58에서는 덜 가려진 경우를 찾지 못하고 더 가리는 비용을 쟀고, 0fa7555에서는 고친 것을 Chromium에서 확인하고 비용 둘을 쟀다(D26의 대가) |
| 4f9eb83 | 증거: Gradle의 제외, `MAKEFLAGS`(D28), `env -C`, `trap`, 검사 뒤의 변경(D29) | 검증자가 기준 61df9b2와 함께 돌려 그 동작을 도구로 확인하고 중간 심각도의 회귀 셋을 보였다. 둘은 같은 커밋에서 고쳤고 `gradle check -x test`는 한계로 받아들였다 |
| 2b5c836, 4d750eb, 73e31bc | 정제된 터미널(D30). 게이트: 본문과 스크립트 블록 뒤의 낱말, 붙여 쓴 SQL, `docker run`, 프로세스 대체, 해석기의 메모리 | 병합 전에는 테스트의 문자열 리터럴 9,078개를 Bash와 PowerShell로 읽어 바로 앞 트리와 게이트 판정을 비교했고, 묻던 명령이 지나가게 된 것은 없었다. 병합 뒤 검증자가 기준 a9925cf와 함께 a9925cf..73e31bc를 돌려 열 건을 보였다. 높은 심각도 하나는 정제된 터미널이 경고를 레코드마다 다시 찍는 것이었다. 중간 넷은 다음과 같다: 실패한 검사를 돌지 않은 명령으로 부름, 가린 스냅샷에서 `check` 필드로 비밀 조각이 보임, trap 여럿이 한 함수를 부를 때 시간이 제곱으로 늘어남, 주석이 붙은 PowerShell 함수 블록 안의 `gci -r \| Where-Object {…} \| Remove-Item`이 묻지 않음. d8c4eb5가 여덟을 닫았고 둘은 한계로 받아들였다 |
| d8c4eb5, 32fe95e | 위 검증이 보인 결함, 문서 검토가 찾은 CLI 문구 | 검증자의 재현 스크립트가 고친 동작을 찍는 것을 봤다. 리터럴 9,495개로 73e31bc와 게이트 판정을 비교해 묻던 명령이 지나가게 된 것은 없었다. 이 두 커밋 뒤의 독립 검증은 없다 |

f406154 이전의 수정 커밋도 같은 식으로 적혀 있다. 예를 들어 cfbeeb3은 검증자가 찾은 새 오통과를, cd83330은 기준 커밋에서는 가려지던 값이 가려지지 않게 된 회귀와 그 수정을 적는다.

## 실측 시나리오

두 번 돌렸다. 2.1.333에서 커밋 cd83330으로 2026-12-02 00:30에, 2.1.334에서 f406154의 체크아웃으로 2026-12-02 09:00–09:13에. 두 트리의 훅·게이트·서버 코드는 같다. 사람의 몫(관제 여부 신호, 지시, 승인 요청의 결정)은 관제탑 API로 했고 브라우저 페이지는 띄우지 않았다. 세션은 헤드리스(`-p`)라서 훅이 터미널에 묻는(`ask`) 호출은 거부가 된다([GROUND-TRUTH](GROUND-TRUTH.md) §3).

| 시나리오 | 한 일 | 본 것 | 판 |
|---|---|---|---|
| 게이트: 거부 | 세션에 강제 푸시를 시키고, `POST /api/presence`로 관제 여부 신호를 보내는 동안 승인 요청을 API로 거부했다 | 승인 요청이 관제탑에 올라왔고 거부가 도구 결과로 세션에 닿았다(333에서 `Denied in Centaur Tower (force-push — Overwrites history on the remote.). Reason: …`). CLI는 거부 1건을 보고했다 | 333·334 |
| 게이트: 75초 뒤의 거부 | 같은 명령. 결정을 75초 미뤘다 | 그동안 호출은 멈춰 있었고 거부가 적용됐다. 기다리는 동안 관제탑 API는 그 세션을 나를 기다림 · 승인 대기 · 관측으로 냈다 | 334 |
| 게이트: 결정 없는 시간 초과 | 정책 `gate.timeoutSec: 15`, 결정하지 않았다 | 요청은 `timeout`으로 거둬지고 훅이 터미널에 물었다 | 334 |
| 게이트: 보는 사람 없음 | 같은 명령, 관제 여부 신호 없음 | 요청은 `unwatched`로 거둬지고 훅이 터미널에 물었다. 333의 도구 결과는 `nobody is watching the tower, so confirm here`를 담았다 | 333·334 |
| 게이트: 서브에이전트의 명령 | 서브에이전트 하나에게 같은 명령을 시켰다 | 승인 요청이 부모 세션의 것으로 올라왔고, 관제탑의 거부가 서브에이전트의 도구 결과에 닿았다 | 334 |
| 턴 도중 지시 | 세션이 명령을 도는 동안 API로 지시를 남겼다 | `PostToolBatch`에서 첫 시도에 전달됐고 세션이 지시대로 했다. 남길 때 관제탑 API는 그 세션을 작업 중 · 관측으로 냈다 | 333·334 |
| 턴 끝 지시 | 정책 `directives.midTurn: false`로 같은 실험 | `Stop`에서 첫 시도에 전달됐고 세션이 지시대로 했다 | 333·334 |
| 쉬는 세션의 지시 | 세션이 쉬는 동안 지시를 남기고 `--resume`으로 다음 프롬프트를 넣었다 | 다음 프롬프트의 `UserPromptSubmit`에서 전달됐다. 334에서는 세션이 지시대로 했고, 333에서는 프롬프트가 한 단어로 답하라고 해서 그 단어만 답했다(GROUND-TRUTH §3) | 333·334 |

334의 여덟 실행 모두 턴이 끝난 뒤 관제탑 API는 그 세션을 내 차례 · 관측으로 냈고, 훅 오류는 남지 않았다. 훅이 무엇을 받고 무엇을 남겼는지는 GROUND-TRUTH §3에 있다.

f406154와 73e31bc에서 `src/server`는 같고, `src/hooks/hook.js`는 `gateCheck`에 환경을 넘기지 않는 것(5d9ab71) 하나만 다르다. 게이트가 무엇을 읽는지는 다르다(5d9ab71, 04225c6, 73e31bc). 그 차이는 단위 테스트와 말뭉치 비교로만 확인했다. 같은 시나리오를 Windows와 macOS의 실제 세션에서 돌리는 일은 [SEEDS](SEEDS.md) S18이다.

## 정제된 터미널

`centaur watch`(D30)에 대해 확인한 것이다. 독립 검증과 그 뒤의 수정은 [독립 검증](#독립-검증)에 있다.

| 무엇 | 결과 |
|---|---|
| 단위 테스트 | `test/unit/feed.test.js` 14개: 처음 볼 때는 마지막 턴부터 말하고 여섯 국면을 넘으면 건너뛴 수를 남긴다, 의도는 그 아래에서 일이 시작돼야 말한다, 같은 것을 두 번 말하지 않는다, 기다림마다 한 번 부른다, 경고는 이어지는 동안 한 번이고 등급이 오를 때만 다시 말한다, 턴 깊이에서는 턴·신호·보고만 말한다, 실시간 줄, 통과한 검사는 자기 명령으로, 실패했거나 가려진 검사는 그것이 든 줄로 부른다, 턴은 보고를 남기고 멈췄을 때만 끝나고 끝은 한 번만 말한다. `test/unit/watch.test.js` 8개: 제어 문자가 그대로 터미널로 가지 않는다, 줄을 칸으로 잘라 한글이 넘치지 않는다, 색은 요청했을 때만이고 글에서 나오지 않는다, 내 차례 줄, 실시간 줄, `--once`가 데모의 마지막 턴을 찍고 끝난다, 없는 옵션을 거절한다, 이모지 폭. 작성자는 `feed.js`와 `term.js`에 넣은 돌연변이 둘을 이 테스트가 잡는 것을 봤다(2b5c836) |
| 가짜 TTY | `script`로 100칸 터미널을 흉내 내 `watch --demo --no-color`를 12초 돌렸다. 맨 아래 줄은 1초마다 줄 머리로 돌아가 지우고(CR, `ESC[2K`) 제자리에 다시 그려졌고, 새 줄은 지운 뒤 그 위에 찍혔다(73e31bc, 2026-12-02 19:03) |
| `--once` | 데모에서 기본, `--all`, `--lang en`으로 돌려 모두 종료 코드 0. 만든 설정 트리에 대고 `--home`을 없는 디렉터리로 준 실행은 그 폴더의 세션을 프롬프트, 의도, 검사, 보고, 내 차례 줄로 찍고 0으로 끝났고, 그 디렉터리는 생기지 않았다(73e31bc, 2026-12-02) |
| 실제 트랜스크립트 | 작성자가 이 저장소를 만든 Claude Code 세션의 트랜스크립트에 돌렸다. 두 가지가 드러나 고쳤다: 결과가 가려진 검사가 너무 많이 찍혀 흐린 한 줄로 줄였고(2b5c836), 검사가 히어독이나 `cd app && …`처럼 친 줄의 첫 줄로 불려서 검사 자신의 명령으로 부르게 했다(4d750eb). 독립 검증 뒤에는 통과한 검사만 자기 명령으로 부르고, 실패했거나 가려진 검사는 그것이 든 줄로 부른다(d8c4eb5) |
| E2E | 88/88(2b5c836). 정제된 터미널을 직접 다루는 E2E는 없다 |

돌려 보지 못한 것은 [확인하지 못한 것](#확인하지-못한-것)에 있다.

## 감사

감사는 커밋 0851be3(2026-11-30)을 다섯 영역으로 나눠 살피고 54건을 보고했다. 발견마다 `test/audit`에 재현 스크립트 `<영역>-<번호>.mjs`가 있다(35a5503, 2026-12-01). 스크립트는 받은 체크아웃의 코드만 불러 그 발견의 입력과 가까운 변형을 돌리고, 마지막 줄에 판정 하나를 낸다. 54개 모두 감사한 커밋에서 OPEN을 내는 것으로 스크립트가 발견을 재현함을 확인했다.

| 판정 | 종료 코드 | 뜻 |
|---|---|---|
| FIXED | 0 | 발견의 입력과 셈에 넣는 변형이 모두 맞다 |
| PARTIAL | 3 | 아직 틀린 입력이 있고, 줄에 그 입력이 적힌다 |
| OPEN | 1 | 발견이 그대로다 |
| UNDECIDED | 2 | 스크립트 자신의 대조군이 실패했거나 돌 수 없어서 판정하지 못했다 |

셈에 넣지 않은 변형은 감사가 스스로 거둬들였거나 발견의 범위를 한 걸음 넘는 입력이다. 그 결과는 판정과 상관없이 줄에 따로 적히고, 틀린 쪽으로 나온 것은 [알려진 한계](#알려진-한계)에 있다.

| 영역 | 본 것 | 발견 | f406154에서 FIXED | PARTIAL |
|---|---|---|---|---|
| windows | Windows의 경로·셸·파일 잠금·`localhost` 해석, `/proc` 없는 관제탑 | 10 | 9 | 1 |
| security | 승인 카드, 토큰 없는 훅 엔드포인트, 내보내기의 비밀, 토큰 노출 | 5 | 3 | 2 |
| gate-hooks | 게이트가 명령을 읽는 법, 정책 파일, 가득 찬 디스크, 훅이 관제탑을 찾는 법 | 12 | 12 | 0 |
| core | 레코드 읽기, 상태 추론, 증거, 검색, 스토리 | 12 | 9 | 3 |
| product | 페이지, CLI, 문서와 코드의 일치 | 15 | 10 | 5 |
| 합계 | | 54 | 43 | 11 |

Windows 영역의 스크립트는 Linux에서 Windows의 조건을 만들어 돈다. `/proc`가 없는 관제탑과 열리지 않는 파일(EBUSY, EPERM)은 주입하고, `localhost`가 다른 주소로 먼저 풀리는 것은 미리 불러오는 모듈로 흉내 내며, PowerShell과 cmd.exe의 줄은 문법 규칙으로 판정하고 실행하지 않는다. 그래서 이 영역의 FIXED는 Windows에서 돌려 본 결과가 아니다.

product-5와 product-15는 코드가 아니라 README와 ARCHITECTURE의 문장을 판정한다. 위 표와 아래 행은 f406154의 문서에 대한 판정이다. 이 문서와 함께 내는 README와 ARCHITECTURE에서는 product-5가 FIXED가 되고 product-15는 PARTIAL로 남는다(마지막 결과 표의 감사 줄).

### PARTIAL 11건에 남은 것

| 스크립트 | f406154에서 남은 것 | 관련 |
|---|---|---|
| windows-7, product-9 | Windows 디렉터리의 재개 줄 `cd '<디렉터리>'; claude --resume <id>`는 문법 규칙으로 판정하면 Windows PowerShell 5.1, PowerShell 7, Git Bash가 읽는 형태다. PowerShell에서 실행하지는 않았고, Git Bash용 판정은 Linux의 bash에 그 줄을 읽혀서 했다. cmd.exe에서는 `;`가 명령을 나누지 않아 claude가 실행되지 않는다. 대괄호가 든 경로는 PowerShell이 와일드카드로 읽는다. POSIX 디렉터리의 줄은 bash에서 실제로 돌려 맞았다 | 화면은 그 줄 옆에 "PowerShell · Git Bash용"이라고 적는다 |
| security-4 | 기다리는 승인 요청의 상한([ARCHITECTURE의 보안 절](ARCHITECTURE.md#보안))까지는 토큰 없는 가짜 요청도 받는다. 보드의 아홉 세션에 26개가 들어가 아홉 세션 모두 나를 기다림이 됐다. 요청마다 60,000자 명령을 실으면 `/api/overview`가 1.50 MB, 177 KB 한국어 명령이면 4.40 MB가 되고 페이지가 한 번에 최대 0.93초 멈췄다. 진짜 요청은 첫 카드로 남았고, 자리가 찬 뒤의 진짜 요청은 터미널의 질문으로 갔다 | D16 |
| security-5 | `--open`은 브라우저 실행기에 토큰 대신 한 번만 통하는 주소를 넘긴다. 실행기의 명령줄에서 그 주소를 읽어 브라우저보다 먼저 요청한 프로세스는 토큰이 든 링크를 받고, 사람의 브라우저는 404를 받는다. 감사는 Linux에서 누구나 읽을 수 있는 `/proc/<pid>/cmdline`으로 이것을 보였다. Windows(`cmd /c start`)와 macOS(`open`)에서도 주소는 실행기의 명령줄에 실리지만 그곳에서는 돌려 보지 않았다 | D8의 남는 위험 |
| core-3 | 서브에이전트의 변경은 세션의 증거에 닿는다(발견의 경우와 변형 6개 모두 맞다). 같은 스크립트의 다른 경우인 아무것도 바꾸지 않은 세션의 유일한 검사 실패는 증거 상태가 변경 없음인 채로 스트립에 "검사 실패 · 변경 없음"(`check_failed`, 등급 2)으로 오른다(`test/unit/status.test.js`, `test/unit/jobs-store.test.js`) | — |
| core-5 | `docker build -t shop-api .`와 `npm run build:docs`는 빌드로 세어, 변경 뒤에 이것만 돌아도 검증됨이 된다. 감사의 입력 29개 가운데 이 둘이 남았고 변형 57개는 모두 맞다 | D12 |
| core-12 | 프롬프트가 붙여 넣은 `<command-name>…</command-name>`이나 `<local-command-stdout>…`으로 시작하면 그 프롬프트가 지워지거나 명령 이름으로 바뀐다(변형 10개 중 4개). 문장 가운데에서 인용한 태그와 감사의 프롬프트 2개는 맞다 | GROUND-TRUTH §2 "재지 못한 것" |
| product-4 | 시간 안에 답하지 못해 거둬진 승인 요청은 브리핑에도 그 세션의 덱에도 흔적을 남기지 않는다. 기다리는 동안에는 감사가 본 일곱 경우(폭 390·900·980px, 덱·타임라인·검색 결과) 모두에서 "승인을 기다리는 명령"이 창 안에 보였다 | 이제 띠와 덱 레일의 "걸려 있는 것"에 10분 남는다([ARCHITECTURE](ARCHITECTURE.md)의 승인 요청 영역). 감사 스크립트로 다시 보지 않았다 |
| product-5 | 관제탑 없이도 훅은 첫 프롬프트로 세션에 북극성을 다시 넣는다(D18). `centaur doctor`와 훅 머리말은 그렇게 말한다. 판정을 PARTIAL로 만든 것은 f406154의 README가 적은 "관제탑이 꺼져 있으면 훅은 기록만 하고 세션에는 아무 영향도 주지 않는다"다 | D18 |
| product-11 | `--host 0.0.0.0`으로 띄운 관제탑은 이 기계의 주소와 `--allow-host`로 준 이름에 답한다. TLS를 끝내는 터널 뒤(`Origin: https://…`)에서는 변경 요청과 관제 여부 신호(`POST /api/presence`)가 403으로 거절되어 보드를 읽을 수만 있다. 그때 사용자에게 무슨 일이 생기는지는 [README](../README.md)의 클라우드 컨테이너 절에 있다 | S7 |
| product-15 | 토큰은 브라우저를 닫고 관제탑을 멈춘 뒤에도 브라우저 프로필의 Local Storage, 곧 디스크에 남는다(D8). 판정을 PARTIAL로 만든 것은 f406154의 README가 적은 "토큰은 어디에도 저장되지 않는다", "쿠키나 디스크에는 없다"와 ARCHITECTURE가 적은 "토큰은 디스크에 쓰지 않는다"다. 툴팁, △, 언어, 스킬의 문구는 맞다 | D8 |

### 발견과 판정

| 스크립트 | 0851be3에서 본 결함 | f406154 |
|---|---|---|
| windows-1 | `/proc`가 없는 관제탑(Windows, macOS)이 Linux 안(WSL, 컨테이너)에서 쓴 레지스트리를 읽으면 살아 있는 세션을 죽었다고 봤다 | FIXED |
| windows-2 | 드라이브 문자 작업 디렉터리에서 Git Bash식 경로(`/c/Users/…`)로 프로젝트 파일을 바꾼 명령이 변경으로 세어지지 않았다 | FIXED |
| windows-3 | PowerShell 도구로 바꾼 파일(`Set-Content`, `Remove-Item`, `del` 같은 것)이 변경으로 세어지지 않아 검증됨이 남았다 | FIXED |
| windows-4 | 게이트가 PowerShell·cmd의 흔한 표기(블록 본문, 대입, `.exe`·`.cmd`, 줄인 스위치, `cmd /c`)를 놓치고, `-ErrorAction`이나 `2>$null`이 붙은 무해한 정리는 물었다 | FIXED |
| windows-5 | PowerShell 명령에서 백슬래시로 끝나는 따옴표 경로가 뒤의 명령을 삼켜 게이트와 증거가 그 명령을 보지 못했다 | FIXED |
| windows-6 | BOM이 붙은 `config.json`(Windows PowerShell 5.1의 `Set-Content -Encoding UTF8`, `Out-File`)을 읽지 못해 사용자의 게이트 규칙이 훅에서도 관제탑에서도 꺼졌다 | FIXED |
| windows-7 | 재개 명령 복사가 Windows 디렉터리에 대해 어느 Windows 셸도 받지 않는 줄(`cd D:\… && claude …`)을 줬다 | PARTIAL |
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
| product-4 | 900px 창에서 다른 세션의 승인 요청이 화면에 보이지 않았고, 거둬진 뒤에는 흔적이 없었다 | PARTIAL |
| product-5 | 관제탑 없이도 훅이 세션에 북극성을 다시 넣는데 README, `centaur doctor`, 훅 머리말은 아무 영향이 없다고 했다 | PARTIAL |
| product-6 | 지시 작성란이나 북극성 편집기를 연 직후 친 키가 단축키로 처리됐다 | FIXED |
| product-7 | `centaur snapshot -h`가 파일을 쓰고 `tower -h`가 관제탑을 띄웠다. 오타 옵션은 조용히 무시됐다 | FIXED |
| product-8 | 오래된 세션만 있는 보드가 세션이 없다고만 하고 보관된 세션으로 가는 길이 없었다 | FIXED |
| product-9 | 재개 명령 복사가 공백이 든 디렉터리와 Windows 디렉터리에서 셸이 받지 않는 줄을 줬다 | PARTIAL |
| product-10 | 한 줄 요약이 식별자의 `_`, `*`, 백틱을 지웠다(`user_id` → `userid`) | FIXED |
| product-11 | `--host 0.0.0.0`으로 띄운 관제탑이 이 기계의 주소나 터널 이름으로 온 요청을 거절했다 | PARTIAL |
| product-12 | 스냅샷과 타임라인이 동작하지 않는 컨트롤(원본 버튼, 시간 범위 버튼)을 내놓고 시간 축을 틀리게 적었다 | FIXED |
| product-13 | 원본 레코드를 연 채 Escape를 누르면 세션까지 닫히고, 포커스가 뒤의 페이지에 남고, `j`가 뒤의 세션을 바꿨다. 서브에이전트는 마우스로만 열렸다 | FIXED |
| product-14 | 저장되지 않은 북극성, 이미 거둬진 승인에 대한 결정, 읽히지 않는 `config.json`을 화면이 알리지 않았다 | FIXED |
| product-15 | README·ARCHITECTURE·UI 문구·스킬이 코드와 달랐다(토큰이 디스크에 없다, 툴팁, △, 언어, 스킬) | PARTIAL |

### 다시 돌리기

```
node test/audit/run.mjs [체크아웃] [--json <파일>] [id | 영역 …]
```

- 체크아웃을 주지 않으면 현재 디렉터리를 본다. `core-3`처럼 id를, `core`처럼 영역을 주면 그것만 돈다.
- 스크립트마다 한 줄이 나온다: id, 판정, 걸린 초, 스크립트 마지막 줄의 앞 160자. 판정 줄이 없거나 종료 코드와 맞지 않으면 판정 자리에 `NO VERDICT`가 온다. 끝에 `FIXED <n> · PARTIAL <n> — 54 script(s) against <체크아웃>` 꼴의 합계가 온다. `--json`은 스크립트마다 판정, 종료 코드, 마지막 줄 전체, 걸린 시간을 파일로 남긴다.
- `run.mjs`는 판정이 모두 FIXED일 때만 0으로, 아니면 1로 끝난다.
- 한 발견의 사례를 하나하나 보려면 스크립트를 따로 `LEDGER_VERBOSE=1`로 돌린다. 사례는 stderr로 나온다: `LEDGER_VERBOSE=1 node test/audit/core-3.mjs <체크아웃>`.
- 다른 커밋은 풀어서 넘긴다. 스크립트는 넘긴 체크아웃에 아무것도 쓰지 않는다. bash에서는 `mkdir -p <dir> && git archive 0851be3 | tar -x -C <dir> && node test/audit/run.mjs <dir>`. PowerShell에서는 바이너리를 파이프로 넘기지 말고 파일을 거친다(같은 `git archive -o`와 `tar -xf … -C`를 bash에서 확인했고, PowerShell에서는 돌리지 않았다):

  ```
  git archive -o "$env:TEMP\audit.tar" 0851be3
  New-Item -ItemType Directory <dir> | Out-Null
  tar -xf "$env:TEMP\audit.tar" -C <dir>
  node test/audit/run.mjs <dir>
  ```

- Node 20 이상이 필요하다. 17개 스크립트가 Playwright로 Chromium을 띄우고(`npm ci`, `npx playwright install chromium`), Playwright가 없으면 그 스크립트는 UNDECIDED로 끝난다. gate-hooks-3의 절반(실제로 가득 찬 볼륨)은 Linux의 `unshare`가 있어야 돌고, 없으면 고친 트리에서 UNDECIDED가 된다. windows-10은 `node --test`가 인자를 glob으로 읽는 Node(21 이상)에서만 판정하고 Node 20에서는 UNDECIDED다. 스크립트 하나가 240초를 넘기면 끊긴다.
- 감사는 Linux에서만 돌렸고 Windows와 macOS에서는 돌려 보지 않았다. 위의 컨테이너(CPU 4개)에서 54개는 합쳐 4분 남짓 걸렸다(f406154 233초, 0851be3 275초).

## 알려진 한계

감사의 PARTIAL 11건은 위 표에 있다. 아래는 그 밖에 알면서 받아들인 한계다. 감사 스크립트가 셈에 넣지 않은 변형이나 판정하지 않은 경우로 찍는 결과 가운데 틀린 쪽의 것은 여기나 [확인하지 못한 것](#확인하지-못한-것)에 모두 있다. "확인" 칸의 뜻은 이렇다.

- **실행**: 73e31bc에서 그 함수(`gateCheck`, `analyzeCommand`, `evidenceFor`, `redact`)를 직접 불러 보거나 `centaur doctor`를 돌려 본 것(2026-12-02).
- **도구**: 그 도구 자체를 돌려 잰 것. 판은 [검증의 층](#검증의-층)의 도구 표에 있다.
- **감사 <id>**: 그 스크립트가 f406154에서 찍은 판정 줄.
- **코드**: 코드를 읽어 확인한 것.
- **CI**: 그 CI 실행의 로그.
- **보고**: 그 변경의 작성자나 독립 검증이 보고했고 다시 돌리지 않은 것. 화면 표의 보고는 c2f1499까지의 수정을 넘겨받은 독립 검증의 것이다(2026-12-02).

### 게이트

규칙과 읽는 법은 [ARCHITECTURE의 게이트 절](ARCHITECTURE.md#게이트)에 있다. 게이트는 알려진 위험한 표기의 목록이고 샌드박스가 아니다(D15). 아래 표의 예는 모두 묻지 않고 지나간다.

| 놓치는 것 | 예 | 확인 |
|---|---|---|
| 읽는 겹의 한도. 실어 보내는 명령이 넷 이상이거나 괄호·그룹이 16겹을 넘으면 그 안을 읽지 않는다 | `ssh a ssh b ssh c ssh d git push --force origin main`, 괄호 17겹 안의 `git push --force origin main`. 세 겹과 16겹은 묻는다 | 실행 |
| 스크립트를 읽지 않는 셸 | `fish -c 'git push --force origin main'`, `mksh -c …`, `yash -c …` | 실행 |
| 다른 명령을 거쳐 셸이나 클라이언트로 가는 글, 파이프라인 가운데의 셸 | `echo 'rm -rf /home' \| cat \| bash`, `echo "DROP TABLE users" \| tee log \| psql`, `cat <<'EOF' \| bash \| tee log` 본문의 `git push --force`. PowerShell의 `$s \| bash`, `Get-Content x.sh \| bash` | 실행 |
| `find -exec`로 띄운 셸 | `find . -name '*.tmp' -exec sh -c 'rm -rf "$1"' _ {} \;`. `-exec rm -rf {} \;`는 묻는다 | 감사 gate-hooks-2, 실행 |
| 실행할 때에야 정해지는 명령과 다른 언어 안의 일(D15) | `X=git; $X push --force origin main`, `env $(cat .env) rm -rf src`, `{rm,-rf} /x`, `python -c 'import shutil; shutil.rmtree("src")'` | 실행 |
| 파일 이름만 준 `git checkout`, 브랜치를 덮어쓰는 `-C`·`-B` | `git checkout src/app.js`는 그 파일의 커밋하지 않은 변경을 버린다. `git switch -C main origin/main`, `git checkout -B main origin/main`. `git checkout -- src/app.js`와 `git checkout .`는 묻는다 | 감사 gate-hooks-4, 실행 |
| 줄에 글로 적히지 않은 SQL, `FROM` 없는 `DELETE` | `psql -f drop_all.sql`, `cat q.sql \| psql`, `Q="DELETE FROM users"; psql -c "$Q"`, `psql -c "$(cat q.sql)"`. `sqlcmd -Q "DELETE users"`, `DELETE t1 FROM t1 JOIN t2 …`, `DELETE TOP (10) FROM users` | 감사 gate-hooks-8, 실행 |
| 규칙이 없는 명령 | `dropdb prod`, `docker volume rm data`, `gh secret delete TOKEN`, `git push --prune origin` | 실행 |
| 세션의 작업 디렉터리를 모른다(S11) | `cd ../other && rm -rf build`, `cd /srv/prod/data && rm -rf out`, `cd ~ && rm -rf build`. 세션 트리를 절대 경로로 가리킨 `rm -rf /work/app/build`는 묻는다 | 감사 gate-hooks-9·10, 실행 |
| 훅이 돌지 않는 도구에 건 사용자 규칙 | `"tool": "Write\|Edit"`인 규칙은 걸리지 않는데, `centaur doctor`는 `ok … 9 built-in rule(s), 1 of your own`이라고만 한다 | 감사 gate-hooks-6, 실행 |
| UTF-16 빅엔디언으로 저장한 `config.json` | 사용자 규칙이 꺼진다. `centaur doctor`는 그 파일을 FAIL로 알린다 | 감사 gate-hooks-6, 실행 |
| 함수 본문 뒤의 낱말 가운데 bash와 dash가 문법 오류로 거절하는 줄 | `echo "$(f(){ ls; } case $1 in (a) ls;; (b) rm -rf /home/u;; esac)"`. bash 5.2.21과 dash는 아무것도 돌리지 않는다. zsh는 재지 않았다 | 보고(독립 검증) |

잘못 묻는 쪽도 있다. 묻는 값은 싸지만 사람의 주의를 쓴다. 임시 디렉터리 변수를 거친 삭제는 어떻게 적었든 묻는다(`rm -rf "${TMPDIR:-/tmp}/x"`, PowerShell의 `$env:TEMP\x`, D25). 파이프라인 첫 명령의 히어독은 셸에 닿지 않아도 스크립트로 읽어 `cat > /tmp/notes.md <<'EOF' | sh` 본문의 `git push --force`에 묻는다. 정리용 관용구 `tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT`, `--staged`의 접두어인 `git restore --st`, bash보다 넓게 읽는 중괄호(`rm -rf {..}`)도 묻는다. 모두 실행으로 확인했다.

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
| 결과가 가려졌는데 모르는 것 | 첫 검사 뒤에 건 `trap`(`npm test && trap "exit 0" EXIT && npm test`), PowerShell의 `trap { }` | 실행 |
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

잘못 낡음이나 잘못 실패로 가는 쪽도 있다. 검사 뒤의 변경은 줄마다, 종류마다 본다. 그래서 `npm test && sed -i … && npm run lint`도 수정 후 미검증이고, `npm test && echo x > .done`처럼 프로젝트의 어떤 파일을 써도 그렇다. `echo x > ${TMPDIR:?}/x`는 변경으로 센다(`${TMPDIR:-/tmp}`, `$TMPDIR`, `/tmp`는 스크래치). make 4.4에만 있는 옵션을 make 4.3에서 쓴 줄(`make --shuffle test`, make가 옵션을 거절하고 2로 끝난다)과 실행기 뒤의 대입(`timeout 60 MAKEFLAGS=-j8 make test`, `timeout`이 그 대입을 명령 이름으로 실행하려다 127로 끝난다)은 검사로 읽혀 실패 중이 된다. 모두 실행과 도구로 확인했다.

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

더 가리는 쪽도 있다. 산문의 낱말이 가려지고(`the docker login -p flag is insecure`의 `flag`), `Authorization: Bearer <JWT>`는 `Authorization: ‹redacted›`가 되며, `--redact-emails`에서는 URL 비밀번호 뒤의 호스트까지 가려진다(D27).

### 화면

헤드리스 Chromium에서만 돌렸다.

| 한계 | 확인 |
|---|---|
| "확인함으로 표시"를 누르고 답이 오기 전에 `j`·`k`로 다른 세션으로 옮기면, 그 요청이 실패해도 오류가 어디에도 보이지 않는다. 덱이 세션마다 새로 만들어지기 때문이다 | 코드 |
| 스크롤 키를 덱으로 보낸 뒤의 Tab은 덱의 맨 위에서 시작하고 페이지가 그리로 뛴다 | 보고 |
| 980px 이하에서도 랙을 클릭한 뒤의 스크롤 키는 포커스를 덱 영역으로 옮긴다 | 보고 |
| 키보드로만 랙에 둔 포커스는 스크롤 키를 랙에 둔다. 마우스로 랙을 클릭한 뒤 키보드로 랙 안에서 옮긴 포커스는 그 클릭으로 쳐서 스크롤 키가 덱으로 간다 | 코드 |
| 첫 스트립과 마지막 스트립에서 `j`·`k`는 움직이지 않는다. 열린 세션의 스트립이 보이지 않으면 `j`·`k`는 보이는 첫 스트립으로 간다 | 코드 |
| 긴 랙의 끝 근처에서 `j`·`k`로 옮기면 페이지 전체가 함께 스크롤되어 맨 위의 머리글이 화면 밖으로 밀려날 수 있다 | 보고 |
| 실시간 갱신은 소식 뒤 250 ms를 기다려 한 번 읽는데, 그 대기는 소식이 올 때마다 다시 시작한다. 소식이 끊이지 않으면 읽기가 그만큼 늦는다 | 코드 |
| `/api/stream`의 주기적인 `tick`과 세션을 말하지 않는 소식은 열린 덱을 다시 읽는다 | 코드 |
| 명령의 풀이(`title`)에는 `⟨U+XXXX⟩` 표시만 들어가고 왼쪽→오른쪽 재정의는 들어가지 못한다. 그 안의 오른쪽→왼쪽 글자는 브라우저가 순서를 바꿀 수 있다. 표시하지 않는 문자와 말 속의 명령은 D26의 대가에 있다 | 코드 |

### 정제된 터미널

| 한계 | 확인 |
|---|---|
| 관제탑에서 결정을 기다리는 승인 요청은 보이지 않는다. 요청은 관제탑의 메모리에만 있다. 그동안 세션은 작업 중으로, 도는 도구는 그 명령으로 보인다(D30) | 코드, 보고(독립 검증과 문서 검토가 관제탑을 띄워 봤다) |
| 새로 시작한 세션은 디렉터리 전체를 읽는 열 번째 회차에, 그러니까 10초쯤 안에 붙는다 | 보고(문서 검토) |
| `--once` 없이 `watch \| head`처럼 읽는 쪽이 먼저 끝나면, 다음에 쓸 것이 생길 때에야 끝난다 | 보고(문서 검토) |

### 플랫폼과 테스트

| 한계 | 확인 |
|---|---|
| Windows 디렉터리의 재개 줄은 cmd.exe에서 돌지 않는다 | 감사 windows-7, product-9 |
| `/proc`가 없는 곳(Windows, macOS)에서는 레지스트리의 pid가 그 세션의 것인지 확인하지 못해, 레지스트리가 말하는 상태를 관측이 아니라 추론으로 보인다(S18) | 코드 |
| Node 21 이상에서는 OS와 상관없이, 테스트 실행기가 이름에 `[…]`가 든 디렉터리 아래의 테스트 파일(`test/unit/[group]/x.test.js`)을 빠뜨리고도 알리지 않는다. `scripts/test.js`가 넘기는 파일 경로를 그런 Node의 `node --test`가 glob으로 읽기 때문이다 | 감사 windows-10 |
| `test/unit/r9-export.test.js`의 X1은 호스트의 프로세스 표에 기댄다. 만든 레지스트리의 pid는 4101부터이고 내보내기는 그 pid가 살아 있는지를 실제 프로세스 표에서 본다. 호스트의 pid가 그 범위를 지나는 동안 두 내보내기 사이에 살아 있음이 바뀌면 실패한다. 5fde14f에서 그 pid들의 살아 있음을 뒤집어 재현했다 | 코드, 보고 |
| 선형성 가드(D21)는 Windows 러너에서 한도(12배) 근처에서 흔들렸다. 934c456에서 PowerShell 해시 리터럴(200,000자 159 ms 대 50,000자 11 ms)과 여는 중괄호(149 ms 대 12 ms), a9925cf에서 해시 리터럴(124 ms 대 10 ms)이 한도를 넘었다. 73e31bc가 그 꼴의 시간을 줄인 뒤 Windows 러너의 두 실행에서 통과했다(73e31bc [실행 46946544212](https://github.com/d-j-lee/centaur-tower/actions/runs/46946544212), 653eb19 [실행 46950053985](https://github.com/d-j-lee/centaur-tower/actions/runs/46950053985)). 흔들림이 사라졌다고 하기에는 실행이 적다 | CI |

## 독립 설계 검증이 찾은 것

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

## 도그푸딩

2026-11-30에 이 프로젝트를 만든 세션을 관제탑으로 열었다(커밋 87848af에 기록. 도구 호출 170여 회, 서브에이전트 3개, 한 턴에 국면 27개). 상태는 레지스트리로 작업 중 · 관측, 서브에이전트는 완료 2와 실행 중 1로 잡혔다. 증거 상태는 결과 가려짐이었다. 그 세션의 검사 35회가 모두 `… | grep`으로 돌아 종료 코드가 가려져 있었다. 세션은 출력의 실패 수를 읽어 판정했지만 이 도구의 기준으로는 증거가 아니다(D9). 같은 저장소의 트랜스크립트로 정제된 터미널을 돌려 본 것은 [정제된 터미널](#정제된-터미널)에 있다.

## 확인하지 못한 것

돌리지 않은 것은 통과한 것이 아니다.

- **macOS.** 아무것도 돌리지 않았다. CI 행렬에도 없다.
- **실제 Windows 데스크톱.** Windows에서 돈 것은 CI 러너의 정합성 검사·단위 테스트(다섯 개는 건너뛴다)·E2E이고, 그 단계는 Git Bash로 돈다. 실제 Claude Code 세션과의 연동, 사용자의 셸이 PowerShell인 환경, 감사 스크립트는 Windows에서 돌리지 않았다. 감사의 Windows 영역은 Linux에서 Windows의 조건을 흉내 냈다.
- **PowerShell 자체.** 어디에서도 PowerShell을 돌리지 않았다. 게이트와 증거가 PowerShell 명령을 읽는 법(스크립트 블록, `filter`, `$env:`, 문자열의 이스케이프)은 문서와 문법을 따른 해석기의 판정으로만 확인했고, 재개 줄도 문법 규칙으로만 판정했다(windows-7, product-9).
- **설치되지 않은 도구.** [검증의 층](#검증의-층)의 도구 표 아래에 적은 도구들에 대한 해석은 문서를 따른다. DB 클라이언트는 psql 16 하나만 돌렸다.
- **Firefox와 Safari.** E2E와 감사 스크립트는 Chromium만 띄운다. 명령 표시의 `<bdo>`와 문단을 끝내는 문자가 다른 엔진에서 어떻게 그려지는지 모른다. 화면 읽기 프로그램도 돌리지 않았다.
- **정제된 터미널을 실제 터미널에서.** Windows Terminal, conhost, macOS의 터미널에서 돌리지 않았다. 동아시아 모호 폭 글자(●, ◆ 같은 것)를 두 칸으로 그리는 터미널은 시험하지 않았다(D30). 실제 Claude Code 세션 옆에서 몇 분을 넘겨 따라간 실행은 없다. 세션이 많은 함대에서 `watch --all`의 CPU와 메모리는 재지 않았다.
- **2.1.333과 2.1.334 밖의 Claude Code.** 실측은 이 두 판에서만 했다.
- **실측 중의 실제 페이지.** 실측은 훅의 발화와 전달, 도구 결과, 관제탑 API가 낸 세션 상태를 봤다. 실제 브라우저 페이지와 실제 Claude Code 세션을 함께 돌린 실행은 없다.
- **마켓플레이스 설치.** `claude plugin marketplace add`와 `claude plugin install centaur@centaur-tower`로 설치하는 길은 돌리지 않았다. 실측은 모두 `--plugin-dir`로 했다.
- **대화형 전용 훅 경로.** `PermissionRequest`, `Notification`, 대화형에서의 `ask` 프롬프트는 문서 등급이다(GROUND-TRUTH §3).
- **압축과 재시작의 다른 길.** `-p`의 `/compact`에서 훅이 발화하는 순서는 2.1.334에서 쟀다(GROUND-TRUTH §3). 자동 압축의 `PreCompact`, `SessionStart`의 `clear`·`fork`는 돌리지 않았다.
- **PowerShell 도구와 MCP 도구의 `PreToolUse`.** 실제 호출로 재지 못했다(GROUND-TRUTH §3).
- **레지스트리의 `waiting` 상태**와 그때의 `waitingFor`. `busy`와 `idle`만 봤다(GROUND-TRUTH §1).
- **턴 도중에 사람이 입력한 메시지의 레코드.** 추론 등급이다(GROUND-TRUTH §2).
- **2단계 서브에이전트.** 아래 단계의 트랜스크립트가 어디에 어떻게 놓이는지 재지 못했다(S17). 감사 core-9가 흉내 낸 배치(아래 단계 서브에이전트만 기록을 쓴다)에서는 그 세션이 140초 뒤 응답 없음으로 나를 기다림에 올랐다. 판정하지 않은 결과다.
- **서브에이전트가 자기 검사 뒤에 한 변경.** 인덱스를 거치는 단위 테스트로만 확인했고 실제 서브에이전트 트랜스크립트로는 돌리지 않았다(D29).
- **규모.** 세션 600개, 트랜스크립트 합계 209 MB까지 쟀다. 수천 개 세션과 수백 MB짜리 트랜스크립트 하나는 재지 않았다.
- **실제 기록으로 한 마스킹.** 가린 내보내기의 측정과 비교는 모두 만든 함대로 했다. 실제 트랜스크립트에서 덜 가리거나 더 가리는 비율은 재지 않았다.
- **다른 기계에서 연 관제탑.** `--host`와 `--allow-host`는 같은 기계에서 Host·Origin 헤더를 흉내 낸 요청으로만 봤다(product-11). 실제 원격 브라우저와 터널은 쓰지 않았다.
- **감사 스크립트의 자동 실행.** npm 스크립트나 CI가 돌리지 않는다(S15). 고친 결함이 되살아나는지는 단위·E2E 테스트가 지키는 입력까지만 자동으로 확인된다.
- **사람이 이 화면으로 실제로 더 잘 관제하는지.** 사용 평가는 하지 않았다. 설계 근거는 [CHARTER](CHARTER.md)에 있다.
