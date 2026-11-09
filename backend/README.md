# backend — 오리누 REST API

NestJS 11 + Drizzle ORM + PostgreSQL 15(pgvector). 운영 DB가 15.19라 16 이상 전용 문법·설정을 쓰지 않는다. 설계는 [docs/erd.md](../docs/erd.md), [docs/api.md](../docs/api.md).

AI 로그의 이메일 가림은 내부 워크스페이스 패키지 [@orinu/log-redaction](../packages/log-redaction/README.md)을 사용한다. 설치·배포 시 저장소 루트 기준으로 의존성을 구성하고 공통 패키지를 포함한다. 백엔드 소스만 따로 복사하는 배포는 지원하지 않는다.

## 처음 실행

루트 `.env.example`을 `.env`로 복사하고 `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `DATABASE_URL`, `JWT_SECRET`을 채운다. 기존 `.env`가 있으면 덮어쓰지 않는다. 명령은 저장소 루트에서 실행한다.

```bash
pnpm install                                   # 워크스페이스 전체 설치
docker compose --env-file .env -f infra/docker-compose.yml up -d --wait
pnpm --filter backend db:migrate               # 마이그레이션 적용
pnpm --filter backend db:seed:local            # 기본 단가 정책·마스터·휴일 등록 (localhost DB만)
pnpm --filter backend admin:invite -- <이메일>  # 첫 관리자 초대 링크 출력
pnpm --filter backend start:dev                # http://localhost:3000/api/v1/health
```

- 로컬 compose는 DB·Mailpit을 띄운다. 구성과 종료 방법은 [로컬 환경 안내](../infra/README.md)를 따른다. 받은 메일은 http://localhost:8025 에서 본다.
- S3 호환 저장소는 따로 준비한다([파일 저장소](../infra/README.md#파일-저장소-s3-호환)). `STORAGE_*`가 없으면 업로드가 `503`이고 워커 로컬 모드도 띄울 수 없다.
- Nest와 Drizzle 명령은 `backend/.env`, 루트 `.env` 순서로 값을 읽고, 이미 전달된 환경변수가 우선한다.
- `db:migrate`는 그 `DATABASE_URL`이 가리키는 DB에 적용하므로 대상을 먼저 확인한다. 적용 이력을 기록해 다시 실행해도 중복 적용하지 않는다.
- 형상 분석 워커는 [워커 안내](worker/README.md)의 로컬 모드(`--mode local`)로 띄운다. 워커가 없으면 업로드한 모델이 분석 대기로 있다가 30분 뒤 분석 실패가 된다.

## 환경 변수

키 이름은 루트 `.env.example`과 같다. 시작할 때 `src/config/env.ts`가 검사하고, 틀리면 서버가 뜨지 않는다. `KEY=`처럼 빈 값은 없는 것으로 본다. 실제 값은 저장소·대화에 남기지 않는다.

| 이름                                                                          | 기본값                                 | 설명                                                                                                                                                                          |
| ----------------------------------------------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                | (필수)                                 | 앱 PostgreSQL 주소                                                                                                                                                            |
| `JWT_SECRET`                                                                  | (필수, 32자 이상)                      | 인증 비밀 키. JWT 서명·식별자 해시·신뢰 기기·해석 ID 서명 키를 여기서 용도별로 나눠 만든다(`auth/auth-crypto.ts`). 바꾸면 발급한 access token·신뢰 기기·해석 ID가 무효가 된다 |
| `NODE_ENV`                                                                    | `development`                          | `development`·`test`·`production`. `test`면 주기 작업(발행기·감시기·정리 작업 등)을 켜지 않는다                                                                               |
| `PORT`                                                                        | `3000`                                 |                                                                                                                                                                               |
| `TRUST_PROXY_HOPS`                                                            | `0`                                    | 앞단 프록시 수. 0이면 `X-Forwarded-For`를 믿지 않는다. IP별 호출 제한이 이 값에 달려 있다                                                                                     |
| `APP_ORIGIN`                                                                  | `http://localhost:3001`                | 메일 링크(초대·비밀번호 재설정·주문 알림)에 넣는 프론트 주소                                                                                                                  |
| `SMTP_URL`                                                                    | 없음                                   | `smtp://`·`smtps://` 주소. 없으면 메일을 보내지 않고 경고만 남긴다. 루프백 밖은 TLS 필수                                                                                      |
| `MAIL_FROM`                                                                   | `flickdone <no-reply@flickdone.local>` | 보내는 사람. 실제 발송 서비스는 인증한 도메인 주소만 받는다                                                                                                                   |
| `STORAGE_ENDPOINT`·`STORAGE_BUCKET`·`STORAGE_ACCESS_KEY`·`STORAGE_SECRET_KEY` | 없음                                   | S3 호환 저장소. 넷 다 넣거나 넷 다 비운다. 비우면 저장소를 쓰는 요청만 `503 STORAGE_UNAVAILABLE`                                                                              |
| `STORAGE_PUBLIC_ENDPOINT`                                                     | `STORAGE_ENDPOINT`                     | 브라우저가 서명 URL로 접속할 주소. 백엔드가 Docker 망 안에서 저장소에 붙을 때만 다르다                                                                                        |
| `STORAGE_REGION`                                                              | `us-east-1`                            |                                                                                                                                                                               |
| `STORAGE_SIGNATURE_BUCKET`                                                    | `STORAGE_BUCKET`                       | 서명 URL에만 쓰는 버킷 이름. KakaoCloud는 `<프로젝트ID>:<STORAGE_BUCKET>`                                                                                                     |
| `STORAGE_ORPHAN_CLEANUP`                                                      | `0`                                    | `1`이면 하루 한 번 DB에 기록 없는 객체를 지운다([ERD 3.14](../docs/erd.md)). 버킷을 이 DB만 쓰는 배포에서만 `1`                                                               |
| `PUBSUB_TOPIC_ID`                                                             | 없음                                   | 형상 분석 요청 토픽. 있으면 발행기를 켜고 아래 주소·키가 필요하다. 없으면 워커 로컬 모드로만 분석한다                                                                         |
| `PUBSUB_MODEL_JOB_TOPIC_ID`                                                   | 없음                                   | 자연어 3D CPU 단계 토픽. 형상 분석 토픽과 달라야 하고, 넣으면 아래 주소·키가 필요하다                                                                                         |
| `PUBSUB_ENDPOINT`·`PUBSUB_ACCESS_KEY`·`PUBSUB_SECRET_KEY`                     | 없음                                   | KakaoCloud Pub/Sub v2. 주소는 경로 없는 `https://` 기본 주소(http는 루프백만), 키는 토픽 발행 권한                                                                            |
| `QWEN_BASE_URL`·`QWEN_API_KEY`                                                | 없음                                   | OpenAI 호환 모델 서버. 견적 접수 해석·사양서 전사·자연어 3D 해석·통계 질문이 같이 쓴다                                                                                        |
| `QWEN_MODEL`                                                                  | `qwen3.8-27b`                          |                                                                                                                                                                               |
| `AI_MVP_ENABLE_MODEL`                                                         | `0`                                    | `1`이어야 모델을 부른다. `0`이면 부르지 않고 기능마다 모델 실패 때와 같게 처리한다                                                                                            |
| `DFM_EXPLAIN_ENABLE_MODEL`                                                    | `0`                                    | `1`이면 견적 확정 뒤 DFM 판정(WARN·FAIL) AI 설명을 비동기로 만든다. 위 `QWEN_*`·누적 상한을 쓰고, `0`이거나 실패하면 규칙 기본 문구 그대로                                    |
| `AI_MVP_MAX_MODEL_CALLS`                                                      | `80`                                   | 프로세스가 살아 있는 동안 공급자별 누적 호출 상한(시간 단위 초기화 아님). 통계 질문 모델에는 상한이 없다                                                                      |
| `AI_MVP_MODEL_TIMEOUT_MS`·`AI_SPEC_TIMEOUT_MS`                                | `25000`·`120000`                       | 모델 호출 한 번·사양서 전사 한 번의 제한 시간. 자연어 3D 해석은 이 값과 무관하게 20초 고정                                                                                    |
| `STATS_DATABASE_URL`                                                          | 없음                                   | 자연어 통계 조회 전용 읽기 로그인([아래](#자연어-통계-조회-읽기-계정-0021)). 없으면 그 API만 `503`                                                                            |
| `REVIEW_BUSINESS_START_HOUR`·`REVIEW_BUSINESS_END_HOUR`                       | `9`·`18`                               | 검토 회신 목표 계산용 KST 영업시간                                                                                                                                            |
| `SUPPLIER_NAME`·`SUPPLIER_BUSINESS_NUMBER`·`SUPPLIER_ADDRESS`                 | 없음                                   | 견적서·주문서 PDF 표 위 공급자 줄(이름·사업자번호·주소). 비우면 그 줄을 뺀다. 기업에서 실제 값을 받기 전까지 `.env.example`은 더미값                                          |
| `SUPPLIER_SEAL_IMAGE`                                                         | 없음                                   | PDF 오른쪽 위 직인(PNG·JPEG 파일 경로). 비우거나 파일이 없거나 이미지가 아니면 직인만 뺀다                                                                                    |

시험·평가 도구만 읽는 값: `WORKER_TEST_PYTHON`(워커를 실제로 띄우는 e2e의 Python 경로, 없으면 그 시험을 건너뜀), `AI_INTAKE_LIVE`·`AI_INTAKE_REPORT_DIR`(실제 모델 접수 시험), `SPEC_LIVE_CASES`(사양서 실제 모델 점검 대상).

## 배포 환경 변수 (Dev·QA 서버)

서버 Compose(`infra/compose.server.yml`)는 `BACKEND_ENV_FILE`이 가리키는 파일(권한 600)을 백엔드에 넣는다. `NODE_ENV=production`·`PORT=3000`·`TRUST_PROXY_HOPS=1`은 `infra/compose.base.yml`이 넣으므로 그 파일에 쓰지 않는다. 배포 절차는 [WEB.md](../infra/WEB.md)를 따른다.

| 이름                                                                          | 넣을 값                                                    | 빠지면                                                             |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------ |
| `DATABASE_URL`, `JWT_SECRET`                                                  | 서버 DB 주소, 환경마다 다른 32자 이상 난수                 | 서버가 뜨지 않음                                                   |
| `APP_ORIGIN`                                                                  | `https://dev.flickdone.co.kr`·`https://qa.flickdone.co.kr` | 메일 링크가 localhost로 감                                         |
| `SMTP_URL`, `MAIL_FROM`                                                       | 발송 서비스 SMTP 주소, 인증한 도메인의 보내는 주소         | 메일을 보내지 않음(알림은 쌓이기만 함)                             |
| `STORAGE_ENDPOINT`·`STORAGE_BUCKET`·`STORAGE_ACCESS_KEY`·`STORAGE_SECRET_KEY` | KakaoCloud Object Storage                                  | 업로드·다운로드·분석이 `503`                                       |
| `STORAGE_SIGNATURE_BUCKET`                                                    | `<프로젝트ID>:<버킷>`                                      | 브라우저 업로드 CORS 실패                                          |
| `STORAGE_REGION`                                                              | 저장소 지역                                                | `us-east-1`로 서명해 저장소 호출이 거절될 수 있음                  |
| `STORAGE_ORPHAN_CLEANUP`                                                      | `1` (버킷을 그 환경 DB만 쓸 때)                            | 남은 객체를 지우지 않음                                            |
| `PUBSUB_ENDPOINT`·`PUBSUB_TOPIC_ID`·`PUBSUB_ACCESS_KEY`·`PUBSUB_SECRET_KEY`   | 형상 분석 토픽과 발행 키                                   | 분석 요청을 보내지 않아 30분 뒤 분석 실패                          |
| `PUBSUB_MODEL_JOB_TOPIC_ID`                                                   | 자연어 3D CPU 토픽                                         | 자연어 3D 작업이 CPU 단계에서 기다리다 접수 30분 뒤 `TIMEOUT` 실패 |
| `QWEN_BASE_URL`·`QWEN_API_KEY`·`QWEN_MODEL`, `AI_MVP_ENABLE_MODEL=1`          | 모델 서버                                                  | AI 해석·사양서 전사·자연어 3D·통계 질문이 실패                     |
| `DFM_EXPLAIN_ENABLE_MODEL=1` (`QWEN_*` 필요)                                  | 모델 서버                                                  | DFM 설명이 규칙 기본 문구로만 나감(견적은 정상)                    |
| `STATS_DATABASE_URL`                                                          | 읽기 전용 로그인 주소                                      | 자연어 통계 조회만 `503`                                           |
| `SUPPLIER_NAME`·`SUPPLIER_BUSINESS_NUMBER`·`SUPPLIER_ADDRESS`                 | 기업 공급자 정보                                           | PDF에 공급자 줄이 빠짐                                             |
| `SUPPLIER_SEAL_IMAGE`                                                         | 이미지 안이나 마운트 경로의 직인 파일                      | PDF에 직인이 빠짐                                                  |

서버를 처음 띄운 뒤 한 번 할 일:

1. 마이그레이션은 CI 배포가 미적용 SQL을 보여 주고 승인(`approve-migrations-and-deploy`) 뒤 마이그레이션 이미지로 적용한다([WEB.md](../infra/WEB.md))
2. 그 DB의 `DATABASE_URL`을 넣고 `db:seed -- <정책 파일 경로>`로 첫 단가 정책 등록. 경로는 꼭 준다(없으면 종료 코드 2). `backend/`에서 실행되므로 저장소 정책 파일은 `../AI/ai_mvp/assets/pricing-policy.json`, 같은 버전이 있으면 건너뛴다
3. 통계 읽기 로그인 만들기([아래](#자연어-통계-조회-읽기-계정-0021))
4. 그 DB의 `DATABASE_URL`과 `APP_ORIGIN`을 넣고 `admin:invite -- <이메일>`을 실행해 첫 관리자 초대(`APP_ORIGIN`이 없으면 링크가 localhost로 감). 다음 직원은 화면(`/admin/users`)에서 초대한다
5. 관리자가 `POST /admin/service-clients`로 GPU 워커(`GPU_WORKER`)·MES(`PRODUCTION_READ`·`PRODUCTION_EVENT_WRITE`·`SHIPMENT_WRITE`) 토큰을 발급해 각 서버에 넣는다([API 8장](../docs/api.md#외부-시스템-토큰--adminservice-clients))

2·4는 저장소 체크아웃에서 대상 DB 환경 값으로 실행한다. 실행 이미지에는 ts-node·`src/`가 없고, 마이그레이션 이미지에는 정책 JSON이 없다.

형상 분석 워커·자연어 3D CPU 워커는 따로 띄운다: [워커 안내](worker/README.md), [WORKER.md](../infra/WORKER.md). GPU 워커는 WORKER.md에 없고 [GPU 단계 안내](../AI/nl3d_gpu/README.md)·[173 실행 절차](../docs/ai/173-nl3d-gpu-worker.md)를 따른다. 워커의 `WORKER_ANALYZER_VERSION`은 백엔드 분석 요청 버전과 같아야 한다.

## 자연어 통계 조회 읽기 계정 (`0021`)

`POST /api/v1/admin/stats/ask`(S15P31D110-197)는 모델이 만든 SQL을 **앱 계정이 아닌 읽기 전용 로그인**으로 실행합니다. `0021_stats_ask`가 `stats` 스키마 뷰 4개와 로그인 없는 역할 `orinu_stats_reader`(그 뷰의 SELECT만)를 만들고, 로그인 계정은 DB 관리자(슈퍼유저)가 한 번 만듭니다.

```sql
CREATE ROLE orinu_stats_login LOGIN PASSWORD '<새 비밀번호>' IN ROLE orinu_stats_reader;
```

- 서버 환경 파일에 `STATS_DATABASE_URL=postgresql://orinu_stats_login:<비밀번호>@<DB 주소>/<DB 이름>`을 넣습니다. 비밀번호는 저장소·대화에 남기지 않습니다
- 이 계정에 다른 권한(테이블 GRANT, 다른 역할 멤버십, 슈퍼유저·CREATEROLE·CREATEDB 등)을 주지 않습니다. 앱 계정(`DATABASE_URL`)이나 그런 계정을 넣으면 API가 실행하지 않고 `503 STATS_ASK_UNAVAILABLE`(`NOT_CONFIGURED`)을 줍니다
- 비워 두면 이 API만 `503`이고 나머지 기능에는 영향이 없습니다. 모델은 다른 AI 호출과 같은 `QWEN_*`·`AI_MVP_ENABLE_MODEL`을 씁니다
- 마이그레이션 계정에 역할을 만들 권한(`CREATEROLE` 또는 슈퍼유저)이 있어야 `0021`이 적용됩니다

## 자주 쓰는 명령

| 명령                                                               | 설명                                                                                                                      |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter backend lint`                                       | ESLint(+Prettier)                                                                                                         |
| `pnpm --filter backend typecheck`                                  | 타입 검사                                                                                                                 |
| `pnpm --filter backend test`                                       | 단위 테스트 (DB 불필요)                                                                                                   |
| `pnpm --filter backend test:e2e`                                   | 통합 테스트. `DATABASE_URL`이 있을 때만 실행. 버리는 로컬 DB에서 돌린다                                                   |
| `pnpm --filter backend db:generate`                                | 스키마(`src/db/schema`) 변경 → `drizzle/` 마이그레이션 생성                                                               |
| `pnpm --filter backend db:migrate`                                 | 마이그레이션 적용                                                                                                         |
| `pnpm --filter backend openapi:export`                             | OpenAPI 문서를 `docs/openapi.json`으로 내보내기 (서버 실행 중엔 `/api/docs`에서 바로 봄). FE 타입은 이 문서로 다시 만든다 |
| `pnpm --filter backend db:seed <pricing_policy.json>`              | 정책 파일을 첫 정책 버전으로 가져오기(마스터·정책 설정·`pricing_policies`). 같은 버전이 있으면 건너뜀                     |
| `pnpm --filter backend db:seed:local`                              | localhost 개발 DB에 저장소의 기본 정책을 초기 등록(기존 정책을 덮어쓰지 않음)                                             |
| `pnpm --filter backend db:check:local-policy`                      | localhost 개발 DB의 정책·마스터 초기 등록 상태 확인                                                                       |
| `pnpm --filter backend db:import-history -- <더미 데이터 폴더>`    | 더미 출력 이력(`print_history_dummy.csv` + `shapes_metadata.csv`)을 `print_history`에 넣기. 다시 돌려도 중복 없음         |
| `pnpm --filter backend db:backfill-embeddings`                     | 임베딩 버전을 바꿀 때 배포 전에 실행. 출력 이력과 열린 견적 메시를 활성 버전 벡터로 채움. 못 채우면 종료 코드 1           |
| `pnpm --filter backend admin:invite -- <이메일>`                   | 첫 관리자 초대. 수락 링크를 한 번 출력(7일). 다시 돌리면 새 링크                                                          |
| `node -r ts-node/register tools/mes-stub.ts <queued\|report\|run>` | (`backend/`에서) MES가 부를 순서를 보여 주는 스텁([API 7장](../docs/api.md)). `MES_API_BASE_URL`·`MES_TOKEN` 필요         |

## 구조

자동 견적의 구현 범위·화면 호출·AI 연결은 [자동 견적 API 연동 가이드](../docs/quote-api-guide.md), 주문 조회는 [주문 API 가이드](../docs/order-api-guide.md)를 참고한다.

```
src/
  config/        환경변수 스키마(zod)
  common/        오류 형식·요청 본문 검사·멱등성·주기 작업 등 공용
  db/            Drizzle 연결, schema/(ERD 장 단위 테이블), seed/(정책·출력 이력 가져오기), DB 신호(pg-listener)
  auth/          가입·로그인·토큰·내 정보(/me)·탈퇴·비회원 세션·호출 제한
  users/         직원 초대·역할·사용자 목록, 외부 시스템 토큰 API
  files/         업로드·분석 요청 발행기·감시기·완료 후처리·원본/고아 정리
  storage/       S3 호환 저장소, pubsub/ KakaoCloud Pub/Sub 발행
  dfm/           DFM 판정, pricing/ 단가 엔진, policy/ 마스터·정책
  quotes/        견적·품목·미리보기·확정·리비전·RAG·SSE
  ai/            견적 접수 AI 해석·사양서 전사·DFM 설명·자연어 3D 해석, 다시 견적(POST /orders/{no}/reorder)
  review/        검토 큐(승인·조정·반려)
  orders/        주문·상태 전이·MES 보고·결제
  documents/     견적서·주문서 PDF
  notifications/ 알림 메일 발송, mail/ SMTP
  model-jobs/    자연어 3D 작업(GPU 워커 내부 API·CPU 단계·감시기)
  stats/         통계·자연어 통계 조회
  health/        GET /api/v1/health
drizzle/         생성된 마이그레이션 (커밋)
worker/          Python 형상 분석 워커 (worker/README.md)
tools/           운영·점검 스크립트 (정책 등록, 서비스 토큰, MES 스텁, AI 평가)
test/            e2e 시험
```
