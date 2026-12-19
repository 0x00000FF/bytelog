# bytelog

ASP.NET Core Web API + Next.js(React)로 만든 블로그 엔진.

```
브라우저 ──► HAProxy(edge, TLS) ─┬─ /api/* ──► ASP.NET Core API ──► PostgreSQL
                                │                    └─────────► Redis (로그인 제한)
                                └─ /*     ──► Next.js (SSR) ──► API (방문자 쿠키 전달)
```

- **Next.js**: 페이지 렌더링(SSR, SEO). 서버 컴포넌트가 방문자 쿠키를 API에 전달해서
  비공개 글도 브라우저와 똑같이 렌더링한다.
- **ASP.NET Core**: 도메인, 인증, 권한의 유일한 원천. Next.js에는 비즈니스 로직이 없다.
- **한 오리진**: 브라우저는 같은 오리진의 `/api/*`만 부른다. 인증 쿠키가 1st-party
  (`HttpOnly`, `SameSite=Strict`)로 남아 CORS가 필요 없다.

## 핵심 모델: 엔트리

글과 댓글은 같은 것, **엔트리**다. 부모가 없으면 글, 있으면 댓글이다(`entries` 테이블 하나,
`parent_id`/`root_id`). 모든 엔트리는 같은 부분으로 이루어진다.

| 부분 | 설명 |
| --- | --- |
| 제목 | 글은 필수, 댓글은 선택 |
| 본문 | **순수 텍스트만**. 마크업으로 렌더링하지 않는다. 제어문자, bidi override, 짝 없는 서로게이트를 제거하고 NFC로 정규화한다 |
| 카테고리 | 글만(댓글 X), 하나. 관리자가 관리하는 트리(최대 3단계). 관리 화면에서 왼쪽 핸들을 끌어 순서·계층을 바꾸고(키보드: 핸들에서 Space/Enter로 들고 ↑↓로 형제 사이, →로 바로 위 형제 아래, ←로 한 단계 위, Space/Enter로 놓기, Esc 취소), 지우면 하위 카테고리는 그 자리로 한 단계 올라간다. 카테고리 페이지·피드는 하위 카테고리의 글까지 담는다 |
| 태그 | 소문자로 정규화, 최대 10개. 쉼표·Enter로 뱃지가 되는 입력 |
| 파일 | 먼저 업로드한 뒤 엔트리에 첨부. 서버가 바이트를 직접 검사해 형식을 판정한다(sniffing). 이미지만 인라인, 나머지는 다운로드 |
| 레퍼런스 | 논문·도서(저자, 일자, 제목, 출판사, 권(호), 시작쪽–끝쪽, DOI 또는 URL), 웹(저자, 제목, URL), 다른 엔트리. 그 순서로 표시하고, 엔트리 참조는 역참조("이 엔트리를 참조한 글")를 만든다 |

### 공개 범위(visibility)

글은 네 가지 중 하나를 고른다.

| | 목록 | 링크로 접근 | 비고 |
| --- | --- | --- | --- |
| 공개 `public` | O | O | 기본값 |
| 링크공개 `unlisted` | X | O | 퍼멀링크는 추측 불가능한 랜덤 ID(base62 12자, 약 71비트) |
| 보호됨 `protected` | O (제목, 태그만) | O (암호문) | 브라우저에서 암호화와 복호화. 댓글은 비밀번호를 아는 사람에게만(개수도) |
| 비공개 `private` | X | 작성자만 | 다른 사람에게는 존재 자체가 404 |

댓글은 **공개** 또는 **비공개**만 고른다(비회원은 공개만). 보호됨과 링크공개는 서버가 거부한다.

- 비공개 댓글은 댓글 작성자와 **글쓴이**만 본다. 그 아래 답글도 함께 숨겨진다.
- 댓글의 암호화는 글을 따른다. 글이 보호됨이면 모든 댓글이 글의 비밀번호로 암호화되고,
  보호를 풀거나 비밀번호를 바꾸면 댓글도 함께 바뀐다(아래 "보호된 엔트리 암호화").

판정은 **조상 체인 전체**로 한다. 볼 수 없는 비공개 엔트리 아래의 댓글은 보이지 않는다.
링크공개 글과 그 아래 댓글은 링크로만 보이고, 역참조 목록에는 나오지 않는다.

### 버전관리와 임시저장

- `entries`가 최신 버전의 **캐시**다. 읽을 때 기록을 재생하지 않는다.
- 수정마다 `entry_revisions`에 **증분**을 남긴다(본문은 줄 단위 diff, 나머지는 바뀐 필드만).
  리비전 1, 11, 21…은 전체 스냅샷이라 어떤 리비전이든 증분을 최대 9개만 적용해 복원한다.
  보호된 엔트리는 암호문을 diff할 수 없어 리비전마다 스냅샷이다.
- 글과 댓글 모두 작성자는 기록 화면(`/e/{id}/history`)에서 비교하고 되돌릴 수 있다.
  되돌리기도 새 리비전이다. 글을 지우면 기록도 지운다(지운 댓글의 기록은 아래 "지운 댓글"처럼 남는다).
- 작성 중인 내용은 5초마다 임시저장된다(서버, 본인만). 보호됨으로 쓰는 중이면 같은 비밀번호로
  봉인해서 저장하므로 평문이 서버에 남지 않는다.

### 보호된 엔트리 암호화

서버는 비밀번호, 키, 평문을 **전혀 받지 않는다**. 저장하는 것은 `salt`, `iterations`,
`iv`, `ciphertext`뿐이다.

```
key     = PBKDF2-HMAC-SHA256(password, salt 16B, 600,000회)  → AES-256 (deriveBits 256비트)
payload = AES-256-GCM(key, iv 12B, JSON{title?, body, references, files}, aad="bytelog:entry:v1")
file    = AES-256-GCM(파일마다 랜덤 키, ...)   ← 그 키는 payload 안에 들어 있다
access  = HMAC-SHA256(key, "bytelog:access:v1")  ← 서버에는 SHA-256(access)만 (`entries.access_hash`)
```

- 보호된 글(`/e/{id}`, 그 스레드의 댓글 퍼멀링크도)은 먼저 **비밀번호 카드**만 보여 준다
  (`components/ProtectedGate.tsx`: 자물쇠, 글쓴이와 날짜, 비밀번호 입력). 글의 내용, 댓글, 개수는
  없다. 맞는 비밀번호면 이동이나 새로고침 없이 그 자리에서 글로 바뀌고 제목에 포커스가 간다.
  이 탭에서 이미 연 비밀번호(메모리에만, 사이트 레이아웃의 `UnlockProvider`)가 있으면 카드 없이
  바로 글을 연다. 새로고침이나 새 탭에서는 다시 묻는다.
- 복호화는 WebCrypto로 비동기 처리한다. 틀린 비밀번호는 GCM 태그 검증에서 걸러진다.
- 첨부파일은 파일마다 키가 따로 있다. 비밀번호를 바꿀 때 payload만 다시 암호화하면 된다.
- 보호된 글의 댓글은 글과 같은 `salt`, `iterations`로(각자 `iv`) 암호화한다. 키 유도는 스레드당
  한 번이다. 서버는 댓글의 `salt`와 `iterations`가 글과 같은지 확인하고, 아니면 거부한다.
  UI는 글을 연 비밀번호로 댓글을 자동 암호화하고 자동으로 연다.
