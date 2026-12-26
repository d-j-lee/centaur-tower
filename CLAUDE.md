# Centaur Tower — 작업 지침

Claude Code 세션을 사람이 관제하기 위한 로컬 도구와 플러그인. 무엇을 왜 만드는지는 [docs/CHARTER.md](docs/CHARTER.md), 구조는 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## 명령

```bash
npm run check        # 구문 · 매니페스트 · 훅 닫힘 · 프로젝트의 규칙 · UI 문자열 · 스타일시트 · 문서의 링크와 판 · 단위 테스트. 커밋 전에 통과해야 한다
npm test             # 단위 테스트만
npm run render       # watch·관제 터미널의 바이트를 헤드리스 터미널에 그려 읽는다 (npm ci 필요)
npm run e2e          # 실제 서버 + Chromium (playwright 필요)
node bin/centaur.js demo      # 가짜 함대로 관제탑 실행
node bin/centaur.js doctor    # 설치 상태와 포맷 드리프트
node test/measure/live-claude.mjs   # 실제 claude로 실측 시나리오. --yes 없이는 `claude --version`, `claude plugin validate`, 계획과 지출 상한만 내고 2로 끝난다. `--only if`는 훅 `if`의 탐침이고 기본 계획 밖이다. 돈이 들어 사람이 돌린다 (D60)
node test/measure/perf-kit.mjs      # 이 PC에서 node 시작 · 훅 · 상태 줄이 드는 시간(--tree <예전 판 폴더>로 견준다). --parse-debug <로그>…는 claude --debug-file 로그의 훅 시간, --sample <초>는 프로세스의 CPU · 메모리. claude를 띄우지 않고 임시 폴더만 쓴다. 사람이 돌린다 (D110, GUIDE의 느릴 때 재 보기)
node test/measure/compare-trees.mjs --base <예전 판 폴더> --head <새 판 폴더>   # 한 PC에서 두 판을 번갈아 재고, 줄마다 새 판이 느려진 정도가 한도와 잡음 안인지 말한다. claude를 띄우지 않고 임시 폴더만 쓴다. 다른 일이 없는 PC에서 사람이 돌린다
node test/measure/count-relations.mjs   # 이 PC의 세션이 실제로 얼마나 겹치는지 센다: 같은 폴더 · 파일 · 사용 한도, 승인과 지시의 그 뒤. 기록을 읽기만 하고 숫자만 찍는다. 사람이 돌린다 (GUIDE의 세션이 실제로 얼마나 겹치는지 세기)
```

검사 명령은 파이프 없이 돌린다. `npm test | tail`의 종료 코드는 `tail`의 것이다.

## 지켜야 하는 것

