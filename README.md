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
| 태그 | 소문자로 정규화, 최대 10개 |
| 파일 | 먼저 업로드한 뒤 엔트리에 첨부. 서버가 바이트를 직접 검사해 형식을 판정한다(sniffing). 이미지만 인라인, 나머지는 다운로드 |
| 레퍼런스 | 다른 엔트리 또는 외부 http(s) URL. 역참조("이 엔트리를 참조한 글")를 보여준다 |

### 공개 범위(visibility)

| | 목록 | 링크로 접근 | 비고 |
| --- | --- | --- | --- |
| 공개 `public` | O | O | 기본값 |
| 링크공개 `unlisted` | X | O | 퍼멀링크는 추측 불가능한 랜덤 ID(base62 12자, 약 71비트) |
| 보호됨 `protected` | O (제목, 태그만) | O (암호문) | 브라우저에서 암호화와 복호화 |
| 비공개 `private` | X | 작성자만 | 다른 사람에게는 존재 자체가 404 |

판정은 **조상 체인 전체**로 한다. 남의 비공개 엔트리 아래에 있는 댓글은 보이지 않는다.
링크공개 엔트리와 그 아래 댓글은 링크로만 보이고, 역참조 목록에는 나오지 않는다.
스레드 안의 링크공개 또는 비공개 댓글은 그 하위 댓글까지 함께 숨겨진다.

### 보호된 엔트리 암호화

서버는 비밀번호, 키, 평문을 **전혀 받지 않는다**. 저장하는 것은 `salt`, `iterations`,
`iv`, `ciphertext`뿐이다.

```
key     = PBKDF2-HMAC-SHA256(password, salt 16B, 600,000회)  → AES-256
payload = AES-256-GCM(key, iv 12B, JSON{title?, body, references, files}, aad="bytelog:entry:v1")
file    = AES-256-GCM(파일마다 랜덤 키, ...)   ← 그 키는 payload 안에 들어 있다
```

- 복호화는 WebCrypto로 비동기 처리한다. 틀린 비밀번호는 GCM 태그 검증에서 걸러진다.
- 첨부파일은 파일마다 키가 따로 있다. 비밀번호를 바꿀 때 payload만 다시 암호화하면 된다.
- 보호된 엔트리 아래의 댓글은 반드시 `protected`(또는 `private`)여야 한다(서버가 강제한다).
  UI는 스레드를 연 비밀번호로 댓글을 자동 암호화하고 자동으로 연다.
- 서버는 암호문을 검증할 수 없다. 그래서 복호화된 payload는 브라우저에서 다시 검증한다
  (http(s) URL만 허용, 길이 제한 등).
- **알아둘 점**: 암호문은 누구나 받을 수 있으므로, 약한 비밀번호는 오프라인 대입 공격에
  노출된다. 반복 횟수(60만 회)는 그 비용을 높일 뿐 막지는 못한다.

## 인증과 로그인 제한

- 비밀번호 해시: **Argon2id**. PHC 문자열(`$argon2id$v=19$m=19456,t=2,p=1$…`)로 저장하고,
  파라미터가 바뀌면 로그인 성공 시 다시 해싱한다. libargon2(argon2-cffi)와의 호환을
  테스트로 확인한다.
- 첫 가입자가 관리자다. 새 글은 관리자만 쓰고(`Blog:OnlyAdminsCanPost`), 댓글은 가입자
  누구나 쓸 수 있다.
- **로그인 제한(Redis)**: 15분 윈도우 안에서 앞선 실패가 n번이면 n×3초를 기다린 뒤에
  검증한다(0, 3, 6, 9, 12초). **5번째 실패에서 해당 IP를 30분 차단**한다(`429` +
  `Retry-After`).
  - 시도는 실패할 때가 아니라 *시작할 때* Lua 스크립트로 원자적으로 센다. 그래서 병렬 요청
    20개를 보내도 정확히 5개만 비밀번호 검증까지 간다(테스트로 확인).
  - IPv6는 /64 단위로 묶는다. Redis 장애 시에는 로그인을 막는다(fail-closed).
- CSRF: `SameSite=Strict` 쿠키에 더해, 상태를 바꾸는 모든 `/api` 요청에
  `X-Bytelog-Request` 헤더를 요구한다.

### ⚠️ 클라이언트 IP와 리버스 프록시

로그인 제한은 클라이언트 IP 기준이다. **Next.js의 rewrite 프록시는 `X-Forwarded-For`를
설정하지 않는다.** 그래서 Next를 직접 노출하면 다음 문제가 생긴다(직접 재현해 확인했다).

- 클라이언트가 보낸 `X-Forwarded-For`가 그대로 전달되어 제한을 우회할 수 있다.
- 헤더가 없으면 모든 사용자가 같은 IP로 보여서, 한 명이 전체를 잠글 수 있다.

그래서 운영에서는 `deploy/Caddyfile`처럼 **엣지 프록시가 `/api/*`를 API로 직접** 보낸다.
API는 `ReverseProxy:KnownProxies`/`KnownNetworks`에 등록된 프록시의 헤더만 믿는다.
API와 Next.js는 외부에 직접 노출하지 않는다. 개발 환경(Next rewrite)은 위조가 가능하다는
점을 감안하고 쓴다.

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
rewrite로 고정된다.

## 테스트

```sh
cd backend && dotnet test                     # 단위: Argon2id(libargon2 호환), 텍스트 정규화, 검증 규칙
python tests/smoke/api_smoke.py               # API E2E 70개 항목(빈 DB 필요) — tests/smoke/README.md
cd tests/e2e && npm install && npm test       # 브라우저 E2E 28개 항목(Chrome headless)
node --no-warnings tests/crypto/roundtrip.ts | tail -1 | python tests/crypto/crosscheck.py
                                              # 브라우저 암호화를 pyca/cryptography로 교차 복호화
```

## 폰트와 아이콘

- UI: **KoPubWorld 돋움**, 본문: **KoPubWorld 바탕**. `font-kopubworld` npm 패키지의 woff2를
  `next/font/local`로 셀프호스팅한다(제3자 CDN을 쓰지 않음). 파일이 굵기별로 2–3MB라
  두 굵기(Medium, Bold)만 쓰고 preload하지 않는다.
  저작권은 문화체육관광부와 한국출판인회의에 있으며, 무료 사용과 임베딩이 허용된다.
  다만 woff2는 원본(OTF)을 변환한 것이라 약관상 "수정본"(제2조④)에 해당한다.
  공개 운영 전에 최신 약관을 공식 배포처에서 확인할 것.
- 아이콘: Font Awesome Free(SVG, `@fortawesome/react-fontawesome`).

## 남은 일 / 알려진 제약

- **.NET 10 (최신 LTS)**: 개발 머신에 .NET 9 SDK만 있어 `net9.0`으로 만들었다(Npgsql 9.x 고정).
  .NET 10 SDK를 설치한 뒤 `TargetFramework`를 `net10.0`으로 바꾸고 패키지를 올리면 된다.
- 비공개이거나 없는 엔트리는 not-found 화면과 `noindex`를 내지만 HTTP 상태는 200이다.
  Next.js Cache Components에서는 요청 시점의 판단이 스트리밍 이후에 실행되기 때문이다
  (Next.js 문서에 명시된 동작).
- 엔트리에서 떨어진 업로드 파일(고아 파일)을 정리하는 작업이 없다.
- 세션 무효화(비밀번호 변경 시 기존 쿠키 폐기)와 Data Protection 키 영속화(다중 인스턴스)는
  아직 없다.
- 한글 폰트 서브셋(unicode-range 분할)을 하면 첫 로딩이 크게 줄어든다.
