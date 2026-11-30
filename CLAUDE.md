# Centaur Tower — 작업 지침

Claude Code 세션을 사람이 관제하기 위한 로컬 도구와 플러그인. 무엇을 왜 만드는지는 [docs/CHARTER.md](docs/CHARTER.md), 구조는 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## 명령

```bash
npm run check        # 구문 · 매니페스트 · UI 문자열 · 문서 링크 · 단위 테스트. 커밋 전에 통과해야 한다
npm test             # 단위 테스트만
npm run e2e          # 실제 서버 + Chromium (playwright 필요)
node bin/centaur.js demo      # 가짜 함대로 관제탑 실행
node bin/centaur.js doctor    # 설치 상태와 포맷 드리프트
```

검사 명령은 파이프 없이 돌린다. `npm test | tail`의 종료 코드는 `tail`의 것이다.

## 지켜야 하는 것

1. **런타임 의존성 0, 빌드 단계 없음.** `package.json`에 `dependencies`를 추가하지 않는다. UI는 `web/js`의 ES 모듈 그대로다. (D1)
2. **원시 트랜스크립트 필드는 `src/core/normalize.js`에서만 읽는다.** 다른 모듈은 정규 레코드만 본다. (D3)
3. **`src/core`는 입출력을 하지 않는다.** 파일·네트워크·시계는 `src/store`, `src/server`, `src/hooks`의 일이다. 시계는 주입받는다.
4. **훅은 세션을 망가뜨리지 않는다.** `src/hooks/hook.js`는 예외를 밖으로 내보내지 않고 항상 0으로 끝난다. 유일한 예외는 게이트가 규칙에 걸린 뒤의 오류이며, 그때는 `ask`를 낸다.
5. **사람이 남긴 것의 권위는 데스크다.** 훅이 상태 디렉터리의 파일을 읽어 지시·승인으로 취급하게 만들지 않는다. (D6)
6. **게이트는 권한을 늘리지 않는다.** 기본 동작에서 `permissionDecision: "allow"`를 내지 않는다. (D7)
7. **텔레메트리에 프롬프트·명령 본문을 넣지 않는다.** 길이와 해시까지만.
8. **UI는 문자열을 HTML로 넣지 않는다.** `dangerouslySetInnerHTML`·`innerHTML` 금지. 트랜스크립트 내용은 신뢰할 수 없는 입력이다.
9. **UI 모듈의 import/export는 번들러가 아는 형태만.** `import { a } from './x.js';`, `export function`/`const`/`class`. 기본 내보내기와 `export { }`는 쓰지 않는다. (D10)
10. **UI 문자열은 `web/js/i18n.js`에 한국어와 영어를 같이 넣는다.**

## 바꿀 때의 순서

- **Claude Code의 포맷이 달라 보이면**: 실제 레코드를 확인 → [docs/GROUND-TRUTH.md](docs/GROUND-TRUTH.md)에 등급과 함께 적기 → `test/unit/measured.test.js`에 그 형태로 테스트 → `normalize.js` 수정 → `src/demo/fabricate.js`가 같은 형태를 내도록.
- **로직을 바꾸면**: 실패하는 테스트를 먼저 쓴다. 상태 추론·주의·증거·게이트 규칙은 표 형태의 테스트가 이미 있으니 줄을 추가한다.
- **설계를 바꾸면**: [docs/DECISIONS.md](docs/DECISIONS.md)에 항목을 추가하거나 기존 항목에 "→ 대체"를 단다. 원칙에 닿으면 CHARTER도.
- **단계가 끝났다고 말하기 전에**: `agents/verifier.md`로 독립 검증을 돌린다. 결론이 아니라 산출물을 넘긴다. (D11)

## 문서

핵심 문서는 `README.md`와 `docs/`의 여섯 개다. 각각 한 가지 질문에 답한다.

| 문서 | 답하는 질문 |
|---|---|
| CHARTER | 왜 이렇게 만드나 |
| ARCHITECTURE | 어떻게 동작하나 |
| GROUND-TRUTH | Claude Code에 대해 무엇을 어떤 근거로 아나 |
| DECISIONS | 왜 다른 방법이 아니라 이 방법인가 |
| VERIFICATION | 무엇을 확인했고 무엇을 못 했나 |
| SEEDS | 다음에 무엇이 자랄 수 있나 |

작업 일지, 진행 상황, 임시 계획은 문서로 남기지 않는다. 문서는 지금의 사실만 담고, 사실이 바뀌면 덧붙이지 말고 고쳐 쓴다.
