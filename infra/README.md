# 로컬 개발 환경

프로젝트 루트의 `.env`와 `infra/docker-compose.yml`을 공통으로 사용합니다.
현재 구성은 PostgreSQL 17 + pgvector 0.8.7이며, DB 접속 기본 포트는 5433입니다.
기업 DB 버전이 확인되면 호환성을 검토합니다.
메일 수집기 Mailpit(SMTP 1025)도 함께 뜹니다. 백엔드가 보낸 메일(초대 등)은 http://localhost:8025 에서 봅니다.

테이블·관계·인덱스 설계는 [ERD 설계서](../docs/erd.md)를 따릅니다. 주문 조회·이메일 접두어 인덱스(`0005_order_query_indexes`·`0006_email_prefix_index`)는 `db:migrate`로 적용하고, 설명은 [ERD 6.1](../docs/erd.md#61-테이블)·[5.1](../docs/erd.md#51-테이블)에 있습니다.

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

## 파일 저장소 (S3 호환)

백엔드는 `.env`의 `STORAGE_*` 설정으로 S3 호환 저장소에 붙습니다(운영 KakaoCloud Object Storage, 로컬 MinIO).
설정을 비우면 앱은 그대로 뜨고 파일 업로드·다운로드 요청만 `503 STORAGE_UNAVAILABLE`로 응답합니다. 헬스체크의 `checks.storage`는 `not_configured`입니다.

로컬 compose에는 아직 저장소가 없습니다. MinIO 공식 이미지(`minio/minio`, `quay.io/minio/minio`)를 2026-10 현재 받을 수 없어, 이미지 선택과 compose 구성은 인프라 담당이 정합니다.

버킷에는 운영·로컬 모두 아래 설정이 필요합니다 (docs/erd.md 1.4·3.3).

| 설정           | 값                                                                       | 이유                                                                                                                                               |
| -------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 수명 규칙      | `uploads/` 접두어 객체를 1일 뒤 삭제                                     | 업로드만 하고 `complete`하지 않은 임시 객체 정리                                                                                                   |
| CORS           | 프론트 주소(`APP_ORIGIN`)에서 `PUT`·`GET`, 요청 헤더 `Content-Type` 허용 | 브라우저가 서명 URL로 직접 올리고 3D 뷰어가 직접 읽음                                                                                              |
| 공개 접근      | 끔 (서명 URL로만 접근)                                                   | 원본 파일은 개인 자료                                                                                                                              |
| 서버 계정 권한 | 해당 버킷의 객체 읽기·쓰기·복사·삭제 + 목록 조회(ListBucket)             | 목록 조회 권한이 없으면 S3 계열 저장소는 없는 객체에 404 대신 403을 줘서, 업로드 확인이 409 대신 500이 된다. 헬스체크(HeadBucket)도 이 권한을 쓴다 |

- MinIO 커뮤니티판은 버킷 단위 CORS 설정을 받지 않습니다(PutBucketCors → 501, 2025-09 공식 이미지로 확인). MinIO에서는 서버 환경변수 `MINIO_API_CORS_ALLOW_ORIGIN`으로 허용 출처를 정합니다. 수명 규칙은 버킷 설정으로 됩니다.
- 운영 KakaoCloud는 `STORAGE_REGION`에 그 리전 값을 넣습니다. 비우면 MinIO 기본값 `us-east-1`로 서명해 거절될 수 있습니다.
- 백엔드가 Docker 안에서 저장소에 붙을 때(예: `http://minio:9000`)는 브라우저가 접속할 주소를 `STORAGE_PUBLIC_ENDPOINT`에 따로 넣습니다. 서명에 접속 주소가 들어가서 나중에 주소만 바꿀 수 없습니다.
- 운영 KakaoCloud에서 브라우저 CORS가 통하려면 서명 URL의 버킷이 `<프로젝트ID>:<버킷명>`이어야 합니다. 이 값은 `STORAGE_SIGNATURE_BUCKET`에만 넣고 `STORAGE_BUCKET`은 버킷명 그대로 둡니다. 서버의 조회·복사·삭제와 Python 워커는 `STORAGE_BUCKET`을 쓰고, 여기에 프로젝트 ID를 붙이면 `NoSuchBucket`이 납니다(2026-11 Dev 확인). 두 값이 다른 버킷이면 백엔드가 시작하지 않습니다.
- 운영처럼 버킷을 한 DB만 쓰는 배포는 `STORAGE_ORPHAN_CLEANUP=1`을 넣습니다. 백엔드가 하루 한 번 `files/`·`analyses/`에서 1일 지난 객체를 DB와 대조해 기록 없는 객체(롤백된 복사본, 실패한 분석 시도의 출력 파일)를 지웁니다(docs/erd.md 3.14). 목록 조회 권한(ListBucket)을 씁니다. 로컬처럼 여러 DB가 한 버킷을 쓰면 켜지 않습니다. 다른 DB의 파일을 고아로 보고 지웁니다.
- `GET /api/v1/health`는 DB와 저장소까지 확인해 하나라도 실패하면 503입니다. 이 값으로 컨테이너를 재시작하거나 트래픽에서 빼면 저장소 장애 하나로 파일과 무관한 기능까지 멈추므로, 모니터링·알림에 씁니다.

## AI·주문 통합 테스트의 DB 분리

일반 개발과 AI 연동은 위의 공통 PostgreSQL을 사용합니다.
AI 전용 Compose 파일이나 별도 컨테이너를 추가하지 않습니다.
테스트 데이터는 같은 인스턴스 안의 일회용 DB로 분리합니다.

```text
공통 PostgreSQL
├─ 개발 DB: 일반 개발·연동용
└─ order_review_test_<무작위 ID>: 통합 테스트용, 종료 후 삭제
```

### 실행 전 확인

- 루트 `.env`의 `DATABASE_URL`은 공통 컨테이너를 가리켜야 합니다.
  DB 이름·계정·비밀번호는 `POSTGRES_DB`·`POSTGRES_USER`·`POSTGRES_PASSWORD`와,
  포트는 `POSTGRES_PORT`와 맞춥니다. Qwen 설정은 변경하지 않습니다.
- 테스트 도우미는 `localhost`·`127.0.0.1`·`[::1]`만 허용합니다.
  운영·공유 원격 DB에 실행하지 않습니다.
- 접속 계정에는 테스트 DB 생성 권한(`CREATEDB` 또는 관리자 권한)이 필요합니다.
  도우미가 만든 DB에서 vector 확장과 테이블 마이그레이션을 적용할 수 있어야 합니다.
- 기존 볼륨의 계정·비밀번호는 `.env`만 수정해도 바뀌지 않습니다.
  접속이 실패하면 최초 생성 때 사용한 설정과 실제 DB 계정을 확인합니다.
  이를 해결하려고 기존 볼륨을 삭제하거나 `down -v`를 실행하지 않습니다.

### 실행 방법

공통 DB를 실행한 뒤 프로젝트 루트에서 아래 명령을 각각 실행합니다.

```powershell
pnpm --dir backend test:ai-integration
pnpm --dir backend exec node --env-file=../.env node_modules/jest/bin/jest.js --config ./test/jest-e2e.json --runInBand --runTestsByPath test/order-workflow.e2e-spec.ts
```

첫 명령은 AI 제안 → 고객 옵션 반영 → PostgreSQL 저장 흐름을 검증합니다.
실제 PostgreSQL을 사용하지만 모델 응답은 테스트 대역이므로 Qwen 호출·해석 정확도 평가는 포함하지 않습니다.
두 번째 명령은 같은 테스트 DB 도우미를 사용하는 주문·결제·제작 대기 흐름을 검증합니다.
전체 E2E 테스트가 모두 같은 격리 방식을 쓴다는 뜻은 아닙니다.

### 생성·마이그레이션·정리 과정

`backend/test/support/local-test-database.ts`의 `createLocalTestDatabase()`가
매번 새 이름으로 DB를 만들고 vector 확장과 `backend/drizzle/*.sql`을 적용합니다.
AI 테스트는 이 DB를 Drizzle provider에 연결해 개발 DB와 데이터를 구분합니다.
테스트의 종료 처리에서 연결을 닫고 자신이 만든 DB를 삭제합니다.
따라서 테스트를 위해 개발 DB에 수동 마이그레이션하거나 테스트 테이블을 비울 필요가 없습니다.

프로세스를 강제 종료하면 종료 처리가 실행되지 않아 테스트 DB가 남을 수 있습니다.
이 경우 공통 DB에 접속해 `pg_database`에서 `order_review_test_` 접두사의 DB를 조회하고,
실행 중인 테스트가 없는지·본인이 만든 DB인지 확인한 뒤 해당 DB만 정리합니다.
접두사만 보고 일괄 삭제하거나 개발 DB·볼륨을 초기화하지 않습니다.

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
