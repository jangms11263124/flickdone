# 라이브러리 비교·선정

새 라이브러리를 들일 때 후보·이유·라이선스를 여기에 적는다 (MR 템플릿 체크리스트).

## DB 접근 (ORM) — Drizzle 선정 (2026-10-19, BE)

| 기준 | Drizzle ORM | Prisma |
|---|---|---|
| 스키마 정의 | TypeScript 코드. 마이그레이션 SQL을 생성하고 손으로 고칠 수 있음 | `schema.prisma` 전용 문법. 마이그레이션 SQL 생성·수정 가능 |
| 설계서의 DB 규칙 (행 잠금 `FOR UPDATE SKIP LOCKED`, 부분 unique 인덱스, `INSERT … ON CONFLICT … RETURNING`, `clock_timestamp()`, 트리거) | 쿼리 빌더와 같은 자리에서 타입 안전하게 그대로 씀 | 대부분 `$queryRaw`로 따로 써야 함 → ORM 호출과 raw SQL이 두 갈래로 갈림 |
| pgvector | `vector` 컬럼 타입·거리 연산 공식 지원 | `Unsupported("vector")` 선언, 검색은 raw SQL |
| 트랜잭션 | `db.transaction(tx => …)` 안에서 잠금·조건부 갱신을 순서대로 호출 | 대화형 트랜잭션 지원. raw와 ORM 호출을 섞게 됨 |
| 실행 모델 | 얇은 라이브러리(엔진 없음). NestJS provider 하나로 붙임 | 별도 쿼리 엔진 바이너리. 빌드·도커 이미지에 포함 |
| 타입 안전·생산성 | 좋음. 조인 결과 타입이 코드에서 따라옴 | 매우 좋음. 관계 조회(`include`)·Studio·문서가 풍부 |
| 학습·자료 | SQL을 알면 바로 읽힘. 국내 자료는 적음 | 자료 많고 처음 맞추기 쉬움 |
| 라이선스 | Apache-2.0 | Apache-2.0 |

**선정 이유**: ERD·API 설계서(docs/erd.md·api.md)가 동시성 규칙을 DB 문장 수준(잠금 순서, 조건부 한 문장 갱신, 점유 만료 판정, 부분 unique)으로 정해 두었다. Prisma는 그 대부분을 raw SQL로 우회해야 해서 ORM의 이점이 줄고 코드가 두 갈래로 갈린다. Drizzle은 그 규칙을 타입 안전하게 그대로 옮길 수 있다. Prisma의 장점(자료·관계 조회 편의)은 이 프로젝트의 쿼리 수(설계서 기준 수십 개)에서는 결정적이지 않다.

- 쓰는 패키지: `drizzle-orm`(런타임, Apache-2.0), `drizzle-kit`(마이그레이션 생성·적용, 개발 의존성, MIT), `pg`(드라이버, MIT)
- 함께 정한 것: UUID는 DB 기본값이 아니라 **애플리케이션에서 UUIDv7로 생성**(정의서 9.1 "v7 권장", 시간순 정렬·인덱스 지역성). 마이그레이션은 `backend/drizzle/`에 커밋하고 `pnpm --filter backend db:migrate`로 적용

## 환경변수 검증 — zod (2026-10-19, BE)

- 후보: `class-validator`(Nest 기본 예제), `joi`, `zod`
- 선정: `zod`(MIT). 스키마에서 타입이 바로 나오고(`z.infer`) API 요청 검증에도 같은 라이브러리를 쓸 수 있음. `class-validator`는 DTO 클래스·데코레이터가 필요해 환경변수에는 과함

## 인증 토큰·비밀번호 해시 (2026-10-20, BE)

- JWT: `@nestjs/jwt`(MIT, 내부적으로 `jsonwebtoken`). 후보 `jose`는 v6부터 ESM 전용이라 CommonJS 백엔드·Jest와 맞추기 번거로움. NestJS 모듈로 바로 붙고 HS256만 허용하도록 설정
- 비밀번호 해시: 새 라이브러리 없이 Node 내장 `crypto.scrypt`. `bcrypt`·`argon2`는 네이티브 빌드가 필요해 pnpm 빌드 스크립트 허용·도커 이미지가 번거로움
- 쿠키: `cookie-parser` 없이 Cookie 헤더를 직접 읽음(쿠키 2개뿐). 쿠키 쓰기는 Express 내장 `res.cookie`