- 글의 보호 상태가 바뀌면(보호/해제/새 비밀번호) 글쓴이 브라우저가 살아 있는 댓글 전부를
  다시 암호화하거나 복호화해 글과 **한 요청, 한 트랜잭션**으로 저장한다. 첨부도 옮겨 담는다.
  댓글이 하나라도 빠졌거나, 그사이 바뀌었으면(리비전 비교) 저장하지 않는다.
- **댓글은 비밀번호를 아는 사람에게만** 나간다. 개수도 마찬가지다. 글을 연 브라우저는 키에서
  `access` 토큰을 만들어 `X-Bytelog-Access` 헤더(base64, URL에는 절대 넣지 않음)로 스레드를
  다시 받는다. 서버는 저장된 해시와 상수 시간으로 비교한다. 토큰으로는 키를 알 수 없다.
  - 증명 없이 `GET /api/entries/{id}`를 하면 `replies`는 비고 `repliesLocked: true`다. 댓글
    퍼멀링크는 그 댓글 대신 글을 돌려준다(그 댓글을 쓴 본인은 자기 댓글을 받는다). 목록(홈,
    카테고리, 태그, 프로필, `/me`)의 `replyCount`는 `null`, 검색은 보호된 글의 댓글을 내지 않고,
    피드에는 원래 댓글 수가 없다.
  - **글쓴이와 관리자**는 증명 없이도 댓글과 개수를 본다(스레드를 관리하므로). 관리자 목록도 그대로다.
  - 보호된 스레드에 댓글을 쓰려면(회원, 비회원 모두) 같은 헤더가 필요하다. 없거나 틀리면
    403 `entry.access_required`. 자기 댓글 수정과 삭제는 예전과 같다.
  - 틀린 증명은 클라이언트 주소마다 10분에 20번까지 받는다. 그 뒤로는 확인하지 않고
    429 `entry.access_throttled`. 토큰은 로그에 남기지 않는다.
  - 글을 쓰거나 고칠 때 `protection.accessToken`을 함께 보낸다. 비밀번호를 바꾸면 새 토큰으로,
    보호를 풀면 지운다. 토큰 없이 키가 바뀌면(다른 비밀번호의 리비전으로 되돌리기 등) 비워지고,
    아래 "예전에 보호된 글"과 같이 된다.
  - **예전에 보호된 글**(`access_hash`가 없는 글)은 글쓴이가 그 글을 비밀번호로 열 때까지
    아무에게도 댓글을 주지 않는다(fail closed). 글쓴이가 열면 브라우저가
    `PUT /api/entries/{id}/access` `{ accessToken }`(글쓴이 전용)으로 토큰을 등록하고, 그다음부터는
    위 규칙대로다. 글쓴이 화면에는 스레드의 `accessUnset: true`로 알려 준다.
- 서버는 암호문을 검증할 수 없다. 그래서 복호화된 payload는 브라우저에서 다시 검증한다
  (http(s) URL만 허용, 길이 제한 등).
- **알아둘 점**: 암호문은 누구나 받을 수 있으므로, 약한 비밀번호는 오프라인 대입 공격에
  노출된다. 반복 횟수(60만 회)는 그 비용을 높일 뿐 막지는 못한다.

## 인증과 로그인 제한

- 비밀번호 해시: **Argon2id**. PHC 문자열(`$argon2id$v=19$m=19456,t=2,p=1$…`)로 저장하고,
  파라미터가 바뀌면 로그인 성공 시 다시 해싱한다. libargon2(argon2-cffi)와의 호환을
  테스트로 확인한다.
- 관리자는 설치 마법사가 만든다(아래 "설치"). 사이트 이름·소개·공개 주소, 가입 허용, 글쓰기 권한(관리자만/모든 회원),
  이메일 인증 필수 여부, 기록 보존 기간은 `/admin/site`에서 정한다(처음 값은 설정 파일의
  `Auth`, `Blog`, `Visits` 섹션).
- **댓글 작성자**: 관리자가 `/admin/settings`에서 회원, 비회원, SNS 계정(네이버, 카카오,
  LinkedIn, X, Google, GitHub, Facebook)을 고른다. SNS는 같은 화면에서 OAuth 앱의
  Client ID/Secret(콜백 `https://{사이트}/api/auth/signin-{key}`)을 넣은 것만 켤 수 있다.
  재시작 없이 바로 적용된다. Secret은 다시 내려주지 않는다.
- **OAuth 키 암호화**: Client ID와 Secret을 AES-256-GCM으로 봉인해 `oauth_credentials`에
  저장한다(AAD에 제공자 키를 묶는다). 암호화 키는 DB에 두지 않는다. `Secrets:Key`(base64
  32바이트)가 있으면 그것을, 없으면 처음 실행할 때 `storage/secret.key`(권한 600)를 만들어 쓴다.
  키를 잃으면 저장된 SNS 키를 다시 입력해야 한다. API를 여러 대 띄우면 `Secrets:Key`를
  공유해야 하고, 다른 인스턴스에서 바꾼 키는 재시작할 때 반영된다.
- **비회원 댓글**: 이름과 이메일을 받고, 화면에는 `이름(192.168.*.*)`으로 표시한다. 이메일은
  공개하지 않는다. 비회원은 수정, 삭제, 첨부를 할 수 없고, IP당 10분에 5번까지만 쓸 수 있다.
- **수집 정보**: 모든 작성과 수정마다 IP, User-Agent, Accept-Language, Referer,
  Client Hints를 리비전에 저장한다. 관리자 화면에서 볼 수 있다.
- 프로필: 표시 이름, 소개(텍스트), 프로필 사진(PNG, JPEG, GIF, WebP, 2MB 이하). `/u/{username}`에서 공개한다.
- **로그인 제한(Redis)**: 15분 윈도우 안에서 앞선 실패가 n번이면 n×3초를 기다린 뒤에
  검증한다(0, 3, 6, 9, 12초). **5번째 실패에서 해당 IP를 30분 차단**한다(`429` +
  `Retry-After`).
  - 시도는 실패할 때가 아니라 *시작할 때* Lua 스크립트로 원자적으로 센다. 그래서 병렬 요청
    20개를 보내도 정확히 5개만 비밀번호 검증까지 간다(테스트로 확인).
  - IPv6는 /64 단위로 묶는다. Redis 장애 시에는 로그인을 막는다(fail-closed).
- CSRF: `SameSite=Strict` 쿠키에 더해, 상태를 바꾸는 모든 `/api` 요청에
  `X-Bytelog-Request` 헤더를 요구한다.

### 세션과 계정 보안

- **서버 세션**: 로그인마다 `user_sessions`에 행을 만들고 쿠키는 그 id만 가리킨다. 요청마다
  확인한다(30초 캐시). 그래서 세션 끊기, 계정 정지, 관리자 지정·해제가 다시 로그인하지 않아도
  바로 반영된다. 여러 인스턴스에서는 최대 30초 늦다.
- **계정 화면**(`/me/security`, `/me/sessions`, `/me/logins`): 비밀번호 변경(다른 기기 로그아웃),
  이메일, 2단계 인증, 패스키, 로그인된 기기와 기기별 로그아웃, 로그인 기록과 그 상세.
- **2단계 인증(TOTP)**: RFC 6238(HMAC-SHA1, 30초, 6자리). 비밀키는 SecretBox로 봉인한다. 같은
  코드는 한 번만 통한다(마지막 time step 저장). 복구 코드 10개(각 1회, SHA-256 저장). 로그인은
  비밀번호 다음 5분짜리 암호화 쿠키로 두 번째 단계를 기다리고, 코드 입력은 IP별·계정별로 제한한다.
