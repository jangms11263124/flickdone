# 라이브러리 비교·선정

새 라이브러리를 들일 때 후보·이유·라이선스를 여기에 적는다 (MR 템플릿 체크리스트).

## 작품 상세 QR — qrcode.react (2026-11-16, FE, S15P31D110-416)

- 선정: [qrcode.react 4.2.0](https://github.com/zpao/qrcode.react). React 19 및 TypeScript를 지원하며 SVG를 직접 렌더링해 브라우저 화면과 인쇄에서 같은 QR을 사용한다. [ISC 라이선스](https://github.com/zpao/qrcode.react/blob/v4.2.0/LICENSE)를 확인했다.
- 비교: `qrcode`는 범용 문자열·이미지 생성에 적합하지만 이번 React 화면에는 비동기 변환·별도 타입 관리 없이 쓰는 SVG 컴포넌트를 선택했다. 외부 QR 이미지 API는 작품 주소를 제3자에게 보내고 네트워크에 의존하므로 사용하지 않는다.
- QR에는 현재 사이트의 공개 작품 상세 주소만 넣고 쿼리·해시·서명 URL을 제외한다. 스캔을 위해 테마와 무관하게 흰 바탕·검정 모듈과 4모듈 여백을 유지한다. 인쇄는 브라우저 기본 기능을 사용하며 인쇄용 라이브러리를 추가하지 않는다.

## 추이 차트 — 외부 라이브러리 없이 직접 SVG (2026-11-10, FE, S15P31D110-83)

| 후보                      | 장점                                                                              | 이번 작업에서의 판단                                                                                | 라이선스  |
| ------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------- |
| 직접 SVG                  | 새 의존성 없음. 디자인 토큰(색·글자)을 그대로 쓰고, 값 표·접근성 이름을 직접 제어 | **선정.** 막대 하나짜리 차트(구간 최대 366개)에 지표·단위만 바뀌어 눈금·막대·말풍선 약 200줄로 충분 | 해당 없음 |
| Recharts 3.10.1           | 축·말풍선·반응형이 기본 제공, React 19 지원                                       | 패키지가 크고(압축 해제 약 7.4MB) 토큰·다크 테마를 직접 덮어써야 함. 차트가 하나뿐이라 제외         | MIT       |
| visx(@visx/xychart 4.0.0) | 저수준 SVG 구성요소라 작고 세밀                                                   | `@react-spring/web` 등 의존성이 따라붙고 조립 코드가 직접 SVG와 비슷해 이점이 작아 제외             | MIT       |

- 패키지 추가 없음. Recharts·visx 버전·라이선스는 npm 패키지 메타데이터로 확인했다(2026-11-10).
- 구현·검증 범위는 [83번 문서](./fe/83-ops-dashboard-trend.md). 차트가 둘 이상으로 늘거나 줌·브러시·여러 계열이 필요해지면 Recharts를 다시 비교한다.

## CI 설정 회귀 검사 — 기존 YAML·glob 도구 직접 선언 (2026-11-06, Infra, S15P31D110-275)

| 후보                            | 판단                                                                        | 라이선스  |
| ------------------------------- | --------------------------------------------------------------------------- | --------- |
| js-yaml 4.3.2 + minimatch 3.1.5 | 기존 검사와 잠금 파일의 버전을 재사용하고 CI 전용 패키지에 직접 선언        | MIT / ISC |
| ESLint 내부 의존성 경유         | 백엔드 전체 개발 의존성이 필요하고 ESLint 내부 구성 변경에 영향을 받아 제외 | 기존 구성 |

`packages/ci-checks`는 비공개 검증 도구이며 서비스 실행 이미지에는 포함하지 않는다.
설치는 기존 pnpm 잠금 파일로 고정하고 설치 스크립트를 실행하지 않는다. 라이선스는 해당 버전 패키지 메타데이터로 확인했다.

## 3D 미리보기 — Three.js + React Three Fiber 선정 (2026-11-05, FE, S15P31D110-48)

| 후보                         | 장점                                                             | 이번 작업에서의 판단                                                    | 라이선스   |
| ---------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------- |
| Three.js + React Three Fiber | React에서 scene·material 수명을 관리하고 필요할 때만 렌더링 가능 | 기존 오리누 테스트 페이지와 같은 구성이라 조작·조명·성능 설정을 재사용  | 모두 MIT   |
| Three.js 직접 사용           | React용 renderer 없이 필요한 코드만 구성                         | Canvas 생성·크기 변경·렌더링·정리를 직접 이어야 해 기존 시제품과 달라짐 | MIT        |
| Babylon.js                   | 엔진·도구·로더가 함께 있는 기능이 풍부한 구성                    | STL·OBJ 하나를 확인하는 범위에 비해 도입·기존 동작 이식 범위가 큼       | Apache-2.0 |

- 패키지: `three` 0.187.0, `@react-three/fiber` 9.8.2, `@types/three` 0.187.0(개발 의존성, MIT). Fiber 9는 React 19와 짝을 맞춘다.
- 참조: [오리누 카메라 테스트 페이지](https://orinu-camera-lab-1019.inchihyeong.chatgpt.site/quote/). 공개 배포 번들에서 Fiber `Canvas`, `OrbitControls`, `frameloop="demand"`, DPR 1~1.5, STL·OBJ 파싱 및 최대 길이 3 정규화를 확인했다. 기존과 같은 조명·회색 레진 재질·카메라 방향을 적용하며, 초기 거리는 화면 비율과 모델 반경으로 계산한다.
- [공식 설치 문서](https://r3f.docs.pmnd.rs/getting-started/installation), [필요할 때만 렌더링](https://r3f.docs.pmnd.rs/advanced/scaling-performance). `OrbitControls`는 Three.js addon을 직접 써 추가 controls 패키지는 들이지 않는다. 실제 형식의 로더와 Canvas는 동적으로 불러온다.
- 형상은 표시용으로만 중심 이동·크기 정규화한다. 화면 치수는 전달받은 `bboxMm`를 그대로 표시한다. MTL·텍스처·OBJ에 적힌 외부 경로는 요청하지 않는다.
- 구현·사용 예시·검증 범위는 [48번 인계 문서](./fe/48-model-viewer.md). API·인증 연결은 -56, 대용량 미리보기 및 첫 표시 3초 검증은 -57 범위다.

## DB 접근 (ORM) — Drizzle 선정 (2026-10-19, BE)

| 기준                                                                                                                                     | Drizzle ORM                                                       | Prisma                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 스키마 정의                                                                                                                              | TypeScript 코드. 마이그레이션 SQL을 생성하고 손으로 고칠 수 있음  | `schema.prisma` 전용 문법. 마이그레이션 SQL 생성·수정 가능              |
| 설계서의 DB 규칙 (행 잠금 `FOR UPDATE SKIP LOCKED`, 부분 unique 인덱스, `INSERT … ON CONFLICT … RETURNING`, `clock_timestamp()`, 트리거) | 쿼리 빌더와 같은 자리에서 타입 안전하게 그대로 씀                 | 대부분 `$queryRaw`로 따로 써야 함 → ORM 호출과 raw SQL이 두 갈래로 갈림 |
| pgvector                                                                                                                                 | `vector` 컬럼 타입·거리 연산 공식 지원                            | `Unsupported("vector")` 선언, 검색은 raw SQL                            |
| 트랜잭션                                                                                                                                 | `db.transaction(tx => …)` 안에서 잠금·조건부 갱신을 순서대로 호출 | 대화형 트랜잭션 지원. raw와 ORM 호출을 섞게 됨                          |
| 실행 모델                                                                                                                                | 얇은 라이브러리(엔진 없음). NestJS provider 하나로 붙임           | 별도 쿼리 엔진 바이너리. 빌드·도커 이미지에 포함                        |
| 타입 안전·생산성                                                                                                                         | 좋음. 조인 결과 타입이 코드에서 따라옴                            | 매우 좋음. 관계 조회(`include`)·Studio·문서가 풍부                      |
| 학습·자료                                                                                                                                | SQL을 알면 바로 읽힘. 국내 자료는 적음                            | 자료 많고 처음 맞추기 쉬움                                              |
| 라이선스                                                                                                                                 | Apache-2.0                                                        | Apache-2.0                                                              |

**선정 이유**: ERD·API 설계서(docs/erd.md·api.md)가 동시성 규칙을 DB 문장 수준(잠금 순서, 조건부 한 문장 갱신, 점유 만료 판정, 부분 unique)으로 정해 두었다. Prisma는 그 대부분을 raw SQL로 우회해야 해서 ORM의 이점이 줄고 코드가 두 갈래로 갈린다. Drizzle은 그 규칙을 타입 안전하게 그대로 옮길 수 있다. Prisma의 장점(자료·관계 조회 편의)은 이 프로젝트의 쿼리 수(설계서 기준 수십 개)에서는 결정적이지 않다.

- 쓰는 패키지: `drizzle-orm`(런타임, Apache-2.0), `drizzle-kit`(마이그레이션 생성·적용, 개발 의존성, MIT), `pg`(드라이버, MIT)
- 함께 정한 것: UUID는 DB 기본값이 아니라 **애플리케이션에서 UUIDv7로 생성**(정의서 9.1 "v7 권장", 시간순 정렬·인덱스 지역성). 마이그레이션은 `backend/drizzle/`에 커밋하고 `pnpm --filter backend db:migrate`로 적용

## 환경변수 검증 — zod (2026-10-19, BE)

- 후보: `class-validator`(Nest 기본 예제), `joi`, `zod`
- 선정: `zod`(MIT). 스키마에서 타입이 바로 나오고(`z.infer`) API 요청 검증에도 같은 라이브러리를 쓸 수 있음. `class-validator`는 DTO 클래스·데코레이터가 필요해 환경변수에는 과함

## AI 평가 시제품의 JSON Schema 검증 — Ajv (2026-10-20, AI)

- 후보: Ajv, 기존 zod로 계약 재작성
- 선정: `ajv` 8.20.0 (MIT). 인계 JSON Schema를 읽어 검증하고, 모델 전송용 스키마와 내부 검증을 구분하는 기존 시제품을 보존한다. zod로 계약을 다시 정의할 경우 별도 정의 사이의 동기화 검증이 필요하다. 백엔드의 환경변수용 zod 선정은 유지한다.
- 적용 범위: `AI/ai_mvp` 평가 패키지. 실제 NestJS 모듈 연결은 별도 합의한다.
- 개발 의존성: TypeScript 5.9.3 (Apache-2.0), `@types/node` 24.19.2 (MIT), Prettier 3.4.2 (MIT). FE·BE의 현재 해석 버전과 같은 TypeScript 5.9.3을 고정한다. 컴파일·Node 기본 테스트 러너·루트 포맷 설정을 사용한다. SQLite와 HTTP는 Node 24 기본 모듈이다.
- 기존 Python 채점 규칙은 TypeScript로 이식하고 과거 응답의 사례별 전체 성적 동일성을 확인한다. 새 Python 런타임 의존성은 추가하지 않는다.

## 인증 토큰·비밀번호 해시 (2026-10-20, BE)

- JWT: `@nestjs/jwt`(MIT, 내부적으로 `jsonwebtoken`). 후보 `jose`는 v6부터 ESM 전용이라 CommonJS 백엔드·Jest와 맞추기 번거로움. NestJS 모듈로 바로 붙고 HS256만 허용하도록 설정
- 비밀번호 해시: 새 라이브러리 없이 Node 내장 `crypto.scrypt`. `bcrypt`·`argon2`는 네이티브 빌드가 필요해 pnpm 빌드 스크립트 허용·도커 이미지가 번거로움
- 쿠키: `cookie-parser` 없이 Cookie 헤더를 직접 읽음(쿠키 2개뿐). 쿠키 쓰기는 Express 내장 `res.cookie`

## UI 컴포넌트 — shadcn/ui 선정 (2026-10-20, FE)

| 기준                 | shadcn/ui (Radix + Tailwind)                                   | Radix Primitives만                      | MUI                                                                    |
| -------------------- | -------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------- |
| 들여오는 방식        | CLI로 컴포넌트 코드를 레포에 복사. 우리 코드라 바로 수정       | 동작만 있는 부품. 모양은 전부 직접 작성 | npm 패키지. 테마를 덮어써서 바꿈                                       |
| 디자인 맞추기        | Tailwind 클래스·CSS 변수라 디자인 토큰(`--sf-*`)을 그대로 연결 | 같음. 대신 스타일을 처음부터 작성       | Material 디자인이 기본. 알약 버튼·상태 배지로 바꾸려면 덮어쓰기가 많음 |
| 접근성               | Radix 기반(키보드·포커스·ARIA)                                 | 같음                                    | 좋음                                                                   |
| 프로젝트 설정과 궁합 | Tailwind v4 · React 19 지원                                    | 같음                                    | Tailwind와 스타일 방식이 두 갈래로 갈림                                |
| 아이콘               | lucide-react (디자인 시스템과 같은 Lucide)                     | 별도 선택                               | 자체 아이콘                                                            |
| 라이선스             | MIT                                                            | MIT                                     | MIT                                                                    |

**선정 이유**: 화면 모양은 디자인 시스템(design-system-samsung) 토큰으로 직접 맞춰야 하고, 접근성(정의서 11장 P1)은 기본으로 챙기고 싶다. shadcn/ui는 Radix의 동작·접근성 위에 Tailwind 스타일을 얹은 코드를 레포에 복사해 오는 방식이라 두 가지를 다 만족한다. MUI는 Material 디자인을 걷어내는 비용이 크다.

- 설정: shadcn CLI 4.22.1, `--base radix --preset nova`(`frontend/components.json`). 색·모서리·글꼴은 `src/styles/globals.css`에서 shadcn 이름을 디자인 토큰에 연결해 프리셋 기본값을 쓰지 않는다
- 쓰는 패키지: `radix-ui`(MIT), `class-variance-authority`(Apache-2.0), `cn`(MIT, shadcn 팀의 `clsx`+`tailwind-merge` 대체), `lucide-react`(ISC), `tw-animate-css`(MIT), `shadcn`(MIT, 공용 variant·애니메이션 CSS `shadcn/tailwind.css`를 쓰기 위해 의존성으로 둠)

## 글꼴 — Pretendard 선정 (2026-10-20, FE)

- 후보: Pretendard Variable(디자인 시스템에 포함), Noto Sans KR(Google Fonts)
- 선정: Pretendard Variable v1.3.9 (SIL OFL 1.1). 디자인 시스템의 unicode-range 서브셋 3개(라틴 120KB · 자주 쓰는 한글 400KB · 나머지 한글 1.3MB)를 `frontend/src/assets/fonts/`에 두고 우리 서버에서 제공한다. 화면에 쓰인 글자가 있는 조각만 받는다. 외부 CDN에 의존하지 않고, 한글·영문·숫자를 같은 글꼴로 맞춘다. 라이선스 파일을 함께 둔다
- `next/font/local`은 파일마다 다른 `unicode-range`를 줄 수 없어서, 디자인 시스템의 `@font-face`(`pretendard.css`)를 전역 CSS에서 불러온다

## 고정폭 글꼴 — JetBrains Mono 선정 (2026-11-03, FE)

- 후보: Consolas(기존 토큰), JetBrains Mono, D2Coding
- 선정: JetBrains Mono Variable (SIL OFL 1.1, `@fontsource-variable/jetbrains-mono` 5.3.0의 라틴 40KB · 라틴 확장 15KB 서브셋. 화면에 쓰인 글자가 있는 조각만 받는다). Consolas는 Windows에만 있어 macOS·휴대폰에서는 다른 글꼴로 보인다. JetBrains Mono는 `0/O`, `1/l/I` 모양이 뚜렷해 파일명·견적번호를 읽기 쉽다. D2Coding은 한글까지 들어 있지만 웹 글꼴이 크고 영문이 Pretendard와 덜 어울린다
- 파일은 Pretendard처럼 `frontend/src/assets/fonts/`에 두고 `jetbrains-mono.css`를 전역 CSS에서 불러온다. npm 의존성은 늘리지 않는다
- 토큰 순서: `"JetBrains Mono Variable", Consolas, ui-monospace, "Pretendard Variable", monospace`. 한글은 고정폭 글꼴에 없으므로 Pretendard로 보인다

## 화면 표시 규칙 (2026-10-20, FE)

- 금액: `84,000원`(천 단위 쉼표 + 원). `₩`·`KRW` 표기는 쓰지 않는다. 데이터는 정수 + `currency`(정의서 9.2)로 두고, 화면 표시는 공통 함수 하나로만 만든다(영문 지원 P2 때 여기만 바꾼다). 금액·수량에는 `tabular-nums`.
- 견적번호·주문번호·파일명: 글자를 하나씩 읽어야 하는 값이라 `font-mono`(JetBrains Mono, 한글은 Pretendard). 문장 속 파일명(안내·오류 문구)은 본문 글꼴 그대로 둔다. (2026-11-03)
- 견적 단계 표시: 02~05 화면 위에 단계 표시(1 파일 업로드·요청 ~ 5 주문 확정)를 두고, 금액 옆 상태 배지도 함께 쓴다. 화면 주소를 02~05로 나눴기 때문(docs/screens.md). 디자인 시스템 v1.2.1의 "단계 표시 없음"에서 바꿨다.

## OpenAPI 문서 — @nestjs/swagger (2026-10-20, BE)

- 방식: 명세 파일을 따로 쓰지 않고 **코드에서 자동 생성**(팀 결정). 수정할 곳이 코드 하나라 명세와 어긋나지 않음
- `@nestjs/swagger`(MIT): NestJS 컨트롤러·라우트에서 문서를 만들고 `/api/docs` 화면 제공
- DTO 클래스 대신 요청 검증에 쓰는 **zod 스키마**를 `z.toJSONSchema()`(zod 4 내장)로 바꿔 넘김 → class-validator·class-transformer 불필요
- 딸려 오는 `@scarf/scarf`(swagger-ui-dist의 사용 통계 전송) 설치 스크립트는 `pnpm-workspace.yaml`에서 막음

## 금액 계산 — decimal.js (2026-10-21, BE)

- 후보: `decimal.js`, `big.js`, JS 기본 `number`
- 선정: `decimal.js`(MIT). 계산 공식 문서 2장이 금액을 Decimal로 계산하도록 정함. `number`는 소수 오차로 402.5원이 402.4999…가 되어 1원이 틀림
- 반올림 방식(0.5 이상 올림)·올림·내림·나눗셈을 지원하고 타입 정의가 포함됨. `big.js`는 더 작지만 공식 문서가 예시로 정한 decimal.js를 따름

## 전역 상태 — Zustand 선정 (2026-10-21, FE)

- 후보: React Context, Zustand(노션 기술 스택), Redux Toolkit
- 선정: `zustand` 5.0.15 (MIT). 로그인 상태처럼 여러 화면(고객 헤더·백오피스·로그인 필요 화면)이 같이 보는 값만 담는다. Provider 없이 쓰고, React 밖(토큰 갱신 실패 알림 등)에서도 `setState`로 바꿀 수 있다. Context는 값이 바뀌면 그 아래 전체가 다시 그려지고, Redux Toolkit은 이 정도 상태에 설정이 많다
- 서버 데이터(견적·주문 목록)는 여기에 담지 않는다

## 테스트 — Vitest 선정 (2026-10-21, FE)

- 후보: Vitest, Jest(백엔드가 사용)
- 선정: `vitest` 4.1.12 (MIT, 개발 의존성). TypeScript·ESM·`@/` 경로를 설정 몇 줄(`frontend/vitest.config.mts`)로 그대로 읽는다. Jest는 ESM인 Next.js 프론트에서 변환기(ts-jest·babel)와 경로 설정이 따로 필요하다. 5.x는 막 나와서 오래 쓰인 4.x 최신 패치를 쓴다
- `client-only`(MIT): 로그인 토큰을 다루는 모듈(`src/lib/api`)을 서버 컴포넌트에서 import하면 빌드를 실패시키는 표시. Next.js가 타입을 갖고 있어 설치는 선택이지만, vitest처럼 Next 밖에서 모듈을 불러올 때 필요해 설치

## 훅·컴포넌트 테스트 — jsdom · Testing Library 선정 (2026-10-29, FE)

- 후보: jsdom, happy-dom / Testing Library, 훅 로직을 React 밖 모듈로 빼서 node에서 시험
- 선정: `jsdom` 30.1.3 · `@testing-library/react` 16.3.3 · `@testing-library/dom` 10.4.2 (모두 MIT, 개발 의존성). 응답 순서에 따라 결과가 갈리는 훅(`use-draft-quote`의 저장 · 다시 읽기)을 가짜 백엔드(`src/lib/api/test-backend.ts`)로 실제 그대로 돌려 본다. 로직만 빼서 시험하면 훅이 그 조각을 잘못 이어 붙인 실수는 잡지 못한다. happy-dom은 더 빠르지만 jsdom이 표준 구현에 더 가깝고 Testing Library 예제의 기준이다. `@testing-library/dom`은 `@testing-library/react`의 peer 의존성
- 기본 환경은 그대로 `node`다. DOM이 필요한 테스트 파일만 첫 줄에 `// @vitest-environment jsdom`을 적는다(나머지 테스트는 지금 속도 그대로)

## 접근성 자동 점검 — axe-core 선정 (2026-11-09, FE, S15P31D110-88)

- 후보: axe-core, jest-axe · vitest-axe(axe-core를 감싼 단언 모듈), 브라우저 확장만 쓰는 수동 점검
- 선정: `axe-core` 4.14.0 (MPL-2.0, 개발 의존성). 화면 · 대화상자를 jsdom 테스트에서 돌려 레이블 · 이름 · 역할 · ARIA 연결 회귀를 막는다(`frontend/src/lib/test-axe.ts`, 기준은 ui-rules 10.5와 같은 WCAG 2.1 A · AA + best-practice). 이미 `eslint-config-next`가 `eslint-plugin-jsx-a11y`를 거쳐 같은 4.14.0을 설치하고 있어 새로 받는 코드는 없고, 직접 의존성으로 올려 버전을 고정했다. 감싼 모듈(jest-axe 등)은 쓰지 않고 `axe.run` 호출을 직접 두었다. 필요한 것은 규칙 선택과 실패 문구뿐이라 50줄 안이고, axe-core 버전을 우리가 직접 고정한다. MPL-2.0은 파일 단위 카피레프트라 수정 없이 개발 의존성으로 쓰는 것은 문제없다
- jsdom은 배치를 계산하지 못해 색 대비 · 스크롤 영역 · 누르는 영역 규칙은 끄고(도구에 이유를 적음) 브라우저 실측과 토큰 계산으로 따로 본다

## API 타입 생성 — openapi-typescript 선정 (2026-10-22, FE)

- 후보: openapi-typescript, orval, openapi-generator
- 선정: `openapi-typescript` 7.13.0 (MIT). 백엔드 OpenAPI 명세에서 **타입만** 만들고 실행 코드는 만들지 않아, 토큰 갱신·재시도를 처리하는 기존 `apiRequest`를 그대로 쓴다. orval·openapi-generator는 요청 함수까지 만들어 우리 요청 모듈과 겹친다
- 설치하지 않고 `pnpm dlx`로 버전을 고정해 실행한다(`frontend/scripts/generate-api-types.mjs`). 설치하면 워크스페이스 lockfile에서 백엔드 의존성(supports-color peer)까지 바뀌기 때문. 생성 파일은 `prettier@3.6.2`(pnpm dlx)로 저장소 `.prettierrc` 형식에 맞춘다

## 메일 발송 — nodemailer, 로컬 수집기 Mailpit (2026-10-23, BE)

- 후보: `nodemailer`, 메일 서비스 SDK(SES·SendGrid 등), 직접 SMTP 구현
- 선정: `nodemailer` 10.0.16 (MIT-0, 의존성 없음, 타입 포함). 정의서가 알림을 이메일로 정했고 발송처가 아직 정해지지 않아, 어느 메일 서버든 `SMTP_URL` 하나로 붙는 SMTP 방식을 쓴다. 서비스 SDK는 그 서비스에 묶인다
- 로컬은 `axllent/mailpit` v1.31.4 컨테이너(MIT)가 SMTP로 받아 웹 화면(http://localhost:8025)에 보여 준다. 실제 주소로 나가지 않아 개발 중 초대 메일을 안전하게 확인할 수 있다

## 견적서·주문서 PDF — pdfkit, 글꼴 나눔고딕 (2026-11-05, BE)

- 후보: `pdfkit`, `pdfmake`(pdfkit 위의 선언형 표), `pdf-lib`, 브라우저 렌더링(Puppeteer)
- 선정: `pdfkit` 0.20.2 (MIT, 의존성 fontkit·linebreak·fflate 등 모두 MIT) + `@types/pdfkit` 0.17.7. TTF를 넣고 쓴 글자만 담는다(서브셋). Puppeteer는 서버 이미지에 Chromium이 필요하고, `pdf-lib`은 줄바꿈·글자 폭 계산이 없다. 표는 쪽마다 제목 줄을 다시 그리려고 직접 그린다(`pdfkit` 표는 쪽이 넘어가도 제목 줄을 반복하지 않음)
- 글꼴: 나눔고딕 Regular·Bold (SIL OFL 1.1, `backend/src/documents/assets/`, 라이선스 `OFL.txt` 함께). 서버 이미지(Debian slim)에 한글 글꼴이 없어 파일을 넣는다. 맑은 고딕은 Microsoft 글꼴이라 파일을 저장소·이미지에 넣어 배포할 수 없다(글꼴 안 사용권 문구). FE의 Pretendard는 화면용 `unicode-range` 조각이라 PDF 한 글꼴로 쓸 수 없다

## 파일 저장소 — AWS SDK v3 (2026-10-26, BE)

- 후보: AWS SDK v3(`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`), `minio` npm 패키지
- 선정: AWS SDK v3 3.1156.0 (Apache-2.0). 운영 KakaoCloud Object Storage·로컬 MinIO 모두 S3 호환이라 주소(`STORAGE_ENDPOINT`)만 바꿔 붙는다. 서명 PUT에 `Content-Type`과 크기를 함께 고정할 수 있다(docs/api.md upload-url). `minio` 패키지의 서명 PUT은 크기를 고정하지 못한다
- 주의: presigner는 기본으로 `content-type`을 서명에서 빼므로 `signableHeaders`로 명시한다. 기본 체크섬 계산(`WHEN_SUPPORTED`)은 서명 PUT URL에 빈 본문의 체크섬을 붙여 브라우저 업로드를 깨뜨리므로 `WHEN_REQUIRED`로 둔다
- 로컬 MinIO: 공식 이미지(`minio/minio`, `quay.io/minio/minio`)는 2026-10 현재 받을 수 없다. compose 구성은 인프라 담당이 정한다(infra/README.md)

## 기하 측정·메시 검사 — trimesh·Open3D 조사 제안 (2026-10-25 재확인, AI)

- 상태: S15P31D110-24의 문서 비교 결과. 운영 의존성을 추가하거나 성능 비교를 완료한 선정은 아니다. 상세는 [24번 조사](ai/24-mesh-dfm-research.md)를 따른다.
- 104번의 기본 측정 후보: `trimesh` + NumPy. STL/OBJ 로딩과 bbox·면적·조건부 부피를 우선 구현한다. API에 숫자가 있어도 열린 메시의 부피를 유효하다고 보지 않는다.
- 107번 이후 보완 후보: Open3D의 비매니폴드/자기교차 검사와 RaycastingScene. 두께·피처·밀폐 공동에는 자체 정의·표본/해상도·오차 검증이 추가로 필요하다. trimesh에도 `proximity.thickness`가 있으므로 “두께 API 없음”으로 분류하지 않는다.
- 기본 측정은 CPU에서 시작한다. 광선 가속기나 Open3D는 필요성·배포 호환성을 확인한 뒤 별도 도입한다. 조사 단계에서는 Python 환경·기존 pnpm 의존성을 변경하지 않는다.
- 문서 표기: trimesh 5.2.0, Open3D release 문서 0.19.0/공식 최신 릴리스 0.20.0. 설치한 버전이 아니라 2026-10-25에 열람한 자료의 표기다. 104/107에서 실행 버전을 고정한 후 예제를 재확인한다.
- 라이선스: [trimesh MIT](https://pypi.org/project/trimesh/), [Open3D MIT](https://raw.githubusercontent.com/isl-org/Open3D/v0.20.0/LICENSE), [NumPy BSD-3-Clause](https://numpy.org/doc/stable/license.html). 선택 의존성은 도입 시 따로 확인한다.

## 기본 기하 측정 — 104번 실행 버전 (2026-10-26, AI)

- 설치·검증: Python 3.12.12, trimesh 5.2.0(MIT), NumPy 2.3.4(BSD-3-Clause). 개발 검사만 Ruff 0.14.2(MIT)를 사용하며 Python requirements에 버전을 고정한다. 기존 24번 조사의 후보 버전 표기와 실제 실행 버전을 구분한다.
- 공식 STL 100개를 CSV 반올림 기준과 대조하고 합성 OBJ·단위·오류 입력을 시험했다. 기본 수치의 조건부 유효성을 검사하며 DFM·두께·공동 정확도나 Open3D와의 성능 비교 결과는 아니다. Open3D·광선 가속기·새 pnpm 의존성은 추가하지 않았다.
- 재현·한계·데이터 사용 조건: [104번 README](../AI/mesh_measurement/README.md), [검증 기록](ai/104-basic-measurement.md).

## 메시 검사·제한 수리 — 107번 실행 버전 (2026-10-27, AI)

- Open3D 0.19.0(MIT): `is_edge_manifold`·`is_vertex_manifold`·`is_self_intersecting`의 실제 검사에 사용한다. 24번의 후보 조사 이후 Windows Python 3.12에서 실행 검증한 버전이며 최신 버전이라는 뜻은 아니다. trimesh만으로 비매니폴드·자기교차 전체 검사가 끝났다고 표시하지 않기 위해 도입했다.
- SciPy 1.16.3(BSD-3-Clause)·NetworkX 3.5(BSD-3-Clause): trimesh의 연결/법선 처리와 작은 경계 구멍 수리에 필요해 추가했다. 실제 설치 배포물의 라이선스와 함께 보존해야 한다.
- 추가 의존성은 `requirements-inspection.txt`에 분리한다. Open3D 배포물은 UI 관련 간접 의존성도 설치하지만 이 구현에서 웹·렌더링·원격 자산 읽기를 사용하지 않는다. Linux 배포 이미지·메모리·동시 실행 성능은 별도 검증해야 한다. NumPy·trimesh·pnpm 버전은 변경하지 않았다.
- 선정 근거·수리 범위·오버행 기준·미확정 계약: [107번 안내](ai/107-mesh-inspection.md). 단순 체적 함수와 Open3D의 성능 우열을 입증한 벤치마크는 아니다.

## Python 분석 워커 실행 기반 — BE160 (2026-10-27)

- PostgreSQL: `psycopg[binary]` 3.2.12(LGPL-3.0). 기존 Drizzle 스키마에 직접 연결하며 원자 점유·조건부 갱신·트랜잭션·NOTIFY를 사용한다. 별도 ORM/DB/마이그레이션 체계를 만들지 않는다. binary 배포는 개발 설치 편의를 위한 선택이며 배포 이미지의 라이선스 고지·동봉 라이브러리도 인프라가 확인한다.
- Object Storage: `boto3` 1.40.61(Apache-2.0). 기존 S3 호환 버킷을 쓰고 원본 스트리밍·크기 제한·고정 키 업로드를 수행한다. 직접 S3 서명을 구현하지 않는다.
- 큐: `httpx` 0.28.1(BSD-3-Clause)로 KakaoCloud Pub/Sub v2 REST Pull/ACK를 호출한다. KakaoCloud 인증 헤더·Base64 메시지·구독 ID 규격을 따르며 Google Pub/Sub SDK나 에뮬레이터가 그대로 호환된다고 가정하지 않는다. HTTPS·시간 제한·리다이렉트 금지를 적용한다.
- 개발 검사는 기존 AI와 같은 `ruff` 0.14.2(MIT)를 사용한다. 의존성은 `backend/worker/requirements*.txt`로 분리하며 pnpm 의존성·AI 측정 의존성을 변경하지 않는다.

## 벽 두께 — 108번 잠정 측정 프로파일 (2026-10-27, AI)

- 기존 Open3D 0.19.0의 RaycastingScene으로 안쪽 법선 광선의 첫 교차 면을 찾고 원본 float64 좌표로 거리를 재계산한다. NumPy로 면적 기반 표본의 하위 1%를 구한다. 설치 버전·새 의존성·자기교차 검사 상한은 변경하지 않는다.
- trimesh의 ray/max_sphere 두께 API도 검토했으나 현재 환경에서는 선택 의존성 누락으로 실행되지 않았다. 실행 성능 우열을 입증한 비교로 보고하지 않는다. 향후 최대 내접구 방식과 측정 의미·곡면 차이를 비교할 수 있다.
- 실제 최솟값·모든 제조 형상의 정확도를 보장하는 선정이 아니다. 표본·방향·경계 근접 오차의 한계, 공식 설계 참고값과 실제 다각형 메시 차이 및 팀 채택 미확정 사항은 [108번 설명](ai/108-wall-thickness.md)을 따른다.

## 자연어 3D 출력용 정리·정밀 편집 — 212번 CPU 단계 (2026-10-31, AI)

- 격자 표면 추출: `scikit-image` 0.26.0(BSD-3-Clause)의 marching cubes. 생성·편집 결과를 격자로 닫은 뒤 표면을 만든다. 면 수는 단순화 대신 표본 간격(step)으로 줄인다. 단순화(manifold3d)는 서비스 검사가 고치지 못하는 자기교차를 만들어 쓰지 않는다(외부 실험 24번).
- 정밀 편집 불리언: `manifold3d` 3.5.4(Apache-2.0). 구멍 빼기·고리 합치기 결과가 닫힌 메시로 나오고 조각 수를 확인할 수 있다.
- 두께 측정·DFM 미리 판정은 기존 Open3D 0.19.0과 `AI/mesh_measurement`를 그대로 쓴다. NumPy·SciPy·trimesh 버전은 바꾸지 않았다. 의존성은 `AI/nl3d_cpu/requirements*.txt`로 분리했고 pnpm 의존성은 없다.
- 외부 실험(SSAFY L40S, 16개 사례)에서 고른 조합이며 대체 라이브러리와의 성능 비교 벤치마크는 아니다. 근거와 남은 한계는 [212번 안내](ai/212-nl3d-cpu-stage.md)에 있다.

## 중앙 로그 수집 — 303번 초기 구성 (2026-11-10, Infra)

- Grafana 13.3.0: Loki와 연결된 로그 조회 UI. [AGPL-3.0](https://github.com/grafana/grafana/blob/v13.3.0/LICENSE).
- Loki 3.7.9: 단일 인스턴스·파일시스템 저장, Compactor 7일 보관. [AGPL-3.0](https://github.com/grafana/loki/blob/v3.7.9/LICENSE).
- Alloy 1.21.3: Docker 로그 수집·라벨·전송 전 필터를 한 프로세스에서 처리한다. [Apache-2.0](https://github.com/grafana/alloy/blob/v1.21.3/LICENSE).
- Caddy 2.11.9: HTTPS 자동 인증서와 로그 push 전용 Basic 인증. 수집 호스트는 기존 앱 Nginx와 분리됐고 인증서 갱신 도구를 별도로 운영하지 않기 위해 선택했다. [Apache-2.0](https://github.com/caddyserver/caddy/blob/v2.11.9/LICENSE).
- Prometheus·분산 Loki·Object Storage·새 앱 라이브러리는 추가하지 않았다. 로그 발생량·보관 기간에 따른 비용과 성능 비교는 미측정이다. 이미지 버전은 공식 릴리스에서 확인 후 고정했다.
- 실제 실행 명령·Docker 소켓 권한·마스킹 한계·보관 및 검증 범위는 [로그 수집 안내](../infra/logging/README.md)에 기록한다.

## 인프라 메트릭 수집 (S15P31D110-315)

- Prometheus 3.16.0: Apache-2.0. 메트릭 저장·PromQL·remote write 수신. 기존 Loki는 로그 저장용이므로 별도 사용.
- Blackbox Exporter 0.29.1: Apache-2.0. 공개 HTTPS 응답과 인증서 검사.
- 호스트·컨테이너 수집은 기존 Alloy의 node_exporter·cAdvisor 구성요소를 사용한다. 권한·운영 한계는 infra/logging/METRICS.md 참조.
