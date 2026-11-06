# backend — 오리누 REST API

NestJS 11 + Drizzle ORM + PostgreSQL 17(pgvector). 설계는 [docs/erd.md](../docs/erd.md), [docs/api.md](../docs/api.md).

AI 로그의 이메일 가림은 내부 워크스페이스 패키지 [@orinu/log-redaction](../packages/log-redaction/README.md)을 사용한다. 설치·배포 시 저장소 루트 기준으로 의존성을 구성하고 공통 패키지를 포함한다. 백엔드 소스만 따로 복사하는 배포는 지원하지 않는다.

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

## 주문 조회 인덱스 적용

`0005_order_query_indexes`는 `orders(customer_id)`와 `order_items(order_id)`에 비고유 B-tree 인덱스를 추가합니다. 기존 데이터를 유지하며, 같은 고객의 여러 주문과 한 주문의 여러 품목을 허용합니다. 이메일의 UNIQUE 인덱스는 그대로 유지합니다.

`0006_email_prefix_index`는 직원용 이메일 접두어 검색을 위해 `users(email varchar_pattern_ops)` 비고유 B-tree 인덱스(`users_email_prefix_idx`)를 추가합니다. 문자열 시작 부분의 `LIKE 'ap%'` 검색에 맞춘 인덱스이며 기존 이메일 고유성 제약을 대체하지 않습니다. 넓은 접두어는 많은 고객을 찾으므로 항상 인덱스를 사용하거나 동일한 응답 시간을 보장하는 것은 아닙니다.

실제 개발 DB의 `DATABASE_URL`을 설정한 환경에서, 저장소 루트의 아래 명령으로 적용합니다. 명령은 해당 환경변수가 가리키는 DB에 적용되므로 대상 환경을 먼저 확인합니다. 이미 전달된 환경변수가 우선하고, 파일은 `backend/.env`·루트 `.env` 순서입니다. Docker 안에서 실행한다면 마이그레이션을 실행하는 컨테이너에 연결 설정을 전달합니다.

```bash
pnpm --filter backend db:migrate
```

Drizzle은 적용 이력을 기록하므로 같은 명령을 다시 실행해도 이 마이그레이션을 중복 적용하지 않습니다. DB에 연결한 SQL 도구에서 다음 세 인덱스를 확인합니다.

```sql
SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname IN (
    'orders_customer_id_idx',
    'order_items_order_id_idx',
    'users_email_prefix_idx'
  )
ORDER BY indexname;
```

이메일 접두어 검색은 직원 권한으로 `GET /api/v1/orders?email=ap&status=ALL&due=ALL`을 호출합니다. 실제 등록된 테스트 고객의 이메일 시작 문자열로 바꾸고 URL 인코딩합니다. `a`·`ap`·`appr`처럼 입력을 늘리면 일치하는 고객의 범위가 좁아집니다. 빈 검색어는 `email` 매개변수를 생략합니다. 개발 환경 구성은 [로컬 환경 안내](../infra/README.md), 조회 계약은 [프론트 연동 가이드](../docs/order-api-guide.md)를 따릅니다.

## 자연어 통계 조회 읽기 계정 (`0021`)

`POST /api/v1/admin/stats/ask`(S15P31D110-197)는 모델이 만든 SQL을 **앱 계정이 아닌 읽기 전용 로그인**으로 실행합니다. `0021_stats_ask`가 `stats` 스키마 뷰 4개와 로그인 없는 역할 `orinu_stats_reader`(그 뷰의 SELECT만)를 만들고, 로그인 계정은 DB 관리자(슈퍼유저)가 한 번 만듭니다.

```sql
CREATE ROLE orinu_stats_login LOGIN PASSWORD '<새 비밀번호>' IN ROLE orinu_stats_reader;
```

- 서버 환경 파일에 `STATS_DATABASE_URL=postgresql://orinu_stats_login:<비밀번호>@<DB 주소>/<DB 이름>`을 넣습니다. 비밀번호는 저장소·대화에 남기지 않습니다
- 이 계정에 다른 권한(테이블 GRANT, 다른 역할 멤버십, 슈퍼유저·CREATEROLE·CREATEDB 등)을 주지 않습니다. 앱 계정(`DATABASE_URL`)이나 그런 계정을 넣으면 API가 실행하지 않고 `503 STATS_ASK_UNAVAILABLE`(`NOT_CONFIGURED`)을 줍니다
- 비워 두면 이 API만 `503`이고 나머지 기능에는 영향이 없습니다. 모델은 다른 AI 호출과 같은 `QWEN_*`·`AI_MVP_ENABLE_MODEL`을 씁니다
- 마이그레이션 계정에 역할을 만들 권한(`CREATEROLE` 또는 슈퍼유저)이 있어야 `0021`이 적용됩니다