- **패스키(WebAuthn, fido2-net-lib)**: 계정마다 여러 개. 패스키만으로 로그인(사용자 확인 필수)하거나
  비밀번호 다음 두 번째 단계로 쓴다. 챌린지는 Redis에 5분, 1회. 서명 카운터를 확인한다. RP ID는
  사이트 공개 주소(없으면 요청 주소)다.
- **이메일 인증**: 가입 때 이메일을 받고 링크(24시간, 1회, 해시 저장)로 확인한다. 새 주소는 확인될
  때까지 대기한다. "이메일 인증 필수"를 켜면 확인하지 않은 회원은 글과 댓글을 못 쓴다(관리자,
  SNS 계정 제외). 메일은 받는 사람의 언어로 간다.
- **SMTP**: `/admin/mail`에서 서버·포트·보안 방식·계정·보내는 주소를 정한다. 비밀번호는 봉인해
  저장하고 다시 내려주지 않는다. 개발용 Mailpit이 compose에 있다(받은 메일: http://localhost:8025).
- **로그인 기록 상세**: 로그인마다 Accept-Language, Client Hints, 브라우저 핑거프린트(화면,
  하드웨어, 언어·시간대, WebGL, 캔버스·오디오 해시, 글꼴, UA-CH)와 그 해시, 연 세션, 그리고
  그 시점의 GeoIP(국가·지역·도시·좌표·ASN·통신사)를 저장한다. 같은 브라우저·같은 IP로 몇 번째인지,
  관리자에게는 같은 브라우저를 쓴 다른 계정도 보인다.
  GeoIP는 서버의 DB-IP Lite(CC BY 4.0) DB로 조회하며 IP를 외부로 보내지 않는다.
  `scripts/fetch-geoip.sh`로 받고 매달 갱신한다(`GeoIP:CityPath`, `GeoIP:AsnPath`).
- **사용자 관리**(`/admin/users`): 검색과 필터, 관리자 지정·해제, 정지(모든 세션 종료, 비밀번호·
  SNS·패스키 로그인 차단), 비밀번호 재설정, 2단계 인증 해제, 패스키 삭제, 이메일 인증 처리,
  세션과 로그인 기록. 자기 계정의 권한 변경·정지와 관리자 정지는 막는다.

### ⚠️ 클라이언트 IP와 리버스 프록시

로그인 제한은 클라이언트 IP 기준이다. **Next.js의 rewrite 프록시는 `X-Forwarded-For`를
설정하지 않는다.** 그래서 Next를 직접 노출하면 다음 문제가 생긴다(직접 재현해 확인했다).

- 클라이언트가 보낸 `X-Forwarded-For`가 그대로 전달되어 제한을 우회할 수 있다.
- 헤더가 없으면 모든 사용자가 같은 IP로 보여서, 한 명이 전체를 잠글 수 있다.

그래서 운영에서는 `deploy/haproxy/haproxy.cfg`처럼 **엣지 프록시가 `/api/*`를 API로 직접** 보낸다.
API는 `ReverseProxy:KnownProxies`/`KnownNetworks`에 등록된 프록시의 헤더만 믿는다.
API와 Next.js는 외부에 직접 노출하지 않는다. 개발 환경(Next rewrite)은 위조가 가능하다는
점을 감안하고 쓴다.

## 지운 댓글

- **작성자가 지운 댓글**은 자리에 "삭제된 댓글입니다"만 남는다(답글이 없어도). 내용, 작성자, 첨부는 다른 사람에게
  보이지 않고 댓글 수에도 들지 않는다.
- **관리자가 지운 댓글**은 흔적 없이 사라진다. 그 아래 답글이 있으면 구조를 지키려고 "관리자가 삭제한 댓글입니다"를
  남긴다(작성자가 거둔 것으로 보이지 않게, 그리고 이미 남은 자리를 설명하려고 문구를 나눈다).
- 누가 지웠는지(`entries.deleted_by`: author/admin, `deleted_by_user`)를 기록하고, 내용·첨부·레퍼런스·기록은 그대로
  둔다. 관리자는 글 화면의 흔적 자리나 관리 → 댓글(·방명록)의 "삭제됨" 목록에서 원래 내용(작성자, 삭제 시각,
  누가 지웠는지)을 보고 **복원**한다(`GET /api/admin/entries/{id}/deleted`, `POST …/restore`). 보통의 관리 작업이고
  되돌릴 수 있어 비밀번호를 다시 묻지 않는다. 관리자도 원래 볼 수 없던 남의 비공개 댓글은 내용 없이 보이고,
  보호된 스레드의 댓글은 관리자 브라우저가 글의 비밀번호를 알 때만 열린다. 첨부는 관리자에게만 계속 내려준다.
- 복원한 댓글은 원래 내용·작성자로 돌아오고 "관리자가 복원한 댓글" 표시가 붙는다(`restored_at`, `restored_by`).
  작성자가 그 뒤에 고쳐도 표시는 남는다(작성자가 거둔 것을 관리자가 되살렸다는 사실은 그대로이므로). 글의 보호
  설정이 그사이 바뀌었으면(다른 키, 보호 해제) 복원하지 않는다(`entry.restore_stale`).
- **글(루트)을 지우면 스레드 전체를 지운다.** 모든 댓글과 대댓글(지운 댓글 포함)의 본문·암호문, 태그·첨부·레퍼런스
  연결, 기록, 번역, 썸네일, 그 스레드를 대상으로 한 임시저장까지 한 트랜잭션에서 지우고(DB 함수 `bytelog_wipe_thread`,
  마이그레이션 0031), 행은 내용 없는 묘비로만 남는다(다른 글의 레퍼런스와 접속 기록이 가리키므로). 관리자도 더는 보거나
  복원할 수 없다. 관리자의 일괄 삭제, 방명록 글도 같다. 이 규칙 전에 지운 글 아래 남아 있던 댓글도 0031이 같은 식으로
  지웠다. 이 규칙 전에 지운 댓글은 내용이 이미 없어 복원할 수 없다. 방명록 답글도 같다.
- 그 스레드가 보여 주던(또는 기록에 남아 있던) 첨부 파일은 다른 엔트리·다른 엔트리의 기록·임시저장·프로필 사진이 쓰지
  않으면 `files` 행을 같은 트랜잭션에서 지우고, 저장소의 바이트는 커밋 직후 지운다(`file_purges` 대기열, API가 시작할
  때와 매시간 남은 것을 마저 지운다).

## 방명록

`/guestbook`(헤더와 사이드바에서 연결)에 방문자가 글을 남긴다. 방명록 글은 엔트리의 한 종류다
(`entries.kind = 'guestbook'`, 부모 없는 엔트리). 답글은 보통 댓글처럼 그 아래에 달리고 스레드의 종류를 따른다.

- **누가**: 댓글과 같은 규칙. 관리 → 로그인·댓글의 회원·비회원·SNS 허용, 비회원의 이름·이메일·`이름(a.b.*.*)` 표시,
  IP당 10분에 5번 제한을 그대로 쓴다. 같은 화면의 "방명록 사용"을 끄면 `/guestbook`과 방명록 글이 모두 404다.
- **내용**: 일반 텍스트 문단(줄바꿈 포함)과 사진만. 사진은 회원과 SNS 계정만 넣고, 글과 같은 이미지 처리(HEIC 변환,
  GPS 제거, EXIF, 라이트박스)를 거친다. 공개 범위는 공개·비공개(작성자와 관리자만, 다른 사람에게는 "비밀글입니다")이고
  비회원은 공개만. 제목, 카테고리, 태그, 첨부, 레퍼런스, 보호, 자동 번역, 썸네일, 다른 블록, 글자 서식·링크·인용 표시,
  캡션, 나란히 놓기·여러 행 차지는 없다. 편집기(`BlockEditor`의 `variant="guestbook"`)는 그런 도구를 보여 주지 않고,
  붙여넣은 서식은 텍스트로 바꾼다.
- **서버 검사**(`Entries/GuestbookRules.cs`): 새 글, 수정, 답글(회원·비회원), 리비전 복원, 임시저장(대상 `guestbook`,
  또는 방명록 스레드의 `reply:`/`edit:`), 댓글 재작성 모두 같은 규칙으로 확인하고, 없는 항목이 하나라도 있으면
  `guestbook.*` 오류로 거부한다(지우고 저장하지 않는다). 저장소는 검사한 종류와 스레드의 종류가 다르면 쓰지 않는다.
- **섞이지 않음**: 글 목록, 피드, 검색, 태그, 통계(많이 본 글), 관리자의 글·댓글 목록에는 나오지 않는다. 관리 → 방명록에서
  비공개 글까지 보고 지운다.

## 관리자 페이지와 접속 기록

`/admin`에는 통계, 글, 댓글, 태그, 카테고리, 접속 기록, 댓글 설정이 있다.

- 브라우저가 페이지를 볼 때마다 `/api/visits`로 보고한다. 서버는 경로, 엔트리, 리퍼러, 전체 IP,
  User-Agent, Client Hints, 로그인 사용자를 저장한다.
- 고유 방문자는 `HMAC(Visits:HashKey, 날짜|IP|UA)`로 센다. 운영에서는 `HashKey`를 설정해야
  재시작 후에도 이어서 센다. 봇과 도구(headless 포함)는 표시만 하고 통계에서 뺀다.
- `Visits:RetentionDays`(기본 90일)가 지난 기록은 매시간 지운다. 통계 시간대는
  `Visits:TimeZone`(기본 Asia/Seoul)이다.
- 관리자도 볼 수 없는 비공개 엔트리 내용은 볼 수 없다(메타데이터만 보인다). 자기 글에 달린
  비공개 댓글은 글쓴이로서 본다.

### 저장 공간

관리 → 설정 → 저장 공간(`GET /api/admin/storage`, 관리자 전용)은 업로드 폴더(`Files:Path`)가 있는
디스크와 그 안에서 bytelog가 쓰는 몫을 보여 준다.

- **디스크**: 마운트 위치와 장치(macOS는 `statfs`, Linux는 `/proc/self/mountinfo`에서 경로를 담은
  마운트), 전체 용량, 그리고 API를 실행하는 사용자가 실제로 쓸 수 있는 남은 용량
  (`DriveInfo.AvailableFreeSpace`: 예약 블록과 할당량이 빠진 값). 막대 하나에 bytelog 몫, 다른 용도,
  남은 공간을 나눠 그린다.
- **bytelog 사용량**: 업로드 파일(`files.size_bytes` 합계라 폴더를 훑지 않는다), 사이트 아이콘, GeoIP
  DB. 작은 폴더 둘은 재고 1분 동안 기억한다.
- **데이터베이스**: `pg_database_size`와 그 안의 캐시(썸네일 `entry_thumbnails`, 링크 미리보기
  `link_previews`·`link_preview_images`·`video_posters`, 코드 임베드 `code_embeds`). DB는 다른 디스크나
  서버에 있을 수 있어 디스크 막대에 넣지 않고 따로 보여 준다.

### 백업

관리 → 설정 → 저장 공간의 "백업"에서 사이트 전체를 파일 하나(`.bytelog-backup`)로 내려받는다.
관리자 비밀번호를 다시 확인하고(`usePasswordPrompt`), 백업 비밀번호를 두 번 받는다.

- **담는 것**: DB 전체(테이블마다 `COPY … TO STDOUT (FORMAT binary)`, 한 스냅샷에서), 비밀 키
  (`secret.key`), 사용 중인 사이트 아이콘, 업로드 파일. 저절로 다시 만들어지는 캐시(`link_previews`,
  `code_embeds`)는 빼고, 글 썸네일(`entry_thumbnails`)은 넣을지 고른다(빼면 복원한 서버가 시작할 때
  다시 만든다). GeoIP DB는 `scripts/fetch-geoip.sh`로 다시 받는다. `pg_dump`는 쓰지 않는다.
- **흐름**: `POST /api/admin/backups`(관리자 비밀번호, 백업 비밀번호, 암호화·썸네일 여부)가 키를
  유도하고 2분짜리 1회용 티켓을 준다. 브라우저가 `GET /api/admin/backups/{티켓}`을 내려받는 동안 서버는
  응답에 바로 써 넣는다(메모리에 모으지도, 임시 파일을 남기지도 않는다). 화면은
  `…/{티켓}/progress`로 진행을 따라간다. 한 번에 하나만 만든다.
- **기록**: 백업(완료·중단, 크기, 옵션, 누가, 어느 IP)과 복원, 설치는 `admin_events`에 남고 같은 화면의
  "기록"에 보인다.

#### 백업 파일 형식 (형식 1)

정수는 빅엔디언.

```
파일     = 헤더 | 본문 | 트레일러
헤더     = "BYTELOGB" (8) | 형식 버전 (1) = 1 | 플래그 (1, bit0 암호화) | JSON 길이 (4)
           | JSON { kdf: { name: "PBKDF2-SHA384", iterations: 100000, salt }, mac: "HMAC-SHA384",
                    encryption: { cipher: "AES-256-GCM", chunkSize: 1048576 } | null }
본문     = 레코드들 그대로, 또는 (암호화) 청크로 나눈 것
청크     = 플래그 (1, bit0 마지막) | 길이 (4) | nonce (12, 무작위) | 암호문 | GCM 태그 (16)
레코드   = 종류 (1: P 머리말, T 테이블, K 비밀 키, F 파일, M 매니페스트) | 이름 길이 (2) | 이름
           | (조각 길이 (4) | 바이트)* | 0 (4)
트레일러 = HMAC 태그 (48) | "BYTELOGE" (8) | 헤더+본문 길이 (8)                         — 64바이트

마스터 키 = PBKDF2-HMAC-SHA384(비밀번호 NFC UTF-8, salt 32B, 100,000회) → 48바이트
암호화 키 = HKDF-Expand-SHA384(마스터, "bytelog-backup/v1/enc", 32)    AES-256-GCM
HMAC 키   = HKDF-Expand-SHA384(마스터, "bytelog-backup/v1/mac", 48)    HMAC-SHA384
HMAC 태그 = HMAC-SHA384(HMAC 키, 헤더 | 본문 | 길이 (8))                 쓰인 바이트 그대로(암호화면 암호문)
청크 AAD  = "bytelog-backup:v1" | SHA-256(헤더) | 청크 번호 (8) | 마지막 여부 (1)
```

- **HMAC**: 헤더(형식 버전, KDF 파라미터, salt, 암호화 여부, 청크 크기), 모든 청크, 매니페스트까지
  파일의 모든 바이트와 그 길이를 덮는다. 바이트 하나가 바뀌거나, 잘리거나, 덧붙거나, 청크 순서가
  바뀌면 검증에 실패한다. 마스터 키는 두 용도에 직접 쓰지 않고 HKDF로 나눈 키만 쓴다.
- **암호화하지 않아도 비밀번호는 받는다**: HMAC 키가 비밀이어야 무결성 검증이 의미가 있기
  때문이다. 이때 비밀번호는 검증에만 쓰인다(화면의 라벨이 "검증 비밀번호"로 바뀐다).
- **청크**: 1MiB씩. AAD가 각 청크를 이 헤더, 자기 순서, 마지막인지에 묶어서 HMAC 없이도 순서
  바꾸기와 잘라내기가 드러난다. nonce는 청크마다 무작위, salt가 백업마다 달라 키도 백업마다 다르다.
- **머리말**(첫 레코드): 형식, 만든 시각, 사이트 이름, 앱 버전, 스키마 버전(마지막 마이그레이션)과
  마이그레이션 목록, 테이블별 열 목록. **매니페스트**(마지막 레코드): 머리말을 다시 적고 모든
  레코드의 크기와 SHA-256, 머리말의 SHA-256, 시퀀스 값. 그 뒤에는 아무것도 올 수 없다.

#### 복원

복원은 설치 마법사의 "마이그레이션 설치"에서 한다(빈 DB에만).

1. 올린 파일을 한 번 끝까지 읽으며 HMAC을 검증한다(본문은 임시 파일로, 권한 600). 비밀번호가
   틀린 것과 파일이 바뀐 것은 같은 오류(`backup.verification_failed`) 하나로 답하고, 그때까지 DB와
   파일은 하나도 건드리지 않는다. 비교는 상수 시간이다.
2. 통과하면 임시 파일에서 복호화하며 한 트랜잭션 안에서: 백업의 마이그레이션까지 스키마를 만들고,
   외래 키를 잠시 내리고, 테이블을 `COPY … FROM STDIN (FORMAT binary)`로 채우고, 매니페스트의 해시와
   모두 맞는지 확인한 뒤, 외래 키를 다시 걸고(검증), 시퀀스를 맞추고, 남은 마이그레이션을 적용한다.
   파일과 비밀 키는 준비 폴더에 풀었다가 이때 제자리로 옮기고, 마지막에 커밋한다. 실패하면 롤백하고
   준비 폴더와 임시 파일을 지운다.
3. 백업의 스키마가 이 앱보다 새것이면(모르는 마이그레이션) 거절한다. 기록이 앱의 마이그레이션 앞부분과
   맞지 않아도 거절한다.
4. 비밀 키가 함께 복원되므로 봉인된 SNS·SMTP·LLM 키가 그대로 열린다. 단, `Secrets:Key`를 설정으로 준
   서버라면 키 파일을 쓰지 않으니 같은 키를 설정해야 한다.

### ⚠️ 개인정보

회원·비회원 이메일, IP, User-Agent, 접속 기록, 로그인 기록의 위치(GeoIP)와 브라우저
핑거프린트는 개인정보보호법상 개인정보다. 공개 운영 전에 수집 항목, 목적(보안: 계정 도용 탐지),
보유기간을 고지하는 개인정보처리방침을 두고, 보유기간을 실제 설정(사이트 설정의 보존 기간)과
맞춰야 한다. 접속 기록과 로그인 기록은 그 기간이 지나면 매시간 지운다. 엔트리 리비전의 수집
정보는 엔트리를 지울 때 함께 지워지지만, 별도의 보유기간 정리는 아직 없다. 자동 번역을 켜면 글
내용이 Anthropic API로 전송되므로 이것도 처리방침에 적어야 한다.

## 실행 (개발)

요구 사항: .NET SDK 9 이상, Node.js 20.9 이상, Docker.

```sh
docker compose up -d --wait                                    # PostgreSQL 17 + Redis 7
dotnet run --project backend/Bytelog.Api --launch-profile http  # http://localhost:5080 (시작할 때 마이그레이션)
cd frontend && npm install && npm run dev                        # http://localhost:3000
```

<http://localhost:3000>을 열면 설치 마법사(`/setup`)로 간다. 설치 토큰은 API 콘솔에 찍힌다(아래 "설치").

설정은 `backend/Bytelog.Api/appsettings.json`에 있다. 운영 값은 환경변수로 넣는다
(`ConnectionStrings__Bytelog`, `ConnectionStrings__Redis`,
`ReverseProxy__KnownProxies__0` 등). Next.js의 `API_INTERNAL_URL`은 **빌드 시점**에
rewrite로 고정된다. `SITE_URL`(예: `https://blog.example.com`)도 빌드 전에 정한다. 공유
미리보기(Open Graph, 트위터 카드)와 canonical 주소가 이 값으로 절대 URL이 된다.

### 공유 미리보기

글 페이지는 `og:*`(article: 작성·수정 시각, 글쓴이, 태그, 카테고리), `twitter:*`, canonical을
낸다. 평문 글에 이미지가 첨부되어 있으면 첫 이미지로 큰 카드(`summary_large_image`)를 쓴다.
보호된 글은 제목과 "비밀번호로 보호된 글"만 내보낸다. 링크공개 글도 미리보기는 나오지만
`noindex`다.

## Docker로 운영

`deploy/compose.yaml`이 한 서버에 전부 띄운다. 밖으로 열리는 포트는 엣지의 80·443뿐이다.

```sh
cp deploy/.env.example deploy/.env          # BYTELOG_SITE(도메인)와 POSTGRES_PASSWORD를 채운다
docker compose -f deploy/compose.yaml up -d --build
docker compose -f deploy/compose.yaml logs api | grep -A2 -i "setup token"   # 설치 토큰
```

그다음 `https://<도메인>/`에서 설치 마법사를 끝낸다. DB는 compose가 연결 문자열로 넘기므로 마법사가 묻지 않는다.

| 서비스 | 이미지 | 하는 일 |
|---|---|---|
| `edge` | `deploy/haproxy` (HAProxy 3.4 + OpenSSL 3.5, lego) | TLS 종단, `/api/*`는 API로, 나머지는 Next로 |
| `web` | `frontend/Dockerfile` (Node 22, Next standalone) | 페이지 |
| `api` | `backend/Dockerfile` (ASP.NET 9, 비루트 사용자) | API. `storage` 볼륨을 `/app/storage`에 |
| `postgres` · `redis` | `postgres:17` · `redis:7-alpine` | 데이터, 로그인 제한·캐시(AOF로 저장) |

- **TLS**: TLS 1.3만, 키 교환은 하이브리드 양자내성 **X25519MLKEM768만**, 암호는 **TLS_AES_256_GCM_SHA384만**,
  인증서는 **P-384 ECDSA**다. 이 셋을 모두 하지 못하는 클라이언트는 연결되지 않는다(최신 Chrome·Edge·
  Firefox·Safari는 된다. OpenSSL 3.5 미만에 묶인 curl·Node 등은 안 된다). Go의 TLS(Caddy)는 TLS 1.3 암호를
  고를 수 없어서 HAProxy를 쓴다.
- **인증서**: 엣지 안의 lego가 Let's Encrypt에서 HTTP-01(80번)로 받고 하루 두 번 확인해 30일 남으면
  갱신한다. 바뀌면 HAProxy가 연결을 끊지 않고 다시 읽는다. 첫 인증서가 오기 전에는 자체 서명 인증서로
  뜬다. `BYTELOG_SITE=localhost`면 자체 서명 P-384 인증서로 시험해 볼 수 있다.
- **헤더**: 클라이언트가 보낸 `X-Forwarded-*`·`Forwarded`는 버리고 엣지가 다시 단다. API는 엣지의 고정
  주소(`BYTELOG_PROXY_IP`)만 믿는다. 응답에서 `Server`, `X-Powered-By`, `X-AspNet*`, `Via` 등 소프트웨어를
  드러내는 헤더를 지우고(Kestrel은 `Server`를 아예 보내지 않는다), 페이지(HTML)에서는 `x-nextjs-*`도
  지운다. RSC 응답의 `x-nextjs-*`는 클라이언트 라우터가 읽으므로 남긴다(지우면 같은 페이지를 끝없이
  다시 받는다). 실제 도메인에는 HSTS(2년)를 붙인다.
- **Cloudflare 뒤에 둘 때**: `deploy/.env`에 `BYTELOG_CLOUDFLARE=only`(또는 `on`)를 둔다.
  - 방문자 주소는 Cloudflare 주소 대역에서 온 연결의 `CF-Connecting-IP`에서만 읽는다(로그인 제한·접속 기록이 Cloudflare 주소를
    방문자로 보지 않게). 다른 곳에서 온 이 헤더는 버린다. `only`는 Cloudflare가 아닌 연결을 TLS 전에 끊어 서버 주소로 직접
    들어오는 길을 막는다. 대역 목록은 엣지가 시작할 때와 하루마다 cloudflare.com에서 받고, 못 받으면 이미지에 든 사본을 쓴다.
  - SSL/TLS 모드는 **Full (strict)**. 엣지의 Let's Encrypt 인증서가 그대로 쓰이고, 인증서 확인 요청은 80번으로 오든
    "Always Use HTTPS"로 443번에 오든 받는다.
  - Cloudflare→서버 구간도 엣지 조건(TLS 1.3, X25519MLKEM768, AES-256-GCM)을 따른다. Cloudflare는 서버가 지원하면
    X25519MLKEM768을 고르지만 처음 하루쯤은 확인 전일 수 있으니, 525 오류가 나면 서버 쪽 키 교환을 post-quantum으로 정한다.
  - 페이지에 스크립트를 끼워 넣는 기능은 끈다: Rocket Loader, Email Address Obfuscation, Zaraz, Web Analytics 자동 삽입.
    페이지 스크립트는 요청마다 바뀌는 nonce로만 실행되므로(CSP) 끼워 넣은 스크립트는 막히고, Rocket Loader는 페이지를
    망가뜨린다. HTML을 캐시하는 규칙(Cache Everything 등)도 두지 않는다. 페이지마다 nonce가 다르다.
  - Cloudflare의 요청 본문 상한(Free·Pro 100 MB)과 응답 대기 100초 때문에 큰 백업 파일의 복원(업로드)은 막힐 수 있다.
    그때는 잠시 `on`으로 두고 서버 주소로 직접 복원하거나, Cloudflare 프록시를 잠시 끈다.
- **GeoIP**: `docker compose -f deploy/compose.yaml run --rm geoip`로 DB-IP Lite를 `storage`에 받는다.
- **자동 번역**: 컨테이너에는 `claude` CLI가 없으므로 LLM API 제공자를 쓴다.
- 저장소 루트의 `compose.yaml`은 개발용(로컬 API가 쓰는 DB·Redis·Mailpit)이다.

## 설치

설치되지 않은 서버(DB가 없거나, DB에 관리자가 없음)는 사이트 대신 **설치 마법사만** 띄운다. 어느
주소로 와도 `/setup`으로 가고, `/api/setup/*` 말고는 API가 모두 404다.

1. **새로 설치 / 마이그레이션 설치**를 고르고 **설치 토큰**을 넣는다. API가 시작할 때 콘솔(로그)에
   한 번 찍는 토큰(120비트, `XXXX-XXXX-…`)이다. 서버에 먼저 닿은 낯선 사람이 설치해 버리지 못하게
   한다. 대소문자와 `-`는 무시하고, O·I·L은 0·1로 읽는다. 설치가 끝나면 무효가 된다. 자동 설치에서는
   `Setup:Token`(16자 이상)으로 정할 수 있다.
2. **라이선스**: 저장소 루트의 `LICENSE`(MIT) 전문. API 어셈블리에 넣어 두고 `GET /api/setup/license`로 준다.
3. **데이터베이스**: 호스트, 포트, DB 이름, 사용자, 비밀번호, SSL 모드. "연결 확인"이 접속하고, 비었는지
   (테이블이 없거나 중단된 설치가 남긴 사용자 없는 스키마), 테이블을 만들 수 있는지 본다.
   설정(`ConnectionStrings:Bytelog`, 환경변수)에 DB가 있으면 묻지 않고 그 DB를 보여 준다.
4. **새로 설치**: 사이트 이름과 관리자(사용자 이름, 이메일, 비밀번호 두 번, 표시 이름). 비밀 키를 새로
   만들고(`Secrets:Key`를 설정했으면 그대로), 마이그레이션을 적용하고, 관리자(이메일은 확인된 것으로)와
   사이트 이름을 한 트랜잭션으로 넣는다. **마이그레이션 설치**: 백업 파일과 그 비밀번호로 복원한다(위
   "백업"의 "복원"). 브라우저가 파일 머리에서 암호화 여부를 읽어 라벨을 정한다.
5. **완료**: 같은 프로세스에서 사이트가 마법사 자리를 넘겨받는다(재시작 없음). 새로 설치는 바로 관리자로
   로그인되고, 마이그레이션은 복원된 관리자로 로그인한다.

- **DB 설정 저장**: 마법사가 받은 연결 문자열은 `storage/config/database.json`(권한 600,
  `Setup:DatabaseConfigPath`)에 쓴다. 설정 파일이나 환경변수의 연결 문자열이 있으면 그쪽이 이긴다.
- **설치 판단**: DB에 연결되고 관리자 계정이 있으면 설치된 것이다. 프로세스가 시작할 때 판단해 사이트를
  띄우거나 마법사만 띄운다. DB를 설정했는데 닿지 않으면 마법사를 열지 않고 예전처럼 사이트가 시작하다
  실패한다.
- **설치 후에는 마법사가 없다**: 설치된 서버에는 설치용 API가 아예 매핑되지 않아 `/api/setup/*`는 없는
  주소와 같은 404다. 마법사가 떠 있는 동안에도 모든 요청이 그때마다 DB와 설정 파일을 다시 확인한다(캐시
  없음). 다른 서버가 같은 DB에 설치를 끝내면 다음 요청부터 404가 되고, 그 서버도 몇 초 안에 사이트로
  넘어간다. Next의 `proxy.ts`도 요청마다 `GET /api/setup/status`를 물어, 설치 전에는 모든 페이지를
  `/setup`으로, 설치 후에는 `/setup` 아래를 없는 주소와 똑같은 404로 보낸다. 설치·복원은 서버 안에서
  하나씩만 하고, 잠금 안에서 다시 확인한다.

### 설치 제거

관리 → 설정 → 저장 공간의 "설치 제거"는 이 서버에서 bytelog가 남긴 것을 모두 지우고 설치 전으로
되돌린다. 프로그램 파일(배포한 API와 Next 빌드)만 남는다.

- **누가**: 비밀번호가 있는 관리자이면서 2단계 인증(인증 앱, 또는 패스키)을 켠 사람만. 아니면 버튼 대신
  "2단계 인증을 켜야 사용할 수 있습니다"만 보인다. 서버도 같은 조건을 확인한다(403
  `uninstall.two_factor_required`).
- **확인 순서**(백드롭 있는 대화상자): ① 지워지는 것(글·댓글·사용자 수, 업로드 파일 수와 크기, DB 크기,
  비밀 키, 되돌릴 수 없음)과 "먼저 백업 받기" ② 사이트 이름 직접 입력 ③ 비밀번호 ④ 인증 앱 코드·복구
  코드·패스키 ⑤ 실행. ②~④를 `POST /api/admin/uninstall/verify`가 확인하면 2분짜리 일회용 토큰을 주고,
  실행(`POST /api/admin/uninstall`)은 그 토큰과 사이트 이름을 다시 확인한다. 토큰은 어떤 시도로든 한 번
  쓰이면 없어진다. 비밀번호·코드 시도는 로그인과 같은 제한기(Redis, IP별·계정별)로 센다.
- **기록**: 실행 직전 서버 로그에 누가, 언제, 어느 IP에서 실행했는지 한 줄을 남긴다(DB 기록은 지워지므로).
- **순서**: ① 다른 요청을 모두 503으로 막고 ② 백그라운드 작업(번역 워커, 기록 정리, 썸네일)을 멈추고
  ③ DB를 비우고 ④ Redis의 `bytelog:` 키를 지우고(설정된 DB 번호만, 다른 앱의 키는 그대로) ⑤ 저장소를
  지운다: 업로드, 사이트 아이콘, GeoIP DB, `database.json`, Data Protection 키, `storage/` 안의 나머지,
  마지막에 비밀 키. 응답이 인증 쿠키를 지우고 나가면 ⑥ 같은 프로세스가 사이트를 내리고(메모리 캐시가 모두
  사라진다) ⑦ 설치 마법사를 다시 띄우며 새 설치 토큰을 로그에 찍는다.
- **DB**: 앱 계정이 public 스키마의 소유자(또는 PostgreSQL 15+의 `pg_database_owner`, 곧 DB 소유자)면
  `DROP SCHEMA public CASCADE` 뒤 빈 스키마를 다시 만든다. 아니면 그 계정이 소유한 테이블·시퀀스·뷰·함수·
  타입과 `pg_trgm`을 하나씩 지운다. **한계**: 앱이 자기가 접속한 DB를 DROP할 수는 없으므로 DB 자체와 DB
  계정은 남는다(안은 비어 있다). 남은 DB와 계정은 DB 관리자가 지운다.
- **중간에 실패하면**: 각 단계는 다시 실행해도 안전하다. 진행은 `storage/.uninstalling`에 남고, DB가 이미
  비었다면 다음 시작 때 남은 단계를 마저 끝낸 뒤 마법사를 띄운다. DB 단계에서 멈췄다면 사이트가 그대로라
  같은 화면에서 다시 실행하면 이어서 지운다.
- **Data Protection 키**: 인증 쿠키와 2단계 인증 대기 쿠키를 보호하는 키는 이제 `storage/data-protection`
  (`DataProtection:KeyPath`)에 둔다(이전에는 OS 사용자 공용 위치라 같은 사용자의 다른 ASP.NET 앱과 섞였다).
  설치 제거가 함께 지운다.

설치 마법사를 손으로 써 보려면 개발 서버와 따로 노는 설치 테스트 서버를 띄운다.

```sh
scripts/install-test.sh start     # API :5100, 웹 :3100, DB bytelog_install, 저장소 ~/bytelog-install-test
scripts/install-test.sh token     # 로그에 찍힌 설치 토큰
scripts/reset-install-test.sh     # DB·저장소·Redis db 2를 비우고 설치 전 상태로 다시 시작
scripts/install-test.sh sync      # 코드를 바꾼 뒤: API 다시 빌드, 프론트엔드 다시 복사, 재시작
```

## 자동 번역

- 글을 쓸 때 원문 언어를 고르고 "자동 번역"을 켜면 고른 언어로 번역한다(글만, 댓글은 아님).
  보호된 글은 서버가 읽을 수 없어 번역하지 않는다.
- `/admin/llm`에서 Claude API 키(봉인 저장, 다시 내려주지 않음)와 모델(기본 `claude-opus-5-5`)을
  정하고 연결을 시험한다. 번역은 백그라운드 작업이 공식 Anthropic C# SDK로 한다(스트리밍,
  구조화 출력, 거절 시 서버 측 대체 모델). 글을 고치면 리비전 기준으로 다시 번역한다. 요청 제한에
  걸리면 잠시 뒤 다시 시도하고, 그 밖의 실패는 사유 코드와 함께 남겨 작성자가 다시 시도할 수 있다.
