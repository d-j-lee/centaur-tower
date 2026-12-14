# dj 재료

이 폴더의 `theme.css`와 `terminal/`의 터미널 재료, `web/cast/`의 세션 얼굴 키트는 관제탑이 만든 것이 아니다. 같은 저작자의 디자인 자원 저장소 dj-assets에서 `scripts/dj-sync.js`로 들여온 것이다. 관제탑이 직접 쓴 것은 이 README 하나다.

| 파일 | 무엇 | 출처 |
|---|---|---|
| `theme.css` | dj 모시 테마의 다리. 관제탑의 색 변수 26개(강조 자리 `--accent`·`--accent-ink` 포함, D98)에 모시 값을 넣고, 다른 것은 정하지 않는다. `web/index.html`이 `styles.css` 바로 다음 줄에 링크한다. 이 시트가 실리지 않으면 `styles.css`의 관제탑 색이 그대로 보인다 | dj-assets `dist/bridges/centaur-tower/mosi.css` |
| `SOURCE.json` | 들여온 커밋(전체 sha), 판, 테마, 얼굴 여부, 파일마다 sha256 | `scripts/dj-sync.js`가 쓴다 |
| `terminal/ansi.json` | 터미널 색 구성 넷(모시 · 쪽빛 × 밝음 · 어둠)의 16색과 바탕 · 글자 색. 관제탑은 README 터미널 그림을 `mosi.dark`(dj 모시 어둠)로 그릴 때 읽는다(`scripts/screenshots.js`) | dj-assets `dist/terminal/ansi.json` |
| `terminal/dj-assets.json` | Windows Terminal의 조각(fragment) 파일: 색 구성 넷. 관제탑은 쓰지 않고 `centaur doctor --integrations`가 복사할 자리와 명령을 알려 준다(Windows에서) | dj-assets `dist/terminal/windows-terminal/dj-assets.json` |
| `terminal/faces.json` | 캐릭터마다 한 줄 얼굴 글자. `centaur statusline --face`가 이 세션의 캐릭터(관제탑의 글랜스가 실음)로 고른다 | dj-assets `dist/terminal/faces.json` |
| `web/cast/cast.json` | 세션 얼굴 키트의 자료: 일의 갈래(`roles`), 갈래마다 캐릭터, 캐릭터마다 상태 다섯의 그림 경로. 보는 사람이 얼굴을 켰을 때만 페이지가 받는다(D83) | dj-assets `dist/public/cast.json` |
| `web/cast/cast.js` | 키트의 규칙: 세션의 이름 · 제목 · 북극성 · 브랜치 · 프로젝트와 세션이 자란 정도(바뀐 파일 · 에이전트 · 할 일의 수)에서 갈래를 읽는다(`classify`). 얼굴을 켰을 때만 페이지가 불러온다. 스냅샷 번들에는 들어가지 않는다 | dj-assets `dist/public/cast.js` |
| `web/cast/<캐릭터>/bust/*.png` | 캐릭터마다 상태 다섯의 정지 그림(정사각 192px). 관제탑은 이것만 들이고 쓴다(깜빡임과 미터 그림은 dj의 다른 폴더에 있어 들이지 않는다) | dj-assets `dist/public/<캐릭터>/bust/` |
| `web/cast/cast.css` · `web/cast/marks/*.png` · `web/cast/README.md` | 키트에 딸린 시트(움직임), 머리 위 표시, 키트 설명. 관제탑은 셋 다 쓰지 않고 키트를 통째로 두려고 들인다 | dj-assets `dist/public/` |

- **판**: dj-assets v0.7.1, 커밋 `54168b8`. 테마 모시, 얼굴도 들였다(`--faces`).
- **라이선스**: 관제탑과 dj-assets는 저작자가 같다. 그 저작자가 이 재료를 이 저장소의 MIT 라이선스([LICENSE](../../LICENSE)) 아래 제공한다.

## 갱신하는 법

```bash
node scripts/dj-sync.js <dj-assets 체크아웃> [--theme mosi|jjok] [--faces]
```

- dj-assets 체크아웃은 깨끗해야 한다. 커밋하지 않은 변경이 있으면 아무것도 쓰지 않고 거절한다. SOURCE.json이 적는 커밋이 들여온 내용과 같게 하려는 것이다.
- 터미널 재료 셋(`terminal/`)은 테마와 `--faces`와 상관없이 늘 들인다. 체크아웃에 하나라도 없으면 아무것도 쓰지 않는다.
- `--theme jjok`은 쪽빛 다리를 들인다. `--faces`는 세션 얼굴 키트(`cast.js` · `cast.css` · `cast.json` · `README.md`, 캐릭터마다 `bust/` 그림, `marks/` 그림)를 `web/cast/`로 들인다. 목록에 없는 `web/cast/` · `web/dj/` 파일은 지운다(이 README와 SOURCE.json은 둔다). `--faces` 없이 돌리면 `web/cast/`가 비워진다.
- 다리가 관제탑의 루트 세 블록(밝음, 시스템 어둠, 고른 어둠) 밖에서 무엇을 정하거나 그 안에서 색 변수 말고 다른 속성을 정하면 들이지 않는다(그 블록 자신의 `color-scheme`은 된다).
- `web` 자체나 `web/dj/` · `web/cast/`, 그 아래에 심볼릭 링크가 있거나, dj-assets에서 들일 파일이 심볼릭 링크이면 들이지 않는다. 파일은 새로 쓴 뒤 이름을 바꿔 놓으므로 하드 링크로 이어진 바깥 파일을 고치지 않는다.
- 들인 뒤 이 README에서 판 · 커밋 · 테마 · 얼굴 여부를 적은 줄과 표의 다리 파일 이름을 고치고 `npm run check`를 돌린다. `test/unit/dj-vendor.test.js`가 파일과 SOURCE.json의 해시, 그리고 이 README가 적은 것을 SOURCE.json과 대조한다. `test/unit/l7-contrast.test.js`는 `styles.css` 위에 `theme.css`를 덧씌운 값도 관제탑의 대비 기준으로 잰다.

## 손으로 고치지 않는다

`theme.css`를 고치면 해시가 어긋나 `npm run check`가 실패한다. 색을 바꾸려면 dj-assets의 다리 원천(`src/bridges/centaur-tower.json`)을 고쳐 빌드하고 다시 들인다. `web/cast/`의 파일도 같다. 갈래 · 캐릭터 · 그림을 바꾸려면 dj-assets의 키트를 고쳐 빌드하고 `--faces`로 다시 들인다.

반대 방향도 있다. 관제탑 시트에 새 CSS 사용자 변수를 두거나 있던 것을 없애면 dj-assets의 `tower_check`(다리 대응표)가 어긋난다. `test/unit/css-vars.test.js`가 지금 이름 목록을 고정해 두었으니, 그 목록을 바꿀 때 dj-assets 다리도 함께 고친다.
