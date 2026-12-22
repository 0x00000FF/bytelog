# 테마와 에디터 플러그인 만들기

관리자 화면 **설정 › 테마·플러그인**에서 zip 패키지를 올려 설치합니다. 이 폴더에는 예제 두 개와 패키지를 만드는 스크립트가 있습니다.

- `paper-theme/`: 템플릿, 위젯, 변수를 모두 쓰는 테마
- `callout-plugin/`: 콜아웃 블록 하나를 더하는 플러그인

```sh
npm install
node pack.mjs paper-theme callout-plugin --sign        # dist/paper-1.0.0.zip, dist/callout-1.0.0.zip
node pack.mjs my-theme --sign --key private.asc        # 내 키로 서명
```

`pack.mjs`가 하는 일은 다음과 같습니다.
- `manifest.json`의 `files`에 모든 파일의 sha256을 채웁니다.
- `--sign`을 주면 `manifest.json`에 대한 분리 서명(`signature.asc`)과 공개 키(`publickey.asc`)를 넣습니다.
- `--key`가 없으면 실행할 때마다 새 키를 만들고, 비밀 키는 버립니다.

## 패키지 규칙 (공통)

**크기 제한**
- zip은 2 MiB까지, 파일은 32개까지 넣을 수 있습니다.
- 파일 하나는 압축을 풀어 1 MiB, 전체는 4 MiB까지입니다.

**파일 이름과 해시**
- 경로는 소문자·숫자·`._/-`만 씁니다.
- 확장자는 `.js .css .json .liquid .png .jpg .jpeg .webp .gif .svg .woff2 .txt .md`만 됩니다.
- `manifest.json`, `signature.asc`, `publickey.asc`를 뺀 모든 파일은 `files`에 sha256으로 적혀 있어야 합니다. 빠지거나 다르면 설치가 거부됩니다.

**manifest.json 공통 필드**

```json
{
  "bytelog": 1,
  "kind": "theme",
  "id": "paper",
  "name": "Paper",
  "version": "1.0.0",
  "description": "…",
  "author": { "name": "필수", "email": "선택", "url": "선택" },
  "homepage": "선택",
  "license": "선택"
}
```

- `kind`는 `theme` 또는 `plugin`입니다.
- `id`는 `^[a-z][a-z0-9-]{1,39}$` 형식이어야 합니다.
  - `bytelog`, `bytelog-…`, `bytedefault`, `external`, `t`, `ref`, `site`, `theme`, `layout`, `plugin`, `install`, `admin`, `api`, `h`, `b`는 예약돼 있어 쓸 수 없습니다.
  - 테마와 플러그인이 같은 id를 쓸 수 없고, 태그 이름이 다른 확장의 `<id>-`로 시작해도 설치가 거부됩니다.
- 같은 버전을 다른 내용으로 다시 올릴 수 없습니다. 내용을 바꾸면 버전을 올리세요.

**서명**

설치 화면은 패키지를 올리기 전에 다음을 보여 줍니다.
- 만든 사람(`author`)
- 서명한 사람과 키 지문
- ByteLog가 제공하지 않은 코드에 대한 주의

서명 상태와 설치 여부는 이렇습니다.

| 상태 | 뜻 | 설치 |
|---|---|---|
| 신뢰하는 키 | 관리자가 신뢰 목록에 넣은 키로 서명됨 | 됨 |
| 신뢰하지 않은 키 | 패키지에 든 공개 키로만 확인됨. 설치할 때 그 키를 신뢰할 수 있음 | 됨 |
| 키 없음 | 서명을 확인할 키를 찾지 못함 | 됨(경고) |
| 서명 없음 | 서명이 없음 | 됨(경고) |
| 올바르지 않음 | 서명이 깨졌거나, 키가 만료·폐기됐거나, 해시가 SHA-256보다 약하거나, 서브키에 서명 용도·역서명이 없음 | **거부** |

- 신뢰하지 않은 키에 적힌 이름은 "확인 안 됨"으로 표시됩니다. 판단 근거는 키 지문입니다.
- 켜져 있는 확장을 업데이트할 때 서명자가 바뀌거나(테마에) 스크립트가 새로 생기면 꺼진 채로 설치됩니다. 확인한 뒤 다시 켜세요.

## 테마

```json
{
  "style": "theme.css",
  "script": "widgets.js",
  "tokens": { "accent": { "light": "#2f5d50", "dark": "#8fc7b4" }, "radius": "4px" },
  "layout": { "header": "centered", "sidebar": "right", "list": "cards" },
  "variables": {
    "showExcerpt": { "type": "boolean", "default": true, "label": { "ko": "목록에 요약 보이기" } },
    "progress":    { "type": "color", "default": "#2f5d50", "dark": "#8fc7b4" },
    "footerText":  { "type": "text", "default": "" },
    "cardStyle":   { "type": "enum", "options": ["plain", "boxed"], "default": "plain" }
  }
}
```