- 글 화면은 현재 UI 언어의 번역본을 먼저 보여 주고, 글 안의 언어 전환으로 원문이나 다른 번역을
  고른다. 목록의 제목과 요약도 현재 언어를 따른다.

## 피드 (RSS · Atom)

- `/rss.xml`(RSS 2.0)과 `/atom.xml`(Atom 1.0). `?category=슬러그`, `?tag=태그`, `?lang=ko|en|ja`를
  받는다. 최신 공개 글 20개, 본문 전체(평문을 문단으로), 작성자·카테고리·태그를 담는다. 보호된 글은
  제목과 링크만 담는다. 몇 분 동안 캐시한다. 모든 페이지 `<head>`에 두 피드를 알린다.

## 다국어 (한국어 · English · 日本語)

- 페이지는 `app/[lang]` 아래에 있지만 주소에는 언어가 없다. `proxy.ts`가 `/e/abc`를
  `/{lang}/e/abc`로 내부 rewrite한다. 언어는 `bytelog-lang` 쿠키(헤더의 언어 메뉴), 브라우저의
  `Accept-Language`, 한국어 순으로 고른다. `/en/...`, `/ja/...` 링크는 쿠키를 정하고 접두사를
  뗀 주소로 보낸다. 정적 셸은 언어마다 따로 만들어진다.