## DFM 측정·판정 정밀도 적용

`0007_dfm_measurement_precision`은 측정·판정 근거 8개 열을 `numeric(30,18)`로 확장했고, 후속 `0009_dfm_unconstrained_numeric`은 동일한 열을 **precision·scale 제한이 없는 `numeric`**으로 변경합니다. 소수 18자리도 워커의 `0.0031415926535897933`을 반올림하여 `orientations` JSON의 원본 값과 달라질 수 있기 때문입니다. 측정값은 표시용으로 반올림하기 전에 판정해야 합니다. 기존 `0007`과 알림 인덱스 `0008_notifications_due_index`는 수정하지 않으며 이미 적용한 환경도 `0009`를 적용합니다.

적용은 위와 같이 저장소 루트에서 `pnpm --filter backend db:migrate`로 진행합니다. 이번 구현 검증은 일회용 테스트 DB에서 수행했으며 개발·QA DB에는 별도로 적용해야 합니다. 변경 대상은 다음 쿼리로 확인합니다.

```sql
SELECT table_name, column_name, numeric_precision, numeric_scale
FROM information_schema.columns
WHERE table_schema = 'public'
  AND ((table_name = 'mesh_analyses' AND column_name IN
    ('bbox_x_mm', 'bbox_y_mm', 'bbox_z_mm', 'overhang_ratio', 'wall_thickness_p01_mm', 'min_feature_mm'))
    OR (table_name = 'dfm_results' AND column_name IN ('measured_value', 'threshold')))
ORDER BY table_name, column_name;
```

`0009` 적용 후 8개 열의 `numeric_precision`·`numeric_scale`이 모두 NULL인지 확인합니다. 이는 열 값이 NULL이라는 뜻이 아니라 자릿수 제한이 없다는 뜻입니다. **이미 반올림되어 저장된 값은 타입 확장으로 복원되지 않습니다.** 그 결과를 새 견적에 재사용하려면 새 분석 결과로 확인해야 합니다. 기존 확정 리비전·주문 스냅샷을 재계산하거나 덮어쓰는 마이그레이션은 포함하지 않습니다.

### DFM 측정 상태 보관 (`0010`)

`0010_dfm_measurement_status`는 공용 PostgreSQL의 `mesh_analyses`에 nullable `measurement_status` JSONB 열을 추가합니다. 기존 행은 NULL로 유지하고 측정 수치·`features`·DFM 결과를 바꾸지 않습니다. BE 어댑터와 판정 함수는 [API 12.1](../docs/api.md)의 v1 상태 계약을 검증해 소비합니다. 신규 MEASURED는 양수만, 상태 없는 기존 행은 기존 판정을 유지하며 NULL이나 임의 JSON을 '돌출부 없음'으로 해석하지 않습니다.

적용은 대상 DB를 확인한 뒤 저장소 루트에서 `pnpm --filter backend db:migrate`로 진행합니다. 개발·QA DB 적용은 별도이며, 일회용 테스트 DB의 검증과 구분합니다.

```sql
SELECT data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'mesh_analyses'
  AND column_name = 'measurement_status';
```

기대값은 `jsonb`, `YES`, `NULL`입니다. `evaluateMeshAnalysis(policy, item, row, options?)`와 `evaluateDfm(policy, input, options?)`는 상태 모순·부재 근거를 확인합니다. `options.verifiedFeatureProfiles`는 검토 완료 목록이며 워커 JSON에서 받지 않습니다. 주지 않으면 승인 목록 상수 `src/dfm/verified-feature-profiles.ts`를 씁니다(결정 DFM-09). 목록의 각 원소는 `profileId`, `method`, `analyzerVersion`, `settingsHash`, `validationRef`를 갖습니다. 지금 목록은 비어 있고, 실제 AI 프로파일은 검토 후 그 파일을 바꾸는 MR로 등록합니다. 승인 목록이 없으면 NONE_DETECTED 주장만으로 PASS하지 않습니다. 시험용 프로파일은 실제 AI 알고리즘 승인 기록이 아닙니다.