1. **런타임 의존성 0, 빌드 단계 없음.** `package.json`에 `dependencies`를 추가하지 않는다. UI는 `web/js`의 ES 모듈 그대로다. (D1)
2. **원시 트랜스크립트 필드는 `src/core/normalize.js`에서만 읽는다.** 다른 모듈은 정규 레코드만 본다. (D3)
3. **`src/core`는 입출력을 하지 않는다.** 파일·네트워크·시계는 `src/store`, `src/server`, `src/hooks` 같은 바깥 모듈의 일이다. 시계는 주입받는다.
4. **훅은 세션을 망가뜨리지 않는다.** `src/hooks/hook.js`는 예외를 밖으로 내보내지 않고 항상 0으로 끝난다. 오류가 나도 세션을 막거나 묻지 않는다. 예외는 관제탑이 떠 있을 때의 게이트 하나다: 규칙에 걸린 뒤의 오류에는 `ask`를 내고, 게이트의 규칙을 읽지 못하면 게이트가 보는 호출마다 `ask`를 낸다(D104). `handleHook` 밖으로 나온 예외는 상태 디렉터리의 `hook-errors.log`에 남고 doctor가 알려 준다. 안에서 잡은 예외는 기록되지 않는데, 둘은 예외다: 훅이 쓰는 곳에서 불러오는 모듈(`gate.js`, `answer.js` 같은 것)이 읽히지 않으면 안에서 잡아도 그 모듈의 이름과 함께 같은 파일에 남고, 세션의 `meta.json`을 쓰지 못한 실패도 남는다. 깨우기 대기자(`src/hooks/waiter.js`)만 다르게 끝난다: 깨울 때만 2로 끝나고(D93), 그 밖에는 0이며, 예외는 같은 `hook-errors.log`에 남는다.
5. **사람이 남긴 것의 권위는 데스크다.** 훅이 상태 디렉터리의 파일을 읽어 지시·승인으로 취급하게 만들지 않는다. (D6)
6. **게이트는 권한을 늘리지 않는다.** 기본 동작에서(`gate.approveGrants`와 `answer.*`가 꺼져 있을 때) 허용을 내지 않는다: `PreToolUse`의 `permissionDecision: "allow"`도, `PermissionRequest`의 `decision.behavior: "allow"`도. (D7, D91)
7. **텔레메트리에 프롬프트·명령 본문을 넣지 않는다.** 길이와 해시까지만.
8. **UI는 문자열을 HTML로 넣지 않는다.** `dangerouslySetInnerHTML`·`innerHTML` 금지. 트랜스크립트 내용은 신뢰할 수 없는 입력이다.
9. **UI 모듈의 import/export는 스냅샷 번들러(`src/snapshot/bundle.js`)가 아는 형태만.** 한 줄로 쓴 `import { a } from './x.js';`, `export function`/`const`/`class`. 기본 내보내기와 `export { }`는 쓰지 않는다. (D10)
10. **UI 문자열은 `web/js/i18n.js`에 한국어와 영어를 같이 넣는다.** 화면에 보일 서버 거절은 `src/server/http.js`의 `HttpError`에 `{ code }`를 붙이고 문구를 `err.code.<code>`로 넣는다. 그 문구가 없으면 서버의 영어 문장이 그대로 나온다. 키나 CSS 클래스를 실행 중에 지으면(`` t(`ev.${state}`) ``) 그 접두어를 `scripts/string-use.js`의 `DYNAMIC_PREFIXES`나 `scripts/css-use.js`의 `CLASS_PREFIXES`에 더한다. 아니면 검사가 그 키를 쓰이지 않는다고 보고한다. 그때 키를 지우지 않는다.
11. **셸 명령줄 분석은 `src/core/shell.js`만 한다.** 어떤 검사가 돌았는지, 종료 코드가 가려졌는지, 프로젝트 파일을 바꾸는지는 `analyzeCommand`가 정하고, 게이트 규칙은 `splitCommand`가 나눈 단순 명령의 argv를 읽는다. 다른 모듈에서 명령 문자열을 다시 쪼개지 않는다. 경로가 스크래치(임시·캐시·`.claude`)인지는 `src/core/text.js`의 `isScratchPath` 하나가 정한다.

## 바꿀 때의 순서