- 언어팩은 `frontend/src/i18n/messages/{ko,en,ja}/`에 영역별 파일로 있다. 한국어가 기준이고
  영어와 일본어는 그 타입을 따르므로 키가 빠지거나 남으면 빌드가 실패한다. 자리표시자는
  `{name}`, 수는 `plural()`/`plur()`(Intl.PluralRules), 날짜와 숫자는 언어별 `Intl`로 쓴다.
- API는 사람이 읽는 문장 대신 **오류 코드**(`entry.title_too_long|200`처럼 인자는 `|`로)를
  보낸다. 프론트가 `errors` 팩으로 번역한다.
- 글, 댓글, 이름 같은 내용은 쓴 그대로 보인다. 일본어 가나는 KoPubWorld에 없어 시스템
  일본어 글꼴(Hiragino, Yu, Noto)로 대신한다.
- 주소가 언어마다 따로 있지 않아 검색엔진에는 기본(한국어) 화면만 색인된다.

## 테스트

```sh
cd backend && dotnet test                     # 단위: Argon2id(libargon2 호환), 텍스트 정규화, 검증 규칙, 백업 형식
BYTELOG_TEST_PG="Host=localhost;Username=bytelog;Password=bytelog;Database=postgres" dotnet test
                                              # + 실제 PostgreSQL로 백업→복원 왕복(임시 DB를 만들고 지운다)
python tests/smoke/api_smoke.py               # API E2E(빈 DB 필요) — tests/smoke/README.md
python tests/smoke/backup_smoke.py            # 백업: 권한, 다운로드, 형식·HMAC을 따로 구현해 검증, 마이그레이션 설치
python tests/smoke/uninstall_smoke.py         # 설치 제거: 2단계 인증, 토큰, DB·저장소·Redis가 비는지, 마법사 복귀
cd tests/e2e && npm install && npm test       # 브라우저 E2E(Chrome headless)
node tests/e2e/i18n.mjs                       # 영어·일본어 화면, 언어 선택, 오류 번역
node tests/e2e/deleted-comments.mjs           # 지운 댓글: 작성자의 흔적, 관리자 삭제, 원래 내용 보기와 복원(글 화면·관리 목록), 방명록, 휴대폰
node tests/e2e/guestbook.mjs                  # 방명록: 비회원·회원(사진), 편집기 제한, API 거부, 비밀글, 답글, 관리자 삭제, 닫기, 휴대폰
node tests/e2e/account.mjs                    # 계정 보안(비밀번호, 2단계 인증, 기기, 기록)
node tests/e2e/admin-users.mjs                # 사용자 관리, 사이트 설정
node tests/e2e/translate.mjs                  # 자동 번역 화면
node --no-warnings tests/crypto/roundtrip.ts | tail -1 | python tests/crypto/crosscheck.py
                                              # 브라우저 암호화를 pyca/cryptography로 교차 복호화
node --experimental-transform-types --no-warnings tests/crypto/legacy-key.ts
                                              # deriveKey 시절 암호문이 그대로 열리는지, access 토큰
node tests/e2e/protected.mjs                  # 보호된 글의 댓글: 잠김, 열기, 댓글 쓰기, 다른 브라우저
node tests/e2e/uninstall.mjs                  # 설치 제거 대화상자(설치 테스트 서버 :3100을 초기화하고 쓴다)
node tests/e2e/setup.mjs                      # 설치 마법사(새로 설치, 설치 후 404, 다른 곳에서 설치, 마이그레이션),
                                              # 저장 공간·백업 화면. 자기 API를 :5094에 띄우고, 그 API를 보는
                                              # Next(BYTELOG_WEB, 기본 :3094)가 필요하다 — 파일 머리 주석 참고
```

