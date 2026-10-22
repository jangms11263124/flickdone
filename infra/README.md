# 로컬 개발 환경

프로젝트 루트의 `.env`와 `infra/docker-compose.yml`을 공통으로 사용합니다.
현재 구성은 PostgreSQL 17 + pgvector 0.8.7이며, DB 접속 기본 포트는 5433입니다.
기업 DB 버전이 확인되면 호환성을 검토합니다.

## 최초 설정

1. Docker 엔진을 실행합니다.
2. 루트 `.env.example`을 같은 폴더의 `.env`로 복사합니다. 기존 파일은 유지합니다.
3. `.env`의 `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`를 입력합니다.
4. `DATABASE_URL`에 같은 DB 이름·계정·비밀번호와 `POSTGRES_PORT`를 반영합니다.
   PC에서 실행하는 백엔드의 DB 호스트는 `127.0.0.1`입니다.
   비밀번호에 URL 예약 문자가 있으면 URL 안의 비밀번호를 퍼센트 인코딩합니다.

실제 값은 `.env.example`과 Git에 넣지 않습니다.

## 실행

프로젝트 루트에서 설정을 검사합니다.

```powershell
docker compose --env-file .env -f infra/docker-compose.yml config --quiet
```

오류가 없으면 실행하고 `healthy` 상태를 확인합니다.

```powershell
docker compose --env-file .env -f infra/docker-compose.yml up -d --wait --wait-timeout 120
docker compose --env-file .env -f infra/docker-compose.yml ps
```

백엔드 의존성을 설치한 뒤 테이블 마이그레이션과 API 실행을 진행합니다.

```powershell
pnpm install --frozen-lockfile
pnpm --filter backend db:migrate
pnpm --filter backend start:dev
```

확장 초기화는 `infra/db/init/001-extensions.sql`,
테이블 변경은 `backend/drizzle/`의 마이그레이션으로 관리합니다.

테이블·관계·인덱스 설계는 [ERD 설계서](../docs/erd.md), 주문 조회·이메일 접두어 인덱스(`0005_order_query_indexes`·`0006_email_prefix_index`)의 적용·확인은 [백엔드 마이그레이션 안내](../backend/README.md#주문-조회-인덱스-적용)를 따릅니다.

## 종료

```powershell
docker compose --env-file .env -f infra/docker-compose.yml down
```

DB 데이터는 `orinu-db-data` 볼륨에 유지됩니다.
`down -v`는 DB 데이터까지 삭제합니다.
초기화 SQL과 최초 계정 설정은 데이터가 없는 첫 실행 때만 적용됩니다.

## 기존 PostgreSQL 16 환경

기존 `infra/local/compose.yml`과 `infra/local/.env.example`은 공통 구성으로 통합했습니다.
개인 `infra/local/.env`와 PostgreSQL 16 볼륨은 자동으로 변경하거나 삭제하지 않습니다.
필요한 설정값은 루트 `.env`에 직접 옮기되, `DATABASE_URL`과 포트를 함께 맞춥니다.
PostgreSQL 16의 데이터 볼륨을 PostgreSQL 17 컨테이너에 연결하지 않습니다.
기존 데이터가 필요하면 별도로 내보내기·가져오기를 진행합니다.