- **Claude Code의 포맷이 달라 보이면**: 실제 레코드를 확인 → [docs/GROUND-TRUTH.md](docs/GROUND-TRUTH.md)에 등급과 함께 적기 → `test/unit/measured.test.js`에 그 형태로 테스트 → `normalize.js` 수정 → `src/demo/fabricate.js`가 같은 형태를 내도록.
- **로직을 바꾸면**: 실패하는 테스트를 먼저 쓴다. 명령줄 분석과 게이트 규칙은 `test/unit/shell.test.js`의 표에 줄을 추가하고, 상태 추론·주의·증거는 `test/helpers.js`의 `fake()`·`load()`로 세션을 만들어 쓴다. 긴 입력에서 느려지지 않는지는 밀리초를 단언하지 않고 같은 파일의 `growth()`로 증가율을 잰다. 절대 한도는 같은 코드라도 느린 CI 러너에서 실패한다. 동작이 바뀌면 [ARCHITECTURE](docs/ARCHITECTURE.md)에서 그 동작을 적은 절도 고쳐 쓴다.
- **정책 키를 더하면**: 먼저 [GUIDE](docs/GUIDE.md#정책)의 정책 예에 같은 일을 하는 키가 있는지 본다. 새 키는 `src/store/state.js`의 `DEFAULT_CONFIG`에 기본값을 두고, 형이 틀린 값은 `readPolicy`가 기본값으로 되돌리고 문제로 보고하게 한다(참·거짓 키는 `SWITCHES`, 범위가 있는 정수·수·낱말은 같은 파일의 `WHOLES`·`NUMBERS`·`CHOICES`에 넣으면 된다. 테스트는 `test/unit/policy.test.js`). 그러니 기본값은 조심스러운 쪽으로 둔다. `DEFAULT_CONFIG`에 없는 키는 doctor와 관제탑이 아무도 읽지 않는 키로 보고한다. GUIDE의 정책 예에도 넣는다.
- **설계를 바꾸면**: [docs/DECISIONS.md](docs/DECISIONS.md)에 항목을 추가하거나 기존 항목에 "→ 대체"를 단다. 원칙에 닿으면 CHARTER도.
- **판을 낼 때**: `package.json`(과 `package-lock.json`)과 `.claude-plugin/plugin.json`의 `version`을 함께 올리고(가지에서 먼저 올려도 된다), 판을 내는 커밋에서 `node scripts/hook-closure.js --record`로 훅 닫힘의 기록을 쓴다. 훅의 코드를 바꿨는데 마지막 출시의 판 그대로면 `npm run check`가 실패한다. 그때는 기록을 다시 쓰지 말고 판을 올린다(D62). 병합한 뒤에는 `main`의 그 병합 커밋에 `v<판>` 태그를 달고 같은 태그로 GitHub Release를 만든다. README와 GUIDE가 적은 받을 Release와 플러그인을 고정할 태그는 그 태그를 가리키고, `npm run check`의 문서 단계가 그 판이 `package.json`의 판인지 본다(`scripts/anchors.js`의 `versionPins`). 검사가 README와 GUIDE에서 읽는 것은 둘뿐이다. 하나는 이 저장소 주소에 든 판으로, 펜스 코드 안에서도 읽는다: `centaur-tower#v<판>`과 `centaur-tower@v<판>`(`.git` 뒤도), `centaur-tower/releases/tag/v<판>`(`download/`도), 그리고 `centaur-tower/` 뒤 일곱 마디 안에서 처음으로 마디 전체가 `v<x.y.z>`인 것(`archive/refs/tags/v<판>.zip`, `tree/v<판>`, `blob/v<판>/…`). 다른 하나는 URL과 링크 대상과 펜스 코드 밖의 글에 쓴 `v<x.y.z>`다. 펜스 코드는 CommonMark가 정하는 대로 연 글자와 같은 글자로, 연 것 이상의 길이로 닫히고, 닫히지 않으면 문서 끝까지 간다. 판을 올리면 그 검사가 이름 대는 줄을 같은 가지에서 고친다. 검사가 읽지 않는 것은 v 없이 쓴 판 번호(`이 판(0.5.1)`), 펜스 코드 속의 글(`git checkout v<판>`), 다른 저장소 주소의 판, 그리고 글에서 글자·숫자나 `_ . - / @ # = : \ + ~ % & ? $` 뒤에 붙여 쓴 `v<x.y.z>`(`태그:v0.5.1`, `--branch=v0.5.1`)다. README와 GUIDE에는 지금 판을 그렇게 적지 않는다. 다른 문서가 적은 판은 검사하지 않는다. `main`에 푸시하면 CI의 `ledger` 잡이 0.6.0부터의 판마다 태그를 보고, 지금 판이 아닌 판에 `v<판>` 태그가 없으면 실패한다(`scripts/release-ledger.js`, 알려진 빈칸과 경고는 D62). `main`에 올랐지만 내지 않은 판이면 태그를 달지 않고 그 스크립트의 `KNOWN_UNTAGGED`에 까닭과 함께 적는다.
- **단계가 끝났다고 말하기 전에**: `agents/verifier.md`로 독립 검증을 돌린다. 결론이 아니라 산출물을 넘기고, 변경이면 기준 커밋도 알려 준다. 검증자를 띄울 수 없으면 완료를 알릴 때 돌린 명령과 그 출력을 함께 내놓고, 독립 검증을 거치지 않았다고 적는다. (D11)

## 문서

핵심 문서는 `README.md`와 `docs/`의 일곱 개다. 각각 한 가지 질문에 답한다.

| 문서 | 답하는 질문 |
|---|---|
| README | 무엇이고 왜인가, 어떻게 시작하나 |
| GUIDE | 매일 어떻게 쓰나: 화면, 터미널, 개입, 정책, 명령 |
| CHARTER | 왜 이렇게 만드나, 어디로 가나 |
| ARCHITECTURE | 어떻게 동작하나 |
| GROUND-TRUTH | Claude Code에 대해 무엇을 어떤 근거로 아나 |
| DECISIONS | 왜 다른 방법이 아니라 이 방법인가 |
| VERIFICATION | 무엇을 확인했고 무엇을 못 했나 |
| SEEDS | 다음에 무엇이 자랄 수 있나 |

한 사실은 한 문서에만 적고 다른 문서는 그곳을 링크한다. 원칙(P)·결정(D)·씨앗(S) 번호와 GROUND-TRUTH의 절 번호는 코드 주석과 다른 문서가 인용하므로 다시 매기지 않는다.

작업 일지, 진행 상황, 임시 계획은 문서로 남기지 않는다. 문서는 지금의 사실만 담고, 사실이 바뀌면 덧붙이지 말고 고쳐 쓴다. 예외는 둘이다. DECISIONS는 결정을 지우지 않고 "→ 대체"와 "→ 보충"을 덧붙이는 기록이고, VERIFICATION의 근거 기록은 커밋과 날짜가 붙은 증거라 쌓인다. 그 위의 결과와 한계는 지금의 사실로 고쳐 쓴다.