## 폰트와 아이콘

- UI: **KoPubWorld 돋움**, 본문: **KoPubWorld 바탕**. `font-kopubworld` npm 패키지의 woff2를
  `next/font/local`로 셀프호스팅한다(제3자 CDN을 쓰지 않음). 파일이 굵기별로 2–3MB라
  두 굵기(Medium, Bold)만 쓰고 preload하지 않는다.
  저작권은 문화체육관광부와 한국출판인회의에 있으며, 무료 사용과 임베딩이 허용된다.
  다만 woff2는 원본(OTF)을 변환한 것이라 약관상 "수정본"(제2조④)에 해당한다.
  공개 운영 전에 최신 약관을 공식 배포처에서 확인할 것.
- 아이콘: Font Awesome Free(SVG, `@fortawesome/react-fontawesome`, brands 포함). 네이버와
  카카오는 Font Awesome에 없어서 각 로그인 버튼 심볼을 SVG로 그렸다.

## 콘텐츠 보안 정책 (CSP)

- 모든 페이지는 요청마다 새 nonce를 받는다: `script-src 'self' 'nonce-…' 'strict-dynamic'`
  (`'unsafe-inline'` 없음). 그래서 페이지는 미리 만든 정적 뼈대 없이 요청 때 렌더링하고,
  데이터 캐시(`"use cache"`)는 그대로 쓴다.