**토큰**
- 색 토큰은 `bg surface text muted line accent accentSoft danger`이고, 라이트와 다크 값을 각각 줍니다.
- 길이 토큰은 `radius pageMax sidebar`입니다.
- 테마가 정하지 않은 토큰은 기본 테마 ByteDefault의 값을 씁니다.
- 관리자는 **꾸미기** 화면에서 모든 토큰을 바꿀 수 있습니다.

**레이아웃 슬롯**
- `header`: `bar` | `centered`
- `sidebar`: `right` | `left` | `none`
- `list`: `cards` | `compact`

선택한 값은 `<html data-layout-*>` 속성으로 붙습니다.

**변수**

| 타입 | 페이지에 들어가는 방식 |
|---|---|
| color | CSS 변수 `--t-<이름>`(`light-dark()` 쌍) |
| length | CSS 변수 `--t-<이름>` |
| text | CSS 문자열 `--t-<이름>` |
| enum, boolean | `<html data-t-<이름>>` 속성 |

- 이름은 케밥 표기로 바뀝니다. 예: `cardStyle` → `data-t-card-style`
- 템플릿에서는 `{{ theme.vars.이름 }}`으로 읽습니다.
- 모든 값은 서버와 페이지가 타입별로 다시 검사합니다. 색은 `#hex`, 길이는 숫자와 단위만 받습니다. CSS를 빠져나갈 수 없습니다.

**안정적인 훅**
- `theme.css`에서 기대도 되는 이름입니다.
  - 클래스: `.site-header` `.header-inner` `.layout` `.content` `.sidebar` `.entry-list` `.entry-card` `.entry-page` `.entry-title` `.meta` `.doc` `.site-footer`
  - 속성: `[data-layout-*]` `[data-t-*]` `[data-site-theme]`
  - 템플릿이 그린 지역에는 `.themed` 클래스가 붙습니다.

### 템플릿 (Liquid)

`templates/` 아래 파일이 지역을 대신 그립니다. 부분 템플릿은 `templates/partials/*.liquid`에 두고 `{% render "partials/이름", entry: entry %}`로 씁니다.

| 지역 | 컨텍스트 | 슬롯 (`*`는 빠지면 코어가 끝에 붙임) |
|---|---|---|
| `header` | `site{name,description,url}`, `locale` | `brand`, `search*`, `language*`, `theme*`, `nav*` |
| `footer` | `site`, `locale`, `year` | 없음 |
| `card` | `locale`, `entry` | `badges*`, `thumb`, `translated`, `category`, `tags`, `replies`, `author` |
| `entry` | `locale`, `entry` | `body*`, `actions*`, `badges*`(또는 `meta`), `translations*`, `title`, `tags`, `author`, `category` |

`entry`(목록과 글 공통, 글은 몇 가지가 더 있음)에 들어 있는 값입니다.

| 값 | 내용 |
|---|---|
| `id`, `url`, `title`, `lang`, `visibility` | 기본 정보 |
| `createdAt`, `createdAtText` | 작성 일시(ISO와 사이트 언어로 쓴 문자열) |
| `author{name,username,kind,url,avatarUrl}` | 작성자 |
| `category{name,url,ancestors}` | 카테고리 |
| `tags[{name,url}]` | 태그 |
| `excerpt`, `translated`, `replyCount`, `thumbnail` | 목록에만 |
| `updatedAt(Text)`, `edited`, `protected`, `translations` | 글에만 |

- 모든 값은 이 방문자에게 이미 보이는 것뿐입니다. 제목은 방문자 언어로 고른 값입니다.
- `{% slot "이름" %}`이 코어가 그리는 부분이 들어갈 자리입니다. 본문, 보호된 글, 권한별 버튼, 폼이 여기에 들어갑니다.
- 슬롯마다 한 번만 그려집니다.

**템플릿에 걸리는 제한**
- 파일 시스템을 읽을 수 없습니다. 테마 자신의 템플릿만 읽습니다.
- 객체의 프로토타입에 닿을 수 없습니다.
- `{{ }}` 출력은 모두 이스케이프됩니다.
- 없는 필터는 오류가 납니다.
- 파싱 크기, 렌더 시간(40ms), 메모리에 한도가 있습니다.
- `raw` 필터도 이스케이프합니다(이스케이프하지 않는 출력은 없습니다).
- 출력은 지역 하나에 64 KiB, 한 페이지의 템플릿 렌더링은 모두 합쳐 120ms·512 KiB까지입니다. 넘으면 나머지는 기본 화면으로 그려집니다.
- 비공개 글은 템플릿에 넘기지 않습니다. 그 카드와 글 화면은 기본 화면입니다.
- 관리자 화면과 로그인·가입 화면에는 테마(CSS, 템플릿, 위젯)가 적용되지 않습니다.
- 결과 HTML은 허용 목록을 통과한 것만 페이지에 들어갑니다.
  - `script`, `style`, `iframe`, `form`, `svg`, 이벤트 속성, 인라인 style, `javascript:` 링크, 다른 사이트 이미지는 빠집니다.
  - `data-` 속성은 `data-t-…`만, `id`는 `t-…`만 남습니다. 코어가 쓰는 속성과 id는 흉내 낼 수 없습니다.
  - 그림(`img src`)은 이 사이트의 그림 경로(`/api/files/…`, 글 썸네일, 링크 미리보기, 사이트 아이콘, `/api/extensions/theme/…`)만 됩니다.
  - 위젯 태그(`<테마id>-…`)는 테마에 `script`가 있을 때만 남습니다.
  - 사이트 안 링크는 페이지 이동 없이 열립니다.
  - `raw` 필터를 써도 같습니다.
