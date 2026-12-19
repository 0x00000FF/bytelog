# bytelog

ASP.NET Core Web API + Next.js(React)로 만든 블로그 엔진.

```
브라우저 ──► Caddy(edge, TLS) ─┬─ /api/* ──► ASP.NET Core API ──► PostgreSQL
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
  되돌리기도 새 리비전이다. 엔트리를 지우면 기록도 지운다.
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
- 첫 가입자가 관리자다. 사이트 이름·소개·공개 주소, 가입 허용, 글쓰기 권한(관리자만/모든 회원),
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

그래서 운영에서는 `deploy/Caddyfile`처럼 **엣지 프록시가 `/api/*`를 API로 직접** 보낸다.
API는 `ReverseProxy:KnownProxies`/`KnownNetworks`에 등록된 프록시의 헤더만 믿는다.
API와 Next.js는 외부에 직접 노출하지 않는다. 개발 환경(Next rewrite)은 위조가 가능하다는
점을 감안하고 쓴다.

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

<http://localhost:3000/register>에서 첫 계정(관리자)을 만든다.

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
cd backend && dotnet test                     # 단위: Argon2id(libargon2 호환), 텍스트 정규화, 검증 규칙
python tests/smoke/api_smoke.py               # API E2E(빈 DB 필요) — tests/smoke/README.md
cd tests/e2e && npm install && npm test       # 브라우저 E2E(Chrome headless)
node tests/e2e/i18n.mjs                       # 영어·일본어 화면, 언어 선택, 오류 번역
node tests/e2e/account.mjs                    # 계정 보안(비밀번호, 2단계 인증, 기기, 기록)
node tests/e2e/admin-users.mjs                # 사용자 관리, 사이트 설정
node tests/e2e/translate.mjs                  # 자동 번역 화면
node --no-warnings tests/crypto/roundtrip.ts | tail -1 | python tests/crypto/crosscheck.py
                                              # 브라우저 암호화를 pyca/cryptography로 교차 복호화
node --experimental-transform-types --no-warnings tests/crypto/legacy-key.ts
                                              # deriveKey 시절 암호문이 그대로 열리는지, access 토큰
node tests/e2e/protected.mjs                  # 보호된 글의 댓글: 잠김, 열기, 댓글 쓰기, 다른 브라우저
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
- 엔트리에서 떨어진 업로드 파일(고아 파일)을 정리하는 작업이 없다.
- Data Protection 키 영속화(다중 인스턴스)는 아직 없다.
- 한글 폰트 서브셋(unicode-range 분할)을 하면 첫 로딩이 크게 줄어든다.
- 실제 SNS 로그인은 각 서비스의 키가 있어야 끝까지 검증할 수 있다. 지금은 공급자로 넘어가는
  리다이렉트(콜백 URL 포함)만 더미 키로 테스트한다.
- 프로필 사진은 리사이즈하지 않는다(CSS로 크기만 맞춘다).
- 관리자의 태그 이름 변경과 병합은 리비전을 남기지 않는다(과거 리비전에는 옛 태그 이름이 남는다).

## 라이선스

[MIT](LICENSE). GeoIP 조회에 쓰는 DB-IP Lite 데이터베이스는 저장소에 들어 있지 않으며
(`scripts/fetch-geoip.sh`로 받는다) [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)을 따른다.
기본 사이트 아이콘(`backend/Bytelog.Api/Settings/DefaultIcon/`)은 [Font Awesome](https://fontawesome.com) Free의 feather 아이콘으로 그렸으며 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)을 따른다.
KoPubWorld 글꼴은 저장소에 들어 있지 않고 npm 패키지(`font-kopubworld`)로 받으며, 그 글꼴의 라이선스를 따른다.