잘못된 상태는 `measurementIssues`와 `ANALYSIS_FAILED`로 미완료 처리하고 다른 규칙의 FAIL은 보존합니다. 공개 API·FE 생성 타입 변경은 없습니다. 부분 성공의 재사용·RAG 사용과 최종 검토 전이는 워커·견적 담당과 별도로 연결합니다.

## 자주 쓰는 명령

| 명령                                                  | 설명                                                                                                           |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter backend lint`                          | ESLint(+Prettier)                                                                                              |
| `pnpm --filter backend test`                          | 단위 테스트 (DB 불필요)                                                                                        |
| `pnpm --filter backend test:e2e`                      | 통합 테스트. `DATABASE_URL`이 있을 때만 실행                                                                   |
| `pnpm --filter backend db:generate`                   | 스키마(`src/db/schema`) 변경 → `drizzle/` 마이그레이션 생성                                                    |
| `pnpm --filter backend db:migrate`                    | 마이그레이션 적용                                                                                              |
| `pnpm --filter backend openapi:export`                | OpenAPI 문서를 `docs/openapi.json`으로 내보내기 (서버 실행 중엔 `/api/docs`에서 바로 봄)                       |
| `pnpm --filter backend db:seed <pricing_policy.json>` | 더미 정책 파일을 첫 정책 버전으로 가져오기(마스터·정책 설정·`pricing_policies`). 같은 버전이 있으면 건너뜀     |
| `pnpm --filter backend db:seed:local`                 | localhost 개발 DB에 저장소의 기본 정책을 초기 등록(기존 정책을 덮어쓰지 않음). 대상 DB를 확인한 뒤 실행      |
| `pnpm --filter backend db:check:local-policy`         | localhost 개발 DB의 정책·마스터 초기 등록 상태 확인                                                             |
| `pnpm --filter backend db:import-history -- <더미 데이터 폴더>` | 더미 출력 이력(`print_history_dummy.csv` + `shapes_metadata.csv`)을 `print_history`에 넣기. 다시 돌려도 중복 없음. 112 워커 연결(신규 메시 특징값) 전에 넣으면 그 재질 견적은 `RAG_UNAVAILABLE`로 검토로 감 |
| `pnpm --filter backend db:backfill-embeddings`        | 임베딩 버전을 바꿀 때 배포 전에 실행. 출력 이력과 열린 견적 메시를 활성 버전 벡터로 채움. 못 채우면 종료 코드 1 |
| `pnpm --filter backend admin:invite -- <이메일>`      | 첫 관리자 초대. 수락 링크를 한 번 출력(7일). 다시 돌리면 새 링크. 다음 관리자·운영자는 `/admin/users`에서 초대 |

## 구조

자동 견적의 구현 범위·화면 호출·AI 연결은 [자동 견적 API 연동 가이드](../docs/quote-api-guide.md)를 참고한다. `src/quotes/`가 기존 DFM·가격 계산기를 호출하여 미리보기·견적 확정·검토 저장·현재 리비전 조회를 담당한다.

Python 형상 분석 워커 골격은 `worker/`에 분리했다. 설치·환경 설정·실행·측정 함수 연결·일회용 DB 시험은 [워커 안내](worker/README.md)를 따른다. NestJS 분석 요청 발행기·감시기는 `src/files/analysis-publisher.ts`·`analysis-watcher.ts`다(발행기는 `PUBSUB_TOPIC_ID`가 있을 때만 켜짐, [ERD 3.11](../docs/erd.md)). 완료 신호를 받는 후처리(임베딩·견적 화면 신호)는 `src/files/analysis-post-processor.ts`, DB 신호 연결은 `src/db/pg-listener.ts`, 견적 SSE는 `src/quotes/quote-events.ts`다([ERD 3.13·7.5](../docs/erd.md)). 실제 AI 측정 함수(AI112)는 별도 연결 대상이다.

```
src/
  config/   환경변수 스키마(zod)
  db/       Drizzle 연결 모듈, schema/ 테이블 정의(ERD 장 단위), seed/ 더미 정책 가져오기
  health/   GET /api/v1/health
drizzle/    생성된 마이그레이션 (커밋)
```
