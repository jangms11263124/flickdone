# backend — 오리누 REST API

NestJS 11 + Drizzle ORM + PostgreSQL 17(pgvector). 설계는 [docs/erd.md](../docs/erd.md), [docs/api.md](../docs/api.md).

## 처음 실행

```bash
pnpm install                                   # 루트에서. 워크스페이스 전체 설치
docker compose --env-file .env -f infra/docker-compose.yml up -d --wait
pnpm --filter backend db:migrate               # 마이그레이션 적용
pnpm --filter backend start:dev                # http://localhost:3000/api/v1/health
```

최초 실행 전에 루트 `.env.example`을 `.env`로 복사하고
`POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `DATABASE_URL`을 설정합니다.
기존 `.env`가 있으면 덮어쓰지 않습니다.
DB 구성과 종료 방법은 [로컬 환경 안내](../infra/README.md)를 따릅니다.
Drizzle 명령도 Nest와 같이 `backend/.env`, 루트 `.env` 순서로 값을 읽습니다.

## 자주 쓰는 명령

| 명령 | 설명 |
|---|---|
| `pnpm --filter backend lint` | ESLint(+Prettier) |
| `pnpm --filter backend test` | 단위 테스트 (DB 불필요) |
| `pnpm --filter backend test:e2e` | 통합 테스트. `DATABASE_URL`이 있을 때만 실행 |
| `pnpm --filter backend db:generate` | 스키마(`src/db/schema`) 변경 → `drizzle/` 마이그레이션 생성 |
| `pnpm --filter backend db:migrate` | 마이그레이션 적용 |
| `pnpm --filter backend openapi:export` | OpenAPI 문서를 `docs/openapi.json`으로 내보내기 (서버 실행 중엔 `/api/docs`에서 바로 봄) |
| `pnpm --filter backend db:seed <pricing_policy.json>` | 더미 정책 파일을 첫 정책 버전으로 가져오기(마스터·정책 설정·`pricing_policies`). 같은 버전이 있으면 건너뜀 |

## 구조

```
src/
  config/   환경변수 스키마(zod)
  db/       Drizzle 연결 모듈, schema/ 테이블 정의(ERD 장 단위), seed/ 더미 정책 가져오기
  health/   GET /api/v1/health
drizzle/    생성된 마이그레이션 (커밋)
```