- 관리자 → 설정 → 보안 정책에서 지시어별 허용 출처(img·media·frame·connect·font·style·script)를
  관리하고, 차단/보고만 모드를 바꾼다. 출처는 서버에서 검증한다(https, 따옴표·세미콜론·키워드 거부).
  관리자가 넣지 않은 출처는 하나도 들어가지 않는다(SNS 프로필 사진 호스트도 필요하면 직접 추가).
- 위반 보고는 `/api/csp-report`(report-uri, Reporting API)로 모아 지시어·차단된 출처별로 묶어 보여 주고,
  한 번에 허용 목록에 넣을 수 있다. 보고에는 출처(origin)만 남기고 전체 URL은 저장하지 않는다.
  `report-to`/`Reporting-Endpoints`는 https에서만 보낸다(브라우저가 http에서는 무시한다).
- 보고만 모드에서도 프레임 삽입은 `X-Frame-Options: DENY`로 막는다.
- API 응답은 `default-src 'none'; frame-ancestors 'none'`, 업로드 파일은 별도의 샌드박스 정책을 쓴다.

## 남은 일 / 알려진 제약

- **.NET 10 (최신 LTS)**: 개발 머신에 .NET 9 SDK만 있어 `net9.0`으로 만들었다(Npgsql 9.x 고정).
  .NET 10 SDK를 설치한 뒤 `TargetFramework`를 `net10.0`으로 바꾸고 패키지를 올리면 된다.