- 템플릿이 실패하면 그 지역은 기본 화면으로 그려집니다.

### 위젯

- `script`의 ES 모듈이 `<테마id-…>` 태그의 custom element를 정의하면, 템플릿에서 그 태그를 쓸 수 있습니다.
- 모듈은 SRI 해시로 확인한 뒤 불러옵니다.
- 위젯은 shadow DOM 안에서만 그리세요. 서버가 그린 내용(light DOM)은 React가 관리합니다.

## 에디터 플러그인

```json
{
  "main": "main.js",
  "style": "style.css",
  "blocks": [{
    "name": "box",
    "label": { "ko": "콜아웃", "en": "Callout" },
    "view": "callout-box",
    "editor": "callout-box-editor",
    "schema": "schema.json",
    "initial": { "tone": "info", "text": "" }
  }]
}
```

**모듈과 요소**
- `main.js`(ES 모듈)는 블록마다 두 custom element를 정의합니다.
  - `view`: 글 화면용
  - `editor`: 에디터용
- 태그 이름은 `<플러그인id>-`로 시작해야 합니다.
- 코어는 그 요소를 블록의 shadow root 안에 넣고, `style.css`도 그 안에만 적용합니다.
- 사이트 색은 CSS 변수(`--accent`, `--line` 등)로 들어옵니다.

**코어가 요소에 넘겨주는 것**
- `el.data`: 블록 데이터. 실행 취소 등으로 바뀌면 다시 설정됩니다.
- `el.bytelog`: `{ apiVersion: 1, plugin, block, locale, colorScheme(), ui: { confirm(message) } }`

**편집기 요소가 바뀐 내용을 알리는 방법**

```js
el.dispatchEvent(new CustomEvent("bytelog-change", { detail: { data, fallback: "블록의 텍스트" } }))
```

**저장 형식과 검사**
- 저장 형식: `{ "type": "plugin", "plugin", "block", "v": 1, "data": {…}, "fallback": "…" }`
- `data`는 64 KiB, 깊이 16까지입니다. 글 하나에 플러그인 블록은 50개, data 합계 256 KiB까지입니다.
- 블록마다 `schema.json`(JSON Schema 2020-12)이 **필수**입니다.
  - 외부 `$ref`, 순환 `$ref`, `$dynamicRef`는 쓸 수 없습니다.
  - 노드 500개, 깊이 32, `$ref` 50개까지입니다.
  - 정규식 검사 하나는 250ms, 한 요청의 스키마 평가는 모두 합쳐 300ms가 지나면 실패합니다.
- **`data`는 믿을 수 없는 입력입니다.** 글쓴이가 만든 값이므로 `innerHTML`에 넣지 말고 `textContent`로 그리세요.
- 서버는 글을 내줄 때 data를 지금의 스키마로 다시 검사합니다. 맞지 않으면 `stale` 표시가 붙고, 코어는 그 data를 플러그인 코드에 넘기지 않고 대체 텍스트를 보여 줍니다.
- 보호된 글(암호화)은 서버가 data를 볼 수 없으므로, 그 안의 플러그인 블록은 실행되지 않고 대체 텍스트로 보입니다.

**쓸 수 있는 위치**
- 플러그인 블록은 기본으로 글에서만 쓸 수 있습니다.
- 관리자가 **설정 › 에디터**에서 플러그인마다 댓글·방명록 사용을 켤 수 있습니다. 빌트인 기능(제목, 표, 굵게 등)도 같은 화면에서 위치마다 켜고 끕니다.

**`fallback`이 쓰이는 곳**
- 검색과 피드
- 스크립트 없이 보는 화면
- 플러그인을 끄거나 지운 뒤의 글

**글 화면에서**
- 블록은 `<bytelog-plugin>`으로 그려지고, 모듈이 실행되면 `:state(running)` 상태가 됩니다.
- 모듈은 그 글에 블록이 있을 때만, SRI 해시로 확인한 뒤 불러옵니다.

## 안전 모드

관리자 화면의 **모든 테마와 플러그인 끄기**를 켜거나 API에 `Extensions__SafeMode=true`를 주면 다음처럼 됩니다.
- 모든 페이지가 ByteDefault 기본값으로 그려집니다.
- 플러그인을 불러오지 않습니다.

테마나 플러그인 때문에 화면이 깨졌을 때 빠져나오는 길입니다. 환경 변수로 켠 경우에는 관리자 화면에서 끌 수 없습니다.