- 비공개이거나 없는 엔트리, 없는 주소는 not-found 화면과 `noindex`를 내지만 HTTP 상태는 200이다.
  Next.js Cache Components에서는 요청 시점의 판단이 스트리밍 이후에 실행되기 때문이다
  (Next.js 문서에 명시된 동작).
- 엔트리에서 떨어진 업로드 파일(고아 파일)을 정리하는 작업이 없다(지운 글의 스레드가 쓰던 파일만 함께 지운다).
- Data Protection 키는 `storage/data-protection`에 둔다. API를 여러 대 띄우면 그 폴더를 공유해야 한다.
- 한글 폰트 서브셋(unicode-range 분할)을 하면 첫 로딩이 크게 줄어든다.
- 실제 SNS 로그인은 각 서비스의 키가 있어야 끝까지 검증할 수 있다. 지금은 공급자로 넘어가는
  리다이렉트(콜백 URL 포함)만 더미 키로 테스트한다.
- 프로필 사진은 리사이즈하지 않는다(CSS로 크기만 맞춘다).
- 관리자의 태그 이름 변경과 병합은 리비전을 남기지 않는다(과거 리비전에는 옛 태그 이름이 남는다).

## 라이선스

[MIT](LICENSE). GeoIP 조회에 쓰는 DB-IP Lite 데이터베이스는 저장소에 들어 있지 않으며
(`scripts/fetch-geoip.sh`로 받는다) [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)을 따른다.
기본 사이트 아이콘(`backend/Bytelog.Api/Settings/DefaultIcon/`)은 [Font Awesome](https://fontawesome.com) Free의 feather 아이콘으로 그렸으며 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)을 따른다.
휴대폰 사진(HEIC/HEIF, JPEG XL, AVIF) 변환에 쓰는 [Magick.NET](https://github.com/dlemstra/Magick.NET)은 Apache-2.0이며, 그 네이티브 라이브러리에 포함된 libheif와 libde265는 [LGPL-3.0](https://www.gnu.org/licenses/lgpl-3.0.html)을 따른다.
KoPubWorld 글꼴은 저장소에 들어 있지 않고 npm 패키지(`font-kopubworld`)로 받으며, 그 글꼴의 라이선스를 따른다.
