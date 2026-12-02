# ERD 설계서

- 버전: v1.0 (개발 기준선). 이후 변경은 v1.x, 구조가 바뀌면 v2.0
- 용도: 백엔드 DB 테이블·컬럼과 데이터 규칙의 기준
- 관련 문서: [API 설계서](./api.md) · [계산 공식](./pricing-formula.md)

## 목차

1. [공통 규칙](#1-공통-규칙)
2. [전체 관계도](#2-전체-관계도)
3. [파일·분석](#3-파일분석)
4. [견적](#4-견적)
5. [회원·인증](#5-회원인증)
6. [주문](#6-주문)
7. [결제·외부 연동·알림·발번](#7-결제외부-연동알림발번)
8. [마스터·정책](#8-마스터정책)
9. [DB 제약 모음](#9-db-제약-모음)
10. [자연어 3D 작업](#10-자연어-3d-작업)
11. [작품 안내·주문](#11-작품-안내주문)

---

## 1. 공통 규칙

### 1.1 식별자·이름

- PK는 `id uuid` (UUIDv7). 외부에 노출하지 않는다
- 외부에는 업무 번호(`quote_no`, `order_no`, `item_no` 등)나 `public_id`만 노출한다
- 테이블명은 snake_case 복수형, enum 값은 UPPER_SNAKE_CASE

### 1.2 단위·형식

- 길이 mm, 부피 mm³, 면적 mm², 시간 초, 금액 정수(원)
- 단가는 `int`, 합계(품목 합계·주문 합계·VAT·결제 금액)는 `bigint`
- 거래 금액이 있는 테이블(견적 리비전·주문·품목·결제)은 `currency` 컬럼을 둔다
- 정책(마스터) 금액은 KRW 고정
- 예외로 그 단위 그대로 저장하는 값
  - 단가 단위: `price_per_cm3_krw`·`krw_per_cm2`
  - 영업일 수: `lead_time_add_days`·`lead_time_business_days`
  - 검토 회신 목표 시간
  - AI 호출 지연: `latency_ms`
- 그 밖의 시간 설정은 초로 바꿔 저장한다 (예: `setup_minutes` → `setup_seconds`)
- 외부 데이터는 들어올 때 이 단위로 변환한다 (예: 더미 출력이력의 재료량 ml → mm³ ×1000, 정책 JSON의 `setup_minutes` → 초)
- 일시는 `timestamptz` (UTC 저장)

### 1.3 삭제

- 물리 삭제 금지. 주문·견적·이벤트는 상태 또는 `deleted_at`·`removed_at`으로만 처리한다
  - 예외: 저장한 배송지(`user_addresses`)는 업무 기록이 아닌 개인정보라 삭제·탈퇴 때 행을 지운다 (5.14)
- 원본 파일 삭제 순서
  1. 업무 트랜잭션에서는 `deleted_at`만 기록한다
  2. 커밋 후 비동기 작업이 `deleted_at`이 있고 `purged_at`이 없는 행을 주기적으로 집어 객체를 지운다 (5분마다 삭제 시각 순 100개. 저장소 장애면 그 회차를 멈추고, 권한 등 그 밖의 오류는 그 파일을 빼고 대상을 끝까지 한 바퀴 본 뒤 다시 시도한다 → 실패 파일이 100개를 넘어도 뒤 파일이 밀리지 않는다)
  3. 지운 뒤 `purged_at`을 기록한다
- → 롤백돼도 "기록은 살아 있는데 원본이 없는" 파일이 생기지 않는다
- → 객체 삭제가 실패해도 다음 실행에서 다시 시도한다

### 1.4 파일 저장소

- 운영은 KakaoCloud Object Storage, 로컬 개발은 MinIO. 둘 다 S3 호환이고 이 문서에서는 "Object Storage"라 부른다
- 경로
  - `uploads/` — 서명 PUT 임시. 1일 뒤 자동 삭제 규칙
  - `files/` — 불변 원본
  - `analyses/` — 공유 출력용 파일

### 1.5 동시성·잠금

- 상태를 바꾸는 쓰기는 현재 상태를 조건으로 거는 한 문장 UPDATE(또는 행 잠금 후 확인)로 한다. "조회 후 id로 갱신"은 쓰지 않는다
- 소유 재확인: 잠금 전 소유 확인(빠른 404)과 별개로, 대상 행을 잠그거나 조건부로 갱신할 때 소유를 다시 조건에 넣는다
  - → 가져오기와 동시에 온 비회원 쓰기가 이미 옮겨진 견적·파일에 반영되지 않는다 (바뀌었으면 404)
- 잠금 순서 (교착 방지): 사용자 → 비회원 세션 → 파일 → 견적(여러 개면 id 순) → 검토 건 → 주문 → 품목
- 검토 처리(승인·조정·반려)도 견적 행을 먼저 잠근 뒤 검토 건을 조건부 갱신한다
- 일괄 작업(만료 등)은 `FOR UPDATE SKIP LOCKED`로 잠긴 행을 건너뛴다
- 교착(40P01) 한 번 자동 재시도(`retryOnceOnDeadlock`)는 탈퇴·주문 생성 트랜잭션에만 건다. 그 밖의 트랜잭션은 교착이면 500. 재시도가 필요한 새 트랜잭션은 직접 감싼다

### 1.6 정리 작업

1. 후보를 고른다
2. 행을 `FOR UPDATE SKIP LOCKED`로 잠근다
3. 새 문장으로 조건을 다시 확인한 다음 처리한다

- → 정리와 동시에 진행된 첨부·사용(예: 24시간 지난 사양서를 막 붙임)을 지우지 않는다
- 잠겨 있던 행은 다음 실행에서 다시 판단한다

### 1.7 보안·개인정보

- 개인정보 마스킹: 아래 값은 이메일·전화번호 등을 가리고 저장·전달한다
  - AI 호출 로그의 입력·원출력·결과 (`evidence`·`questions` 포함)
  - 외부 시스템에 주는 이력의 사유
- 외부 AI API(백업)로는 마스킹한 글만 보낸다
- 사양서 파일(PDF·이미지)과 그 서명 URL은 내부 AI 서버에만 넘긴다
- 식별자 해시: IP·이메일을 키로 쓸 때(`login_attempts`, `rate_limit_counters`)는 서버 비밀 키를 쓰는 HMAC-SHA256. 해시만으로 원문을 역산할 수 없다

### 1.8 요청 주체

- `Authorization` 헤더가 있으면 회원으로만 판단한다 (비회원 쿠키는 무시)
- 비회원 쿠키는 로그인하지 않은 요청과 가져오기(`claim`)에서만 쓴다

### 1.9 파일 오류 우선순위

파일을 업무에 쓰는 요청(견적 생성·사양서 지정·미리보기·견적 받기·옵션 변경·구매·검토 승인·조정)에서 오류가 겹치면 이 순서로 판정한다.

1. 삭제됨 — `410 FILE_DELETED`
2. 업로드 중 — `409 FILE_NOT_READY`
3. 해석 불가 — `422 FILE_INVALID`

- 파일이 여럿이면 모든 파일을 이 순서로 본다. 같은 오류가 여러 파일에 있으면 앞 항목(품목 번호·요청 배열 순서)을 알린다. 예: 1번 품목 해석 불가 + 2번 품목 삭제 → 2번의 `410`
- 이보다 먼저: 없거나 남의 파일 `404`, 파일 종류가 다름(품목에 사양서 등) `400`
- 삭제됨 = 삭제·영구 삭제됨. 크기·형식으로 거절된 파일은 삭제 처리돼 여기에 든다. 업로드 중 = `UPLOADING`이거나 `complete`가 아직 복사하는 중(`UPLOADED`인데 `storage_key` 없음, 3.2)
- 판정은 `backend/src/files/file-errors.ts`(`fileProblem`·`firstFileProblem`) 한 곳에서 하고, 메시지와 위치 정보(`itemNo`·`itemIndex`)는 요청마다 정한다 (S15P31D110-274)

그 밖의 요청은 각자 규칙을 따른다.

- 상태를 돌려주는 요청(`GET /files`·`/analysis`, `complete` 재호출)은 오류 대신 상태를 반환한다
  - 거절된 파일은 `rejectReason`
  - 파싱 실패는 `FAILED` + `PARSE_ERROR`
  - 단 거절된 파일의 `complete` 재호출은 처음과 같은 `413`/`400`
- 재분석은 삭제됨 `410`을 먼저 보고, 그다음 자체 규칙을 따른다 (3.12)
  - 고객: `409 ANALYSIS_NOT_RETRYABLE`
  - 운영자: `INVALID`도 허용해 복구 가능. `UPLOADING`은 `409 ANALYSIS_NOT_RETRYABLE`
- 가져오기는 파일 상태를 보지 않고 견적 묶음의 파일을 그대로 옮긴다 (`INVALID`·삭제된 파일 포함)

---

## 2. 전체 관계도

```mermaid
erDiagram
    users ||--o{ refresh_families : "로그인"
    users ||--o{ user_consents : "약관 동의"
    users ||--o{ user_addresses : "저장한 배송지"
    refresh_families ||--o{ refresh_tokens : "교체"
    users ||--o{ user_tokens : "초대·비밀번호 재설정"
    users |o--o{ uploaded_files : "업로드 (회원)"
    guest_sessions |o--o{ uploaded_files : "업로드 (비회원)"
    users |o--o{ quotes : "견적 (회원)"
    guest_sessions |o--o{ quotes : "견적 (비회원)"
    users |o--o{ guest_sessions : "가져감"
    users ||--o{ orders : "주문"

    uploaded_files ||--o{ analysis_jobs : "분석 작업"
    analysis_jobs }o--o| mesh_analyses : "결과"
    quotes ||--o{ quote_items : "품목 (파일 1개 + 옵션)"
    uploaded_files ||--o{ quote_items : "견적 대상 파일"
    uploaded_files |o--o| quotes : "사양서 파일 (견적 1건 전용)"

    quotes |o--o{ ai_call_logs : "AI 호출 (견적 관련)"
    mesh_analyses |o--o{ ai_call_logs : "AI 호출 (임베딩)"
    quotes ||--o{ quote_revisions : "리비전 (DRAFT는 0개)"
    quote_revisions ||--|{ quote_revision_items : "품목 스냅샷"
    quote_items ||--o{ quote_revision_items : "원본 품목"
    quotes ||--o{ review_tasks : "검토"
    review_tasks }o--|| quote_revisions : "검토 대상 리비전"
    quote_revision_items }o--o| mesh_analyses : "측정값 (계산 가능한 결과가 없으면 없음)"
    quote_revisions }o--|| pricing_policies : "적용 버전"
    quote_revision_items ||--o{ dfm_results : "DFM 판정"
    quote_revision_items ||--o{ rag_matches : "보정 근거"
    rag_matches }o--|| print_history : "유사 이력"

    quotes ||--o| orders : "구매됨 (견적당 최대 1번)"
    quote_revisions ||--o| orders : "구매한 리비전"
    orders ||--|{ order_items : "품목"
    quote_revision_items ||--o| order_items : "제작 지시 복사 원본"
    orders ||--|{ order_status_events : "상태 이력"
    orders ||--o{ payments : "결제"
    users ||--o{ notifications : "알림"
    orders |o--o{ notifications : "주문 알림"
    quotes |o--o{ notifications : "견적 알림"
    notifications ||--o| notification_documents : "붙인 PDF"

    service_clients |o--o{ order_status_events : "외부 호출"
```

- 보조 테이블 (다른 테이블과 FK 없이 동작): `outbox_events`, `idempotency_keys`, `daily_sequences`, `login_attempts`, `rate_limit_counters`
- 마스터·정책(`machine_profiles`, `materials`, `finishes`, `material_finishes`, `policy_settings`, `pricing_policies`)의 관계는 8장 마스터·정책 그림에만 표시한다
- 그림에서 생략한 사용자 FK (모두 → `users.id`)
  - `payments.confirmed_by`
  - `review_tasks.assignee_id`·`resolved_by`
  - `quote_revisions.created_by`
  - `policy_settings.updated_by`
  - `pricing_policies.published_by`
  - `refresh_tokens.user_id`
  - `order_status_events.actor_user_id`
- 그림에서 생략한 그 밖의 FK
  - `uploaded_files.current_analysis_job_id` → `analysis_jobs`
  - `quotes.source_order_id` → `orders` (재주문)
  - `ai_call_logs.input_file_id` → `uploaded_files`
  - `ai_call_logs.print_history_id` → `print_history`
  - `quote_revision_items.output_mesh_analysis_id`·`order_items.output_mesh_analysis_id` → `mesh_analyses`
  - `order_items.file_id` → `uploaded_files`

**흐름 요약**

1. 파일 업로드
2. 불변 키로 고정·분석 작업 등록
3. 견적 작성 (`DRAFT`). 품목(파일 + 옵션)을 여러 개 담는다 = 장바구니
4. [견적 받기]
5. 견적서 확정(`QUOTED`, 리비전 + 품목 스냅샷 저장) 또는 검토(`IN_REVIEW`)
6. 구매 (`POST /orders`) → 주문 1건. 견적서 1장 = 주문 1건, 품목 = 주문 품목
7. 운영자 검토·결제 확인
8. MES 제작 (주문 단위 상태)
9. 출고

---

## 3. 파일·분석

고객이 올린 파일을 불변 키로 고정하고, 3D 파일은 비동기로 형상을 분석한다. DB가 작업 상태의 기준이고, Pub/Sub 메시지는 워커를 깨우는 신호다.

### 3.1 테이블

#### `uploaded_files` — 업로드 파일

고객이 올린 3D 파일(`MODEL`)과 사양서(`SPEC_DOC`).

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `public_id` | varchar UK | `fil_8Kd2xQ` |
| `owner_id` | uuid FK → users | 회원 소유. 비회원이면 null |
| `guest_session_id` | uuid FK → guest_sessions | 비회원 소유. 회원이면 null |
| `kind` | file_kind | `MODEL` `SPEC_DOC` |
| `format` | file_format | `STL` `OBJ` `PDF` `PNG` `JPG` |
| `original_name` | varchar | |
| `upload_key` | varchar | 서명 PUT용 임시 키 (`uploads/{임의 값}`) |
| `storage_key` | varchar | `complete` 때 새로 만든 불변 키 (`files/{임의 값}`, 내부 id 미포함) |
| `size_bytes` | bigint | 복사된 불변 객체 기준 |
| `sha256` | char | 워커가 불변 키에서 계산 |
| `unit` | length_unit | `MM` `INCH` |
| `status` | file_status | `UPLOADING` `UPLOADED` `INVALID` |
| `reject_reason` | file_reject_reason | `complete`에서 거절한 이유: `FILE_TOO_LARGE` `UNSUPPORTED_FILE_FORMAT` |
| `current_analysis_job_id` | uuid FK → analysis_jobs | 가장 최근 분석 작업 (상태 표시용) |
| `created_at` | timestamptz | |
| `deleted_at` | timestamptz | 원본 삭제 결정 (업무 트랜잭션) |
| `purged_at` | timestamptz | 원본 객체 삭제 완료 (커밋 후 비동기) |

**제약**
- CHECK: `owner_id`와 `guest_session_id` 중 정확히 하나만 있다

#### `analysis_jobs` — 분석 작업

파일 하나에 대한 분석 실행 1건. `id`가 메시지의 `jobId`.

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | 메시지의 `jobId` |
| `file_id` | uuid FK → uploaded_files | |
| `trigger` | analysis_trigger | `UPLOAD` `CUSTOMER_RETRY` `OPERATOR_REANALYZE` |
| `analysis_key` | varchar | 재사용 키. 워커가 해시 계산 후 채움 |
| `analyzer_version` | varchar | |
| `status` | analysis_job_status | `QUEUED` `RUNNING` `SUCCEEDED` `FAILED` |
| `failure_reason` | analysis_failure_reason | `PARSE_ERROR` `WORKER_ERROR` `QUEUE_TIMEOUT` |
| `attempts` | int | |
| `max_attempts` | int | 기본 3. 분석 요청(`enqueueAnalysis`)은 1로 만든다. 동시 실행 메모리 초과면 워커가 이번 시도 + 1로 늘린다 |
| `attempt_id` | uuid | 현재 점유한 실행의 시도 식별자 |
| `lease_until` | timestamptz | 점유 만료 시각 |
| `attempt_started_at` | timestamptz | 이번 시도 시작 |
| `attempt_deadline_at` | timestamptz | 이번 시도 실행 기한. 시작 + 15분, 작업 전체 기한 이하 |
| `next_attempt_at` | timestamptz | 재시도 가능 시각 |
| `queue_deadline_at` | timestamptz | 첫 점유 대기 기한. 기본 `queued_at` + 30분 |
| `job_deadline_at` | timestamptz | 작업 전체 기한. 기본 `queued_at` + 90분 |
| `last_published_at` | timestamptz | 마지막 발행 시각 |
| `post_process_started_at` | timestamptz | 완료 후처리(임베딩·화면 알림)를 맡은 시각 |
| `post_process_completed_at` | timestamptz | 완료 후처리를 모두 마친 시각 |
| `post_process_attempts` | int | 감시기 재처리 횟수 (최대 3) |
| `last_error` | text | 워커가 남긴 실패 코드(상수만). `MODEL_TOO_COMPLEX`(측정을 시간 안에 끝내지 못함)·`ANALYZER_MEMORY_LIMIT`로 끝난 작업은 BE가 `COMPLEX_MODEL` 검토로 보낸다 |
| `mesh_analysis_id` | uuid FK → mesh_analyses | 성공 시 |
| `reused` | bool | 같은 `analysis_key` 결과가 있어 측정을 건너뜀 |
| `queued_at` | timestamptz | |
| `finished_at` | timestamptz | |

**제약**
- 부분 unique: 진행 중 작업은 파일당 1개

#### `mesh_analyses` — 형상 분석 결과

측정값과 파생 파일. 같은 `analysis_key`면 여러 파일·작업이 함께 쓴다.

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `analysis_key` | varchar UK | sha256 + unit + analyzer_version + settings_hash |
| `analyzer_version` | varchar | |
| `settings_hash` | varchar | |
| `unit` | length_unit | `MM` `INCH` (입력 단위) |
| `measured_target` | measured_target | `ORIGINAL` `REPAIRED` |
| `repair_status` | repair_status | `NOT_NEEDED` `SUCCEEDED` `FAILED` |
| `output_storage_key` | varchar | 출력용 파일 (mm 기준, 수리본 포함). 원본이 mm이고 수리가 필요 없으면 null |
| `bbox_x_mm` `bbox_y_mm` `bbox_z_mm` | numeric | 원본 방향 기준 |
| `orientations` | jsonb | 축 정렬 6방향별 bbox·overhang_ratio |
| `volume_mm3` | numeric | 수리 실패면 null |
| `surface_area_mm2` | numeric | |
| `overhang_ratio` | numeric | 원본 방향 기준으로 보존. DFM·서포트 제거비는 선택한 실제 방향의 `orientations[].overhangRatio` 사용 |
| `is_watertight` | bool | |
| `is_manifold` | bool | 비매니폴드 모서리·꼭짓점 없음 |
| `has_self_intersection` | bool | 자기교차 있음 |
| `triangle_count` | int | |
| `wall_thickness_p01_mm` | numeric | 벽 두께 분포 하위 1% (실제 최솟값 아님) |
| `wall_local_min_mm` | numeric | 측정 상태 v2의 인정 국소 최솟값 (마주 보는 면 기준). `PROBED`일 때만 값, 그 외·v1은 null (`0013`) |
| `min_feature_mm` | numeric | |
| `has_enclosed_cavity` | bool | |
| `measurement_status` | jsonb nullable | DFM-02: 측정 상태·근거 보관. 기존 행은 NULL 유지하며 부재 확인으로 추정하지 않음 |
| `features` | jsonb | RAG용 특징값 원본 |
| `pin_split` | jsonb nullable | 핀 분리 요약 `{ state, p01State, minimumPinWidthMm, reasonCode, p01Reason }` (AI [318](ai/318-pinsplit-contract.md)). 워커가 그대로 저장, 모양이 다르면 null. 저장 전 분석은 null (`0026`, 결정 DFM-11). `reasonCode`·`p01Reason`은 국소 벽·P01 핀 분리를 포기한 사유로 2026-11-19부터 저장한다(코드 모양이 아니면 그 값만 null, 그 전 요약에는 없음). 시간·후보 상한이면 `COMPLEX_MODEL` |
| `mesh_errors` | jsonb nullable | 메시 오류 개수 `{ boundaryEdgeCount, holeCount, nonManifoldEdgeCount, nonManifoldVertexCount, selfIntersection, selfIntersectionPair, selfIntersectionPointMm }` (AI [422](ai/422-mesh-error-counts.md)). 판정에 쓰지 않는 운영자 확인용. 모양이 다르면 null, 저장 전 분석은 null이고 재사용 때 한 번 다시 분석해 채운다 (`0031`, S15P31D110-435) |
| `embedding` | vector | 특징 벡터 (활성 버전으로 생성). **미정**: 차원·구성 (AI 담당 확인) |
| `embedding_version` | varchar | `embedding`을 만든 버전. 활성 버전과 다르면 다시 생성 |
| `preview_storage_key` | varchar | 원본이 10MiB를 넘으면 간략화한 미리보기 메시. 아니면 null |
| `created_at` | timestamptz | |

`measurement_status`는 수치 측정 열·RAG 숫자 특징값 `features`·판정 결과 `dfm_results`와 별도로 보관한다. `0010_dfm_measurement_status`는 nullable 열만 추가하며 기존 값을 추정하거나 채우지 않는다. BE는 [API 12.1](api.md)의 v1 JSON을 검증해 소비한다. v1은 `schemaVersion=1`·`minFeatureMm` 객체만 정의하며 신규 MEASURED는 양수만 허용한다. 상태 없는 기존 수치는 기존 판정(0mm→WARN)을 유지하고 기존 null은 미완료다. NONE_DETECTED는 명시적 부재 근거와 BE가 제공한 승인 프로파일·분석기 버전·설정 일치가 확인될 때만 해당 규칙 PASS로 처리한다. 승인 목록은 BE 코드 상수(`backend/src/dfm/verified-feature-profiles.ts`, 결정 DFM-09)이고 지금은 비어 있으며 임의 JSON으로 부재를 승인하지 않는다. 확정한 계약과 남은 연동은 [DFM-01~05](history/decisions.md)를 따른다. v2(`schemaVersion=2`)는 국소 벽 두께 `wallLocalMinMm` 상태를 더한다. 형식과 판정은 [API 12.1](api.md)의 측정 상태 v2를 따른다.

#### `outbox_events` — 발행 대기 이벤트

분석 작업 등록과 같은 트랜잭션에 쓰고, 발행기가 Pub/Sub에 보낸다.

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `event_type` | varchar | `ANALYSIS_REQUESTED`, `MODEL_JOB_CPU_REQUESTED`(10장 CPU 단계) |
| `aggregate_id` | uuid | 이벤트에 따라 `analysis_jobs.id` 또는 `model_jobs.id` (FK 없음) |
| `payload` | jsonb | |
| `status` | outbox_status | `PENDING` `PUBLISHED` |
| `publish_attempts` | int | |
| `available_at` | timestamptz | 발행 가능 시각 (재시도 대기) |
| `last_error` | text | |
| `created_at` | timestamptz | |
| `published_at` | timestamptz | |

#### `print_history` — 출력 이력

RAG 보정의 비교 대상.

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `history_no` | varchar UK | `PH-0001` |
| `printed_date` | date | |
| `shape_ref` | varchar | `SHP-019` |
| `material_code` | varchar | |
| `layer_height_mm` | numeric | |
| `quantity` | int | |
| `predicted_print_seconds` | int | |
| `actual_print_seconds` | int | |
| `predicted_material_mm3` | numeric | 더미 ml × 1000 |
| `actual_material_mm3` | numeric | |
| `defect` | bool | |
| `defect_type` | varchar | |
| `reprinted` | bool | |
| `features` | jsonb | 형상표에서 붙인 특징값 `bboxXMm`·`bboxYMm`·`bboxZMm`·`volumeMm3`·`surfaceAreaMm2`·`overhangRatio` (mm 단위, -114 임베딩과 같은 키. 오버행 정의가 바뀌면(-107) 다시 가져오고 임베딩 버전을 올림) |
| `embedding` | vector | 특징 벡터 |
| `embedding_version` | varchar | `embedding`을 만든 버전 |

**가져오기** (`db:import-history`, 더미 데이터 폴더의 `print_history_dummy.csv` + `shapes_metadata.csv`)
- 분 → 초(정수로 반올림), ml → mm³(× 1000), 형상 특징은 `shape_id`로 형상표를 붙인다 (더미 데이터 README)
- `history_no`가 같으면 바뀐 칸만 고친다. 다시 실행해도 중복되지 않는다. 특징값이 바뀐 행은 `embedding`·`embedding_version`을 지워 다시 만들게 한다
- 파일에 없는 이력은 지우지 않는다 (`rag_matches`가 참조)
- 잘못된 행이 하나라도 있으면 아무것도 넣지 않고 행 번호·칸을 알려 준다. 한 트랜잭션
- 벡터는 만들지 않는다 (3.15 매일 복구·백필이 만든다). 112 워커 연결(신규 메시 특징값) 전에 넣으면 그 재질 견적은 출력 이력 보정 없이(계수 1.0) 나간다(서버 경고 로그 `RAG_UNAVAILABLE`)

### 3.2 업로드 파일 고정 (`complete`)

순서가 중요하다.

1. **파일 행 선점**
   - 주체 행(사용자·비회원 세션)을 공유 잠금으로 잡는다 (1장 잠금 순서)
   - `UPDATE uploaded_files SET status = 'UPLOADED' WHERE id = :id AND status = 'UPLOADING' AND deleted_at IS NULL AND <소유 조건>`으로 선점하고 바로 커밋한다. 이긴 요청만 진행한다
   - 저장소 작업(수십 초) 동안 잠금과 DB 연결을 쥐지 않는다 — 쥐면 저장소 지연 한 번에 연결 풀이 묶여 다른 요청까지 실패한다
   - 진 요청·재호출은 파일 상태로 판단한다 (아래 표). 복사 중(`UPLOADED`인데 `storage_key` 없음)에 파일을 쓰는 요청은 업로드 중과 같이 `409 FILE_NOT_READY` (1.9)
2. **불변 키로 복사** (이긴 요청, DB 밖)
   - 임시 키를 매번 새로 만든 불변 키(`files/{임의 값}`, 경로에 내부 id를 넣지 않음)로 서버 측 복사한다
   - 복사 전에 임시 객체 크기·형식을 HEAD로 확인해 100MB 초과·형식 불일치면 복사하지 않는다
   - 복사본은 크기만 임시 객체와 비교한다. 다르거나 없으면 `503`으로 되돌린다
   - 시간 제한: HEAD 5초, 복사 30초
3. **기록** — 두 번째 트랜잭션에서 선점 상태(`UPLOADED`·`storage_key` 없음·삭제 안 됨) 그대로일 때만 `storage_key`·`size_bytes`를 기록하고 분석 작업을 만든다. 커밋 후 임시 키를 삭제한다
4. **실패** — 기록 전에 실패하면 파일을 `UPLOADING`으로 되돌려 `complete`를 다시 부를 수 있다. 남은 복사본은 DB에 키가 없으므로 고아 객체 정리(3.14)로 지운다
5. **재호출** — 저장소를 건드리지 않고 기존 작업을 돌려준다 → 같은 서명 URL로 다시 올려도 불변 원본은 바뀌지 않는다
6. 이후 분석·3D 뷰어·출력 파일은 모두 불변 키만 읽는다

| 코드 | 언제 |
|---|---|
| `503 STORAGE_UNAVAILABLE` (+`Retry-After`) | HEAD·복사가 시간 제한을 넘거나 저장소 오류(5xx·연결 실패, HEAD 응답에 크기 없음). 파일을 `UPLOADING`으로 되돌린다 (남은 복사본은 고아 정리). 같은 `complete`를 다시 호출 |
| `409 UPLOAD_NOT_FOUND` | HEAD가 임시 객체를 찾지 못함 (PUT이 아직 안 끝남). `UPLOADING`으로 되돌림. 서명 URL이 아직 유효하면 같은 URL로 다시 PUT, 지났으면 새로 업로드 |
| `413` / `400` | 크기·형식이 어긋남 (아래). 거절된 파일(`INVALID` + `reject_reason`)의 진 요청·재호출도 처음과 같은 응답 |
| `410 FILE_DELETED` | 진 요청·재호출인데 그 밖의 이유로 삭제된 파일 (1시간 정리, 업로드 뒤 사양서 정리·교체·탈퇴·비회원 정리) |
| `409 FILE_NOT_READY` | 진 요청·재호출인데 다른 요청이 아직 복사 중(`UPLOADED`·`storage_key` 없음)이거나 되돌려 `UPLOADING`인 파일 → 잠시 뒤 다시 호출 |
| 성공 | 진 요청·재호출인데 업로드가 끝난 파일 → 파일 상태와, 있으면 분석 작업 |

**크기·형식이 어긋날 때**
- 롤백하지 않는다. 같은 트랜잭션에서 파일을 `INVALID` + `reject_reason` + `deleted_at`으로 커밋한다 (`storage_key`는 기록하지 않음)
- 그 뒤 임시 키를 즉시 삭제한다 (복사 전에 거절하므로 복사본은 없다)
- → 다른 `complete`가 끼어들 틈이 없고, 상한·가져오기·세션 판정에서 자동으로 빠진다

**끝나지 않은 업로드**
- 업로드 URL을 받고 1시간 안에 `complete`되지 않은 `UPLOADING` 파일은 정리 작업이 `deleted_at`을 기록한다 (URL 유효 5분, 100MB 업로드에 충분한 여유). `complete`가 선점한 뒤 복사 중에 끊겨 키 없이 `UPLOADED`로 남은 파일은 1시간 5분 뒤에 지운다: 1시간이 지나면 `UPLOADING` 행이 먼저 지워져 그 뒤엔 선점이 없고, 선점은 정리 실행(5분 간격) 사이에만 생기며 복사는 최대 40초라 다음 실행 때는 끝나 있다 → 1시간 직전에 선점한 `complete`를 복사 중에 지우지 않는다
- 1번의 `deleted_at IS NULL` 조건 때문에 늦게 온 `complete`는 이기지 못한다
- `uploads/`에 남은 객체는 1일 뒤 자동 삭제된다

### 3.3 서명 URL

- PUT은 형식별 `Content-Type`을 서명에 고정한다
- GET은 형식별 `Content-Type`과 `Content-Disposition: attachment`를 지정한다
- → 사양서로 올린 HTML 등이 저장소 도메인에서 웹 페이지로 열리지 않는다

### 3.4 분석 구성 요소

| 구성 요소 | 책임 |
|---|---|
| NestJS API | 업로드 파일 고정, 분석 작업 등록(`analysis_jobs` + `outbox_events`를 한 트랜잭션에), 상태 조회, DFM 판정·가격 계산, 임베딩 생성, `LISTEN`으로 알림 수신 → SSE |
| 발행기 (NestJS 스케줄러) | `outbox_events`의 `PENDING`을 Pub/Sub에 발행한 뒤 `PUBLISHED`로 바꾸고, 이어서 작업의 `last_published_at` 갱신(감시기와 교착하지 않게 따로 한 문장). 실패하면 `PENDING` 유지·재시도 (아래 발행기) |
| 감시기 (NestJS 스케줄러) | 기한 초과·점유 만료·재시도 대기 작업 처리, 끝나지 않은 완료 후처리 복구 (3.11) |
| Python 워커 (별도 VM) | Pub/Sub Pull로 메시지 수신 → DB에서 작업 점유(커밋) → ACK → 트랜잭션 밖에서 불변 키를 읽어 측정·수리·출력용 파일·(10MiB 초과면) 미리보기 메시 생성 (별도 프로세스, 시도 기한 15분) → 결과 저장 + `pg_notify` (짧은 한 트랜잭션) |
| 프론트 | SSE 신호를 받으면 다시 조회. 분석 중에는 3초 간격 재조회로 알림 유실에 대비 |

### 3.5 분석 대상·작업 생성

- `kind = MODEL` 파일만 분석한다. 사양서(`SPEC_DOC`)는 분석 작업을 만들지 않는다
- 작업은 `complete`의 이긴 요청만 만든다 (3.2)
- 진행 중 작업은 파일당 1개 (부분 unique)

### 3.6 메시 오류와 계산 가능한 결과

**메시 오류**
- watertight 아님·비매니폴드·자기교차 중 하나라도 있으면 자동 수리 대상
- 수리 뒤 세 조건을 다시 측정한다
  - 모두 해소 → `repair_status = SUCCEEDED`, DFM `MESH_ERROR = WARN`
  - 하나라도 남음 → `FAILED`, `MESH_ERROR = FAIL`, 계산하지 않음
- `is_watertight`·`is_manifold`·`has_self_intersection`은 수리 전 원본에서 잰 값이다 (원인 설명용)
- 자기교차는 삼각형끼리 교차하는지로 판정한다. 밀폐 공동처럼 안쪽 셸이 겹쳐 있는 것은 해당 없음

**계산 가능한 분석 결과**
- = 그 파일의 `SUCCEEDED` 작업에 연결되어 단위·분석기·분석 키가 일치하며, BE DFM 소비 검증에서 `canCalculate=true`인 결과. `repair_status=FAILED`·필수 측정 누락·상태 모순은 제외한다 (DFM-06, S15P31D110-156)
- 파일 분석 화면의 `computable`은 측정값을 보여 줄 수 있는지(현재 버전·수리 성공)만 본다. DFM `canCalculate`와 다르다. 국소 벽 두께 미측정·미세 피처 측정 실패 결과는 화면에서 `computable`이지만 견적은 검토로 간다(미세 피처 `NOT_RUN`은 경고로 계산, 결정 DFM-10)
- 분석기 버전은 BE의 현재 요청 버전(`ANALYZER_VERSION`)과 같아야 한다. 측정 상태 v2 전환처럼 버전이 바뀌면 옛 결과는 완전해도 쓰지 않고 재분석한다 (3.12). 옛 v1 결과가 국소 벽 두께 없이 P01만으로 얇은 벽을 통과시키지 않게 한다 (S15P31D110-208)
- 수리에 실패한 메시(세 조건 중 하나라도 남음)는 부피가 정해지지 않아 계산하지 않는다 → `MESH_ERROR = FAIL`로 검토 큐 (`calc_status = NOT_COMPUTED`)

**견적이 쓰는 분석 결과**
- 확정된 리비전: 리비전의 `mesh_analysis_id`
- 미리보기·견적 받기: 그 파일의 가장 최근 계산 가능한 결과
- "최근"은 이 문서 전체에서 그 파일의 분석 작업 `finished_at` 기준이다. 재사용으로 연결된 결과도 결과의 생성 시각이 아니라 연결한 작업의 완료 시각으로 센다
- `current_analysis_job_id`는 화면의 진행 상태 표시용이다. 재분석이 진행 중이거나 실패해도 기존 결과로 계속 계산한다 (현재 분석기 버전의 결과만)
- 새 부분 성공보다 과거의 완전한 결과를 우선한다. 완전한 결과가 없고 현재 작업이 대기·진행 중이면 `QUOTE_NOT_READY`, 작업이 끝났는데도 없으면 견적 확정에서 `IN_REVIEW`·검토 건·사유·대상 품목을 함께 저장한다. 측정 완료와 제조성 PASS는 별개이며, 수치가 완비된 DFM FAIL도 검토 대상이다.

### 3.7 재사용·형식 검증

**재사용**
- 워커가 불변 키를 읽으며 sha256을 계산해 `uploaded_files.sha256`·`analysis_jobs.analysis_key`를 채운다
- 같은 `analysis_key`의 성공 결과가 있으면 측정을 건너뛰고 연결한다 (`reused = true`)
- 다시 쓰면 안 되는 결과는 이 작업만의 키(`sha256([analysis_key, 작업 id])`)로 저장하고 작업의 `analysis_key`도 그 키로 바꾼다. 다음 작업은 같은 파일이어도 새로 분석한다 (S15P31D110-442)
  - 시간·메모리 상한으로 빠진 측정(`*_TIME_LIMIT`·`*_TIMEOUT`·`*_MEMORY_LIMIT`·`ANALYSIS_DEADLINE_EXCEEDED`)이 있는 결과: 다시 분석하면 측정될 수 있다
  - 벽 두께 P01·내부 빈 공간·자기 교차가 빈 결과(P01은 국소 벽 `NUMERIC_RANGE_UNSUPPORTED` 제외): 빈 사유가 DB 행에 남지 않아 재사용할 때 다시 검증할 수 없다
- 클라이언트가 보낸 해시는 신뢰하지 않는다
- `reused`는 운영자·관리자에게만 노출한다

**형식 검증**
- 크기·확장자는 `complete`에서, STL/OBJ 파싱은 워커에서 검사한다
- 파싱할 수 없으면 작업 `FAILED` (`PARSE_ERROR`)
- 파일을 `INVALID`로 바꾸는 것은 그 파일에 성공 결과가 한 번도 없을 때만이다 (업로드 직후 분석이든 재분석이든 같음)
- 성공 결과가 있는 파일은 재분석이 실패해도 상태를 바꾸지 않는다
- 판정은 워커의 실패 저장 트랜잭션 안에서 조건부 한 문장으로 한다: `... WHERE id = :fileId AND status = 'UPLOADED' AND NOT EXISTS (그 파일의 SUCCEEDED 작업)`. 파일당 진행 중 작업은 1개라 성공 저장과 겹치지 않는다
- 파일이 `INVALID`가 되면 그 파일의 견적은 미리보기·확정·구매 불가. 이미 만든 주문에는 영향 없음 (운영자 판단)
- 파싱 실패는 고객 입력 오류라 검토 큐로 보내지 않고 재업로드를 안내한다

### 3.8 작업 점유

원자적으로 점유한다.

```sql
UPDATE analysis_jobs AS j
   SET status = 'RUNNING', attempt_id = :newAttemptId, attempts = attempts + 1,
       attempt_started_at = clock_timestamp(),
       attempt_deadline_at = LEAST(clock_timestamp() + interval '15 minutes', job_deadline_at),
       lease_until = LEAST(clock_timestamp() + interval '3 minutes', job_deadline_at),
       next_attempt_at = NULL, failure_reason = NULL, finished_at = NULL
  FROM uploaded_files AS f
 WHERE j.id = :jobId AND j.file_id = f.id AND f.id = :fileId AND f.kind = 'MODEL'
   AND f.deleted_at IS NULL AND f.status IN ('UPLOADED', 'INVALID')
   AND f.storage_key = :storageKey AND f.unit = :unit AND j.analyzer_version = :analyzerVersion
   AND j.attempts < j.max_attempts
   AND clock_timestamp() < j.job_deadline_at
   AND (
         (j.status = 'QUEUED' AND (j.next_attempt_at IS NULL OR j.next_attempt_at <= clock_timestamp())
          AND (j.attempts > 0 OR clock_timestamp() < j.queue_deadline_at))
      OR (j.status = 'RUNNING' AND j.lease_until < clock_timestamp())
   )
   AND EXISTS (SELECT 1 FROM outbox_events e WHERE e.aggregate_id = j.id
               AND e.event_type = 'ANALYSIS_REQUESTED' AND e.payload = :payload)
RETURNING j.attempt_id, j.attempt_deadline_at - clock_timestamp() AS remaining,
          f.format, f.size_bytes;
```

- 첫 시도(`attempts = 0`)는 첫 대기 기한(`queue_deadline_at`) 안일 때만 점유한다
- 요청 메시지의 파일·저장 키·단위·분석기 버전이 지금 행과 같고, 같은 내용의 outbox 행이 있을 때만 점유한다
- 점유 문장이 커밋된 뒤 ACK한다
- 분석은 DB 트랜잭션 밖에서 별도 프로세스로 실행한다
- 점유 연장: 분석 중 1분마다 `SET lease_until = LEAST(clock_timestamp() + interval '3 minutes', attempt_deadline_at) WHERE id = :jobId AND status = 'RUNNING' AND attempt_id = :mine AND lease_until > clock_timestamp() AND clock_timestamp() < attempt_deadline_at`
  - 0행이면(점유를 잃었거나 기한이 지남) 분석 프로세스를 즉시 종료하고 아무것도 쓰지 않는다
- 시도 기한(`attempt_deadline_at` = 시도 시작 + 15분, 작업 전체 기한을 넘지 않음)이 되면 워커가 분석 프로세스를 강제 종료한다
  - 점유 결과로 받은 남은 시간 `remaining`을 워커의 단조 시계로 잰다 → 워커 VM 시계 차이와 무관
  - 점유도 그 시각에 만료되므로 감시기가 재시도 또는 실패 처리한다
- 측정 마감 시각 = min(시도 기한 − 업로드·저장 여유 60초, 시작 + 240초). 마감 + 30초가 지나도 안 끝나면 분석 프로세스를 죽이고 `last_error = MODEL_TOO_COMPLEX`(240초를 다 받지 못한 시도는 `ANALYSIS_TIME_EXHAUSTED`). 분석기 안의 시간 상한 측정 단계는 합쳐 90초 ([AI 복잡한 모델 검토](./ai/complex-model-review.md)). 자식이 측정 함수를 부르기 직전에 잰 남은 초를 넘긴다 (`remaining_seconds`, 선언한 함수만, 자식 시작 시간이 빠짐). 자식을 띄우기 전과 호출 직전에 60초 미만이면 측정하지 않고 일시 오류 `ANALYSIS_TIME_EXHAUSTED` → 짧은 예산의 미측정이 성공 저장·재사용되지 않게
- 점유 실패(이미 끝났거나, 다른 실행이 유효하게 점유 중이거나, 재시도 대기 전이거나, 한도·전체 기한·첫 대기 기한 초과, 파일 삭제) → 처리하지 않고 ACK
- Pub/Sub의 ACK 기한 연장 기능에 의존하지 않는다

### 3.9 워커의 결과 저장

- 워커의 모든 쓰기는 유효한 내 점유일 때만 한다: `WHERE id = :jobId AND status = 'RUNNING' AND attempt_id = :mine AND lease_until > clock_timestamp() AND clock_timestamp() < attempt_deadline_at`
- 갱신된 행이 0개면 점유가 넘어갔거나 기한이 지난 것이므로 트랜잭션 전체를 버린다 → 기한을 넘긴 시도의 늦은 결과는 감시기가 처리하기 전이어도 저장되지 않는다
- 결과 저장은 분석이 끝난 뒤 짧은 한 트랜잭션으로 한다

| 결과 | 저장 |
|---|---|
| 성공 | `mesh_analyses` 저장(`analysis_key` 충돌 시 기존 결과 사용) + 작업 `SUCCEEDED` + 파일이 `INVALID`였으면 `UPLOADED`로 복구 + `pg_notify` |
| 일시 오류 | 작업 `QUEUED`, `next_attempt_at = now() + 대기시간`, `last_error` |
| 시도 한도 초과 | 작업 `FAILED` (`WORKER_ERROR`) + `pg_notify` |
| 파일 결함 | 작업 `FAILED` (`PARSE_ERROR`) + 그 파일에 성공 결과가 한 번도 없으면 파일 `INVALID` + `pg_notify` |

- 모든 종료 전이(`SUCCEEDED`·`FAILED`, 워커든 감시기든)에서 `finished_at`을 기록한다 → 감시기 5와 "최근" 판단의 기준

### 3.10 시각 기준

- 점유·연장·저장의 만료 판단은 `clock_timestamp()`(실제 시각)로 한다
- `now()`는 트랜잭션 시작 시각이라 트랜잭션이 길어지면 낡은 값이 된다
- 감시기처럼 자동 커밋되는 한 문장은 `now()`와 실제 시각이 같으므로 `now()`를 써도 된다

### 3.11 감시기

- 1~4의 쓰기는 조건부 한 문장
- 5는 조건부 한 문장으로 후처리를 다시 맡은 뒤 완료 후처리 순서(3.13: 잠금 밖 AI 호출 → 짧은 트랜잭션)를 따른다
- 재발행은 그 작업의 outbox 행을 `PENDING`(발행 가능 시각 = 지금)으로 되돌리고, 같은 문장에서 `last_published_at = now()`. 새 행을 만들지 않는다 → 워커는 내용이 같은 outbox 행이 있는지만 확인하므로 결과가 같고 행이 쌓이지 않는다
- 1~3에서 `FAILED`로 끝낼 작업(전체 기한·첫 대기 기한 초과, 시도 소진)은 재발행하지 않는다. 실패 처리가 잠김·한 회차 100건 제한으로 남겼어도 다음 회차에 끝낸다 (워커 점유도 같은 조건으로 거절하므로 재발행해도 쓸모가 없다)

1. **전체 기한 초과**
   - 조건: `status = 'QUEUED'` 또는 (`status = 'RUNNING' AND lease_until < now()`)이고 `job_deadline_at < now()`
   - → `FAILED`. 사유는 `attempts = 0`이면 `QUEUE_TIMEOUT`, 아니면 `WORKER_ERROR` (점유 만료였으면 `last_error`에 '점유 만료(시도 N)') → 알림
   - 워커가 점유한 뒤 죽고 워커 VM이 계속 내려가 있어도 여기서 반드시 끝난다
2. **첫 점유 대기 초과**
   - 조건: `status = 'QUEUED' AND attempts = 0 AND queue_deadline_at < now()` → `FAILED` (`QUEUE_TIMEOUT`)
   - 한 번이라도 시도한 작업은 재시도 대기 중이어도 이 조건으로 끝내지 않는다
3. **점유 만료**
   - 조건: `status = 'RUNNING' AND lease_until < now()`
   - `attempts >= max_attempts`면 `FAILED` (`WORKER_ERROR`)
   - 아니면 `last_published_at`이 1분 이상 지났을 때만 재발행
   - 둘 다 `last_error`에 '점유 만료(시도 N)'를 기록한다 → 운영자가 시간 초과·워커 종료를 구분
4. **재시도 대기 끝**
   - 조건: `status = 'QUEUED' AND COALESCE(next_attempt_at, queued_at) <= now() AND ((last_published_at IS NULL AND queued_at < now() - interval '1 minute') OR last_published_at < now() - interval '1 minute')` → 재발행
   - 첫 발행 전 1분은 발행기에 맡긴다
5. **완료 후처리 미완료**
   - 조건: 끝난 작업 중 `post_process_completed_at IS NULL`이고, (`post_process_started_at IS NULL`이고 `finished_at`이 1분 이상 지남) 또는 (`post_process_started_at`이 5분 이상 지남)
   - → `post_process_started_at`을 조건부로 다시 찍고, 이긴 인스턴스가 후처리를 다시 한다
   - 작업당 3번까지 (`post_process_attempts`). 3번을 넘으면 `post_process_completed_at`을 찍고 포기한다
   - 한 건씩 맡고 한 회차에 최대 10건. 한꺼번에 맡으면 뒤쪽 작업이 기다리는 사이 5분이 지나 다른 인스턴스가 또 맡을 수 있다
   - 1~4와 따로 돈다. 임베딩 호출로 몇 분 걸려도 기한 처리·재발행이 밀리지 않게. 서버가 꺼지기 시작하면 하던 한 건만 마치고 새로 맡지 않는다
   - 포기한 뒤 임베딩이 없으면 견적 때 한 번 더 시도하고, 그래도 없으면 계수 1.0(경고 로그 `RAG_UNAVAILABLE`, 검토 아님)
   - → LISTEN하는 인스턴스가 없던 순간, 임베딩 저장 뒤 화면 알림 전에 인스턴스가 죽은 경우도 복구한다

- 조건부 갱신이라 API 인스턴스가 여러 대여도 같은 작업을 동시에 재발행·실패 처리하지 않는다
- 워커가 잠근 작업은 건너뛰고(`SKIP LOCKED`) 다음 회차(30초 뒤)에 본다
- 워커는 outbox에 쓰지 않는다

**발행기** (1초마다)
- 발행 가능 시각이 지난 `PENDING` 중 작업이 `QUEUED`·`RUNNING`인 행을 최대 10건 집어 한 요청으로 보낸다. 끝난 작업의 행은 보내지 않고 남긴다
- 집은 행은 발행 가능 시각을 30초 뒤로 미뤄 다른 인스턴스가 집지 않는다. 발행 중 죽으면 30초 뒤 다시 보낸다 (중복 메시지는 워커의 작업 점유가 막는다)
- 실패(오류 응답·10초 초과·연결 실패·응답 형식 틀림)하면 `PENDING` 그대로, `publish_attempts + 1`, `last_error`에 코드만, 5초·30초 뒤, 3번째부터 60초 뒤 다시. 끝까지 못 보내면 감시기 1·2가 작업을 끝낸다
- `PUBSUB_TOPIC_ID`가 없으면 켜지 않는다 (로컬은 워커 `--mode local`이 outbox를 직접 읽음)

### 3.12 재분석

**고객** — `POST /files/{fileId}/reanalyze`
- 계산 가능한 결과(화면 기준 `computable`: 현재 분석기 버전으로 성공하고 수리 실패가 아닌 결과)가 없는 자기 파일만 다시 요청할 수 있다. 현재 작업이 아래 중 하나여야 한다
  - `WORKER_ERROR`·`QUEUE_TIMEOUT`으로 실패
  - 옛 분석기 버전으로 성공 (버전이 바뀌어 그 결과를 쓰지 않음, 3.6). 화면 안내는 `ANALYSIS_FAILED`
- 파일당 최근 24시간에 3번
- 그 외 상태면 `409 ANALYSIS_NOT_RETRYABLE`

**운영자** — `POST /admin/files/{fileId}/reanalyze`
- 결과와 상관없이 새 작업을 만든다 (워커 수정 후 등)
- 단 업로드가 끝나(`storage_key` 있음) 원본이 남아 있는 `MODEL` 파일만
- 사양서는 고객 경로와 같이 `404`, 그 외는 `409 ANALYSIS_NOT_RETRYABLE` / `410 FILE_DELETED`
- 크기·형식으로 거절된 파일은 `storage_key`가 없고 삭제 처리돼 불가 (`410 FILE_DELETED`)

**공통**
- 진행 중 작업이 있으면 `409 ANALYSIS_IN_PROGRESS`
- 분석기 버전·설정이 같으면 기존 결과가 재사용된다. 측정을 다시 하려면 분석기 버전·설정을 바꾼다
- 재분석이 실패해도 기존 성공 결과는 그대로이고, 성공 결과가 있는 파일은 `INVALID`가 되지 않는다

### 3.13 완료 후처리 (한 인스턴스만)

1. 워커가 결과·실패를 저장하는 같은 트랜잭션에서 `pg_notify('analysis_events', jobId)`
2. 모든 API 인스턴스가 받지만, `UPDATE analysis_jobs SET post_process_started_at = now() WHERE id = :jobId AND post_process_started_at IS NULL RETURNING`으로 이긴 한 인스턴스만 후처리한다
3. **임베딩 생성** — 계산 가능한 결과(`SUCCEEDED`이고 수리 실패 아님)이고, `embedding`이 없거나 `embedding_version`이 활성 버전과 다를 때만 만든다
   - AI 호출은 트랜잭션 밖. 호출 시간 제한 30초 (감시기 5의 재처리 간격 5분보다 짧음)
   - 이미 있으면 건너뛰고 4로
4. **짧은 트랜잭션에서**
   - 임베딩 저장: 그사이 특징값이 바뀌지 않았을 때만 `UPDATE mesh_analyses SET embedding, embedding_version WHERE id = :id AND features = :features` (미리보기·견적 경로와 같은 함수)
   - 그 파일을 쓰는 견적마다 `pg_notify('quote_events')`
   - `post_process_completed_at` 기록

- 임베딩 생성이 실패하면 4에서 화면 알림만 보내고 완료는 찍지 않는다 → 감시기 5가 다시 처리
- `NOTIFY`는 저장되지 않는 신호라 그 순간 LISTEN 중인 인스턴스가 없으면 사라진다 → 감시기 5와 프론트 3초 재조회가 함께 복구
- LISTEN은 인스턴스마다 전용 연결 하나로 한다(풀 연결은 반납되면 LISTEN이 풀림). 끊기면 5초 뒤 다시 연결하고, 연결될 때마다 열린 SSE에 `QUOTE_UPDATED`를 한 번 보낸다
- 방화벽 유휴 종료·DB 전환으로 조용히 끊기면 오류가 오지 않으므로 30초마다 `SELECT 1`(10초 제한)로 확인하고, 실패하면 다시 연결한다
- 별도 완료 토픽은 없다 → 인프라는 환경별 토픽·구독 1개

### 3.14 출력용 파일·미리보기 메시

**출력용 파일**
- 입력 단위가 `INCH`이거나 메시를 수리했으면, 워커가 mm 기준으로 정규화한 출력용 파일을 만들어 `output_storage_key`에 저장한다
- 원본이 mm이고 수리가 필요 없으면 null (불변 원본을 그대로 출력)
- MES는 항상 mm 파일을 받는다
- 수리했으면 고객 화면에 수리 사실을 표시한다 (`repair_status`)

**미리보기 메시**
- 원본이 10MiB를 넘으면 워커가 삼각형 수를 줄인 미리보기 메시(목표 5MiB 이하, 원본 단위 그대로)를 만들어 `preview_storage_key`에 저장한다
- 3D 뷰어는 미리보기가 있으면 미리보기, 없으면 원본을 받는다 (`GET /files/{fileId}/download-url?purpose=PREVIEW`)
- 치수·견적은 항상 원본(수리본) 측정값 기준. 미리보기는 표시용

**공유 파일 보관**
- 출력용 파일·미리보기 메시는 소유자가 아니라 분석 결과 기준 경로에 두고, 여러 견적·주문이 함께 쓴다
- 시도마다 다른 경로(`analyses/{analysis_key}/{attempt_id}/...`)에 쓰고, 실제 키를 `output_storage_key`에 기록한다
  - → 같은 내용 파일의 동시 분석이나 점유를 잃은 이전 시도가 이미 커밋된 출력 파일을 덮어쓰지 않는다
- DB에 기록된 키만 유효하다
- 형상 파생 파일이라 비회원 정리·탈퇴 때 지우지 않는다
- **미정**: 보관 기간 (기업 확인)

**고아 객체 정리**
- 하루 한 번 `files/`·`analyses/`에서 1일 지난 객체를 DB(`uploaded_files.storage_key`, `mesh_analyses.output_storage_key`·`preview_storage_key`)와 대조한다
- 기록되지 않은 객체를 삭제한다 (롤백된 업로드 복사본, 점유를 잃었거나 `analysis_key` 충돌에서 진 시도의 출력 파일)
- 1일 안 된 객체는 아직 커밋 전일 수 있어 남긴다. 기록된 키는 삭제 표시된 파일도 남긴다 (원본 삭제는 1.3)
- `uploads/`는 버킷 수명 규칙(1일)이, `model-jobs/`는 자연어 3D 결과 정책(175 후속)이 맡는다
- 버킷을 그 DB만 쓰는 배포에서만 켠다 (`STORAGE_ORPHAN_CLEANUP=1`, 기본 꺼짐). 다른 DB가 같은 버킷을 쓰면 그 DB의 객체를 고아로 보고 지운다
- 저장소 장애면 그 회차를 멈추고 다음 날 다시 한다. 그 밖의 삭제 오류는 그 객체만 건너뛴다

### 3.15 임베딩·RAG 검색

- `mesh_analyses.embedding`·`print_history.embedding`에 저장하고, 만든 버전을 `embedding_version`에 함께 기록한다
- 활성 버전은 배포 코드의 상수다 (AI 모듈이 `embedShape` 결과와 함께 돌려주는 버전). 관리자 설정이 아니라 화면에서 바꿀 수 없다
- 한 인스턴스의 생성·검색은 항상 같은 버전을 쓴다

**생성**
- 분석 성공 후처리에서 `embedding`이 없거나 버전이 다르면 만든다 (3.13)
- 미리보기·견적 받기·옵션 변경·운영자 조정 때 대상 메시의 활성 버전 임베딩이 없으면, 잠금 밖에서 시간 제한(5초)을 두고 한 번 만든다
- 그래도 없으면 그 품목은 보정계수 1.0으로 계산하고 검토로 보내지 않는다. 같은 재질 이력이 있는데 못 쓴 것이면 서버 경고 로그 `RAG_UNAVAILABLE`을 남긴다(이력 0건이면 로그도 없다). 2026-11-19 결정 전에는 검토 사유 `RAG_UNAVAILABLE`이었다: 고객이 할 일이 없는 서버 문제로 운영자 확인을 받게 해서 뺐다
- 미리보기와 견적 받기는 같은 판정 함수를 쓴다. 같은 입력·정책·임베딩 버전·이력 상태면 결과가 같다
- 그 사이 임베딩이 새로 생기거나, 이력·날짜가 바뀌거나, 롤링 배포로 버전이 섞이면 결과가 달라질 수 있다 → "미리보기 = 확정"을 단위 테스트 기준으로 쓰지 않는다
- 미리보기·견적 경로(후처리도)의 생성은 `ai_call_logs`에 남기지 않는다. 최근 실패면 호출 건너뛰기·같은 메시 동시 호출 합치기는 아직 없다 (지금 제공자는 로컬 계산이라 불필요. 모델 호출 제공자로 바꿀 때 추가)

**RAG 검색**
- 대상 메시와 이력 모두 활성 버전으로 만든 `embedding`끼리만 비교한다 (`WHERE embedding_version = :active AND material_code = :m`)
- 이력이 적은 동안(수천 건 이하)은 인덱스 없이 정확 검색
- 커지면 `print_history.embedding`에 부분 인덱스를 둔다. 근사 인덱스는 재질 필터를 검색 뒤에 적용해 후보가 모자랄 수 있으므로, pgvector 0.8 이상의 반복 스캔을 쓰거나 정확 검색을 유지한다
- 같은 재질 이력이 있는데 활성 버전 후보가 0건이면(이력 임베딩 누락) 보정계수 1.0 + 경고 로그 `RAG_UNAVAILABLE` → 로그 없이 조용히 1.0이 되지 않는다

**버전 바꾸기 (배포 절차)**
1. 새 버전 코드로 백필 스크립트(`db:backfill-embeddings`)를 먼저 실행한다. 모든 이력과 열린 견적(`DRAFT`·`QUOTED`·`IN_REVIEW`) 품목 파일의 성공한 분석 메시(수리 실패 제외, 3.13 후처리와 같음)의 `embedding`·`embedding_version`을 새 버전으로 갱신 (행 단위 조건부 `UPDATE … WHERE embedding_version IS DISTINCT FROM :new`, 그사이 특징값이 바뀌었거나 이미 새 버전이 된 행은 건너뜀)
2. 백필이 끝난 뒤 새 버전을 배포한다 (배포 점검 항목). 백필은 활성 버전이 없거나, 하나라도 못 채우거나, "활성 버전 이력 수 ≠ `print_history` 수"면 종료 코드 1로 끝난다

- 롤링 배포 중 옛 버전 인스턴스는 이력 후보가 0건이 되어, 그 시간대의 견적이 보정 없이(계수 1.0) 나갈 수 있다 → 배포 시간대를 짧게 하고 `RAG_UNAVAILABLE` 경고 로그로 확인한다
  - 옛 버전 인스턴스의 매일 복구가 그 사이 돌면 이력을 옛 버전으로 되돌릴 수 있다 → 새 인스턴스의 기동 1분 뒤 복구가 다시 채운다
- 이력 임베딩 복구: 서버가 기동 1분 뒤와 그 뒤 하루 한 번, 활성 버전이 아닌 이력(가져오기 직후·생성 실패 등)을 한 건씩 채운다 (30초 제한, 연속 3번 실패하면 나머지는 다음 회차, 서버가 멈추면 진행 중인 호출을 끊고 다음 회차로). 활성 버전이 없으면 채우지 않는다. 메시는 감시기 5가 맡는다
- 백필·복구의 호출마다 `ai_call_logs`에 `EMBED`를 남긴다 (대상 이력·메시, 요청 버전, 지연시간, 실패면 `EMBED_FAILED`)
- 복구 회차가 끝날 때(첫 회차가 기동 점검) "활성 버전 이력 수 = `print_history` 수"를 확인해 다르면 경고한다. 제공자가 없는 경우와 백필 누락을 다른 문구로 구분한다

---

## 4. 견적

견적서 1장 = 품목 여러 개 (장바구니). 품목 = 3D 파일 1개 + 재질·수량·후공정·레이어 두께. 견적을 받거나 바꿀 때마다 견적서 전체의 스냅샷(리비전)을 만든다.

### 4.1 테이블

#### `quotes` — 견적서

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `quote_no` | varchar UK | `Q-261020-0007` (순번 4자리 이상) |
| `customer_id` | uuid FK → users | 회원 소유. 비회원이면 null |
| `guest_session_id` | uuid FK → guest_sessions | 비회원 소유. 회원이면 null |
| `status` | quote_status | `DRAFT` `IN_REVIEW` `QUOTED` `ACCEPTED` `REJECTED` `EXPIRED` |
| `request_text` | text | 사양서 (글) |
| `spec_file_id` | uuid FK → uploaded_files | 사양서 (PDF·이미지, P1) |
| `customer_note` | text | 자유 요청사항 |
| `requested_due_date` | date | |
| `needs_review` | bool | AI 해석이 주의 키워드·사양서 못 읽음·사양서 치수 다름을 만남, 또는 회차 상한의 마지막 회차가 미해결 (4.4) |
| `source_order_id` | uuid FK → orders | 재주문으로 만든 경우 원래 주문 |
| `current_revision_no` | int | `DRAFT`는 null |
| `expires_at` | timestamptz | `QUOTED`가 될 때마다 + `PRICING.quote_validity_days`(기본 14)일 (4.17) |
| `created_at` `updated_at` | timestamptz | |
| `deleted_at` | timestamptz | 고객 버리기 (soft delete, 4.5) |

**제약**
- CHECK: `customer_id`와 `guest_session_id` 중 정확히 하나만 있다
- `spec_file_id` unique (사양서 파일은 견적 1건 전용)

#### `quote_items` — 작업 중 품목

`DRAFT`에서 담고 고치는 품목. 리비전을 만들 때 `quote_revision_items`로 복사된다.

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `quote_id` | uuid FK → quotes | |
| `item_no` | int | 견적 안 순번. 1부터 발급 순서대로, 뺀 번호는 재사용 안 함, 99까지만 발급 |
| `file_id` | uuid FK → uploaded_files | 3D 파일 (`MODEL`) |
| `material_code` | varchar | 미확정이면 null |
| `quantity` | int | 1 ~ 10,000. 미확정이면 null |
| `finish_codes` | varchar[] | 고객이 고른 것 (필수 후공정은 계산 때 서버가 추가) |
| `layer_height_mm` | numeric | 생략 시 장비 기본값 |
| `requested_material_text` | text | 마스터에 없는 재질 요청 원문 |
| `requested_finish_text` | text | 마스터에 없는 후공정 요청 원문 |
| `draft_options` | jsonb | 재주문·AI 제안으로 미리 채운 값 (참고용) |
| `added_at` | timestamptz | |
| `removed_at` | timestamptz | `DRAFT`에서 뺌 (soft) |

#### `ai_call_logs` — AI 호출 로그

사양서 해석(`INTERPRET`)·사양서 전사(`SPEC_READ`)·자연어 3D 해석(`NL3D_INTERPRET`)·통계 질문(`STATS_ASK`)·임베딩 호출을 기록한다. 임베딩은 백필·매일 복구 호출만 남긴다(분석 후처리·미리보기·견적 경로는 남기지 않음). DFM 설명(`DFM_EXPLAIN`)은 모델에 보낸 품목마다 1행: 견적 FK, attempt_no=1, input_text = 가린 입력, result = `{ quoteRevisionItemId, requestId, snapshotHash, outcome, applied, explanations }`, 실패면 error = 실패 코드(4.12).

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `kind` | ai_call_kind | `INTERPRET` `SPEC_READ` `DFM_EXPLAIN` `EMBED` `NL3D_INTERPRET` `STATS_ASK`. `STATS_ASK`는 197 자연어 통계 조회로 견적 FK는 null, input_text = 가린 질문, result = `{ sql, rowCount, truncated }` 또는 `{ sql: null, unsupportedReason }`. `SPEC_READ`는 사양서 쪽 이미지 전사(F1-04): `input_file_id` = 사양서, `result` = `{ pages: [{ page, text }] }`(가린 글. 2차 QA 41 전 행에는 쓰지 않는 `dimensions`가 남아 있을 수 있다). 성공 행을 같은 사양서의 다음 해석에서 재사용. 사양서 전용 파싱(2차 QA 39)도 같은 `SPEC_READ`에 `prompt_version = spec-parse-v1`, `model = rules`로 남긴다: input_text = 가린 사양서 글, result = 파싱 결과(`status`·`rows`·`requestedDueDate`·`unmatched`). 전사 재사용은 `prompt_version`이 `spec-ocr`로 시작하는 행만 읽는다. `NL3D_INTERPRET`는 177·227 자연어 3D 해석·안전 검사로 견적 FK는 null, result에는 interpretationId·category·outcome, 원출력은 null. 선검사는 attempt_no=0, Qwen 호출은 1·2 |
| `quote_id` | uuid FK → quotes | 견적 관련 호출이면. `EMBED`·`NL3D_INTERPRET`·`STATS_ASK`는 null |
| `mesh_analysis_id` | uuid FK → mesh_analyses | `EMBED` 대상 (분석 결과) |
| `print_history_id` | uuid FK → print_history | `EMBED` 대상 (이력 백필·매일 복구) |
| `embedding_version` | varchar | `EMBED`일 때 요청한(활성) 버전. 실패 행에도 기록 |
| `round` | int | `INTERPRET` 되물음 회차 |
| `attempt_no` | int | 같은 회차 안의 호출 순번 (스키마 실패 재시도) |
| `input_file_id` | uuid FK → uploaded_files | 모델에 실제로 넘긴 사양서 파일 (P1). 백업 경로로 글만 해석했으면 null |
| `input_text` | text | 개인정보 마스킹 후 |
| `raw_output` | text | 모델 원출력, 개인정보 마스킹 후 (JSON이 아니어도 저장) |
| `result` | jsonb | 검증 통과한 결과, 개인정보 마스킹 후 |
| `schema_valid` | bool | |
| `model` | varchar | |
| `prompt_version` | varchar | |
| `latency_ms` | int | |
| `error` | varchar | 실패 시 |
| `created_at` | timestamptz | |

#### `quote_revisions` — 견적서 리비전

견적서 전체의 스냅샷. 한 번 저장하면 수정하지 않는다.

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `quote_id` | uuid FK → quotes | |
| `revision_no` | int | |
| `pricing_policy_id` | uuid FK → pricing_policies | 적용한 정책 버전 |
| `machine_profile_code` | varchar | 계산에 쓴 장비 |
| `embedding_version` | varchar | RAG에 쓴 임베딩 버전 (재현용) |
| `created_by_type` | revision_created_by_type | `CUSTOMER` `OPERATOR` |
| `created_by` | uuid FK → users | |
| `change_reason` | text | 운영자 단가 조정 사유 |
| `requested_due_date` | date | 평가 당시 희망 납기 |
| `items_total_krw` | bigint | 품목 합계의 합 (공급가) |
| `total_krw` | bigint | 견적서 합계 (공급가) = `items_total_krw`를 100원 단위로 1번 반올림. 주문이 그대로 복사 |
| `vat_rate` | numeric | 계산에 쓴 부가세율 |
| `vat_krw` | bigint | 원(`total_krw` × `vat_rate`). 청구 금액 = `total_krw + vat_krw` |
| `currency` | varchar | |
| `lead_time_business_days` | int | 품목 중 최대 |
| `dfm_verdict` | dfm_verdict | 품목 중 최악 `PASS` `WARN` `FAIL` |
| `created_at` | timestamptz | |

#### `quote_revision_items` — 리비전 품목

리비전마다 그때의 품목을 1행씩 복사해 계산한 결과. 구매하면 주문 품목으로 복사된다.

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `quote_revision_id` | uuid FK → quote_revisions | |
| `quote_id` | uuid | `quotes`로 가는 직접 FK는 없다. (`quote_id`, `quote_item_id`) → `quote_items` 복합 FK용 |
| `quote_item_id` | uuid FK → quote_items | 작업 중 품목 |
| `item_no` | int | 품목 번호 (`quote_items.item_no` 복사) |
| `file_id` | uuid FK → uploaded_files | |
| `calc_status` | calc_status | `COMPUTED` `NOT_COMPUTED` (형상·엔진 계산 여부) |
| `pricing_source` | pricing_source | `ENGINE` `MANUAL` 또는 null (가격 출처) |
| `mesh_analysis_id` | uuid FK → mesh_analyses | 그 파일의 가장 최근 계산 가능한 결과. 없거나, 엔진 계산을 하지 않은 품목이면 결과가 있어도 null |
| `output_mesh_analysis_id` | uuid FK → mesh_analyses | 출력 파일을 정하는 결과 = 견적에 쓴 결과. 계산 가능한 결과가 있으면 그것(계산한 품목이면 `mesh_analysis_id`와 같음), 없으면 현재 버전 최근 `SUCCEEDED`(수리 실패·측정 미완료) |
| `material_code` | varchar | 옵션 미확정 시 null |
| `requested_material_text` | text | 마스터에 없는 재질 요청 원문 |
| `requested_finish_text` | text | 마스터에 없는 후공정 요청 원문 |
| `quantity` | int | 1 ~ 10,000. 옵션 미확정 시 null |
| `finish_codes` | varchar[] | 필수 후공정은 서버가 항상 포함 |
| `layer_height_mm` | numeric | |
| `orientation` | orientation | 출력 방향 `ORIGINAL` `X_UP` `Y_UP` |
| `material_cost_krw` | int | 보정 후 개당 재료비. `NOT_COMPUTED`면 null |
| `machine_cost_krw` | int | 보정 후 개당 장비비 |
| `finish_cost_krw` | int | 개당 후공정비 (`PER_SURFACE` 합) |
| `line_fixed_cost_krw` | int | 품목당 1회 후공정비 (`PER_ITEM` 합, 수량 무관) |
| `rag_time_factor` | numeric | 장비비에만 적용 |
| `rag_material_factor` | numeric | 재료비에만 적용 |
| `cost_krw` | int | 보정 후 개당 원가 |
| `margin_rate` | numeric | |
| `margin_krw` | int | |
| `unit_price_krw` | int | 할인 전 개당 단가 (`MANUAL`이면 최종 단가) |
| `quantity_discount_rate` | numeric | `MANUAL`이면 1.0 |
| `line_total_krw` | bigint | 품목 합계 (공급가) = 원(단가 × 수량 × 할인율) + 품목당 후공정비 |
| `lead_time_business_days` | int | |
| `dfm_verdict` | dfm_verdict | `PASS` `WARN` `FAIL` |
| `breakdown` | jsonb | 계산 중간값 전체 (`MANUAL`이면 조정 전 엔진 값 포함) |

**제약**
- (`quote_id`, `quote_item_id`) → `quote_items` 복합 FK

#### `dfm_results` — DFM 판정

리비전 품목의 규칙별 판정.

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `quote_revision_item_id` | uuid FK → quote_revision_items | |
| `rule_code` | dfm_rule_code | `BUILD_VOLUME` `MESH_ERROR` `MIN_WALL` `MIN_FEATURE` `OVERHANG` `ENCLOSED_CAVITY` |
| `verdict` | dfm_verdict | `PASS` `WARN` `FAIL` |
| `ack_required` | bool NOT NULL default true | WARN일 때 주문 동의 대상인지. 뺀 핀이 없는 미측정 MIN_FEATURE 안내만 false. 기존 행은 true (`0026`, 결정 DFM-11) |
| `measured_value` | numeric | |
| `threshold` | numeric | |
| `explanation` | text | 고객용 설명 |
| `explanation_source` | explanation_source | `DEFAULT` `AI` |
| `explanation_model` | varchar | |
| `explanation_prompt_version` | varchar | |

#### `rag_matches` — RAG 보정 근거

리비전 품목마다 비교한 유사 출력 이력.

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `quote_revision_item_id` | uuid FK → quote_revision_items | |
| `print_history_id` | uuid FK → print_history | |
| `rank` | int | |
| `similarity` | numeric | |
| `time_ratio` | numeric | 실제/예측 출력시간 |
| `material_ratio` | numeric | 실제/예측 재료량 |
| `excluded` | bool | 계수에서 제외: 불량 이력 또는 유사도 0 이하 (운영자 화면에 표시) |

#### `review_tasks` — 검토 건

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `public_id` | varchar UK | |
| `quote_id` | uuid FK → quotes | |
| `quote_revision_id` | uuid FK → quote_revisions | 검토 대상 리비전 |
| `status` | review_task_status | `OPEN` `APPROVED` `ADJUSTED` `REJECTED` |
| `reasons` | jsonb | `[{code, itemNo?}]`. 코드는 4.13. 품목 사유는 `itemNo` 포함. `detail`은 저장하지 않는다 |
| `assignee_id` | uuid FK → users | 미사용 (담당자 지정 없음, 운영자가 목록에서 바로 처리) |
| `resolution_note` | text | 운영자 메모 (승인·조정·반려 시) |
| `rejection_reason` | text | 반려 시 필수 |
| `expected_reply_at` | timestamptz | 정책의 검토 회신 목표 시간으로 계산 |
| `resolved_by` | uuid FK → users | |
| `resolved_at` | timestamptz | |
| `created_at` | timestamptz | |

### 4.2 견적서와 품목 (장바구니)

- 견적서 1장 = 품목 여러 개. 견적 금액은 품목 합계의 합 (합산 견적)
- 같은 파일을 품목 두 개로 담을 수 있다 (옵션 비교)
- `item_no`는 견적 안에서 1부터 발급 순서대로 붙이고, 뺀 번호는 재사용하지 않는다
- 발급 번호는 99까지. 뺀 품목을 포함해 100번째 번호가 필요하면 추가 불가 (`400`)
- → 주문 품목 번호 `ORD-…-NN`(2자리)과 항상 1:1
- 수량은 품목마다 1 ~ 10,000개 (더 많으면 `400`)

**장바구니 = `DRAFT` 견적의 품목 목록**
- 품목 추가·수정·빼기는 `DRAFT`에서만 한다 (`removed_at`으로 soft 삭제)
- [견적 받기]로 확정(`QUOTED`)된 뒤에는 옵션 변경(4.16)으로만 바뀐다
- 구매는 견적서 단위 (`POST /orders { quoteNo, revisionNo }`). 주문 1건 = 견적서 1장, 주문 품목 = 리비전의 품목 스냅샷

**필수 후공정**
- `finishes.required = true`인 후공정(기본 후처리, 서포트 제거)은 고객이 보내지 않아도 서버가 항상 포함해 계산한다
- 정책을 저장할 때 아래를 검증하고, 어기면 저장을 거부한다
  - 모든 활성 재질의 허용 후공정에 필수 후공정이 들어 있음
  - 필수 후공정이 활성임 (비활성화 불가)
  - 활성 재질이 1개 이상

### 4.3 품목 파일·사양서

**품목의 파일 검증** (`POST /quotes`의 `items[]`, `POST /quotes/{quoteNo}/items`)
- 본인 소유·`kind = MODEL`·`status = UPLOADED`인 파일만 받는다
- 파일 행 공유 잠금(id 순) → 견적 행 배타 잠금 순서로 잡고 소유를 확인한다. 가져오기·`complete`와 같은 순서라 교착이 없다
- 단 `POST /quotes`는 품목·사양서 파일 행을 모두 배타 잠금(id 순)으로 잡는다
- 같은 견적에 같은 파일을 여러 품목으로 담는 것은 허용

| 코드 | 언제 |
|---|---|
| `410 FILE_DELETED` | 삭제된 파일 (먼저 확인) |
| `409 FILE_NOT_READY` | `UPLOADING` |
| `422 FILE_INVALID` | `INVALID` |

**사양서**
- 글(P0)과 PDF·이미지(P1) 모두 받는다
- 사양서는 견적서(품목 전체)에 하나
- `spec_file_id` 지정 (`POST /quotes`와 `PATCH /quotes/{quoteNo}` 모두)
  - 파일 행을 배타 잠금으로 잡는다
  - 본인 소유·`kind = SPEC_DOC`·`status = UPLOADED`·삭제되지 않은 파일만
- 사양서 파일은 견적 1건 전용. 다른 견적에 쓰려면 다시 올린다
- 같은 사양서를 두 견적에 동시에 붙이면 하나만 성공하고 다른 쪽은 `400`. 배타 잠금 때문에 unique 위반은 실제로 일어나지 않아 `400`으로 바꾸는 변환은 두지 않았다
- `PATCH`로 바꾸거나 뺀 이전 사양서는 다시 쓸 수 없으므로 같은 트랜잭션에서 `deleted_at`을 기록한다
- 견적에 한 번도 붙지 않은 사양서는 업로드 후 24시간이 지나면 정리 작업이 삭제한다 (5분마다, `deleted_at`)
  - 버린 견적에 붙은 사양서도 "붙은 적 있음"이다
  - 붙이기는 파일 행을 잠그기만 하고 바꾸지 않는다 → 정리는 행을 잠근 뒤 새 문장으로 "붙지 않음"을 다시 확인한다 (1.6)
- → 견적·3D 파일·사양서의 소유자가 항상 같다

### 4.4 AI 해석

- AI 해석은 제안만 하고, 옵션 확정은 고객이 한다
- 제안은 품목별(수량·재질·후공정 — 파일 이름·치수로 어느 품목인지 가리킴)과 견적 공통(납기)으로 나뉘고, 고객이 품목에 반영한다
- 되물음 횟수는 `INTERPRET` 로그의 `round`로 센다
- `needs_review = true`가 되는 경우 (`shouldReviewIntake`, 한 번 켜지면 유지)
  - 회차와 상관없이: AI가 주의 키워드를 찾음, 붙은 사양서를 읽지 못함, 사양서 치수가 올린 파일 크기와 다름
  - 회차 상한(`ai_clarification_max_rounds`, 기본 2회)에 이른 마지막 회차가 미해결 (`missing`·`conflicts`·`questions`·`unboundCandidates`·`manualInputRequired`·`stale` 중 하나라도 있음)
- 실패한 회차: 스키마 검증 실패나 AI 호출 오류(시간 초과·서버 장애)가 1회 재시도까지 실패한 회차. 회차로 세고, 그 회차는 수동 입력을 유도한다. 실패한 회차 수는 따로 세지 않는다

**저장 순서**
1. 호출 전 짧은 트랜잭션: 견적 행을 잠그고 `IN_PROGRESS` 로그(다음 `round`)로 회차를 미리 잡는다. 20분 안의 `IN_PROGRESS`가 있으면 `409 INTERPRET_IN_PROGRESS`, 그보다 오래된 것은 포기로 닫는다
2. AI 호출은 잠금 밖에서 한다
3. 로그·`needs_review` 저장은 짧은 트랜잭션에서 한다: 계정(또는 세션)·소유를 재확인하고, 견적 행을 잠근 뒤 자기 예약이 아직 `IN_PROGRESS`인지만 확인한다. 아니면(포기로 닫힘) 결과를 버린다

- → 탈퇴·가져오기를 오래 막지 않고, 탈퇴 뒤 원문 로그가 새로 저장되지 않는다

**AI 호출 로그**
- `ai_call_logs` 하나에 사양서 해석(`INTERPRET`)·사양서 전사(`SPEC_READ`)와 임베딩(`EMBED`, 백필·매일 복구만)을 기록한다(자연어 3D·통계 질문도 같은 표). DFM 설명(`DFM_EXPLAIN`)도 같은 표 (4.12)
- 같은 회차의 재시도는 `attempt_no`로 구분한다
- 입력·원출력은 저장 전에 개인정보를 마스킹한다 (1장 공통 규칙)

### 4.5 견적 버리기

- 고객은 `DRAFT`·`QUOTED`·`EXPIRED`·`REJECTED` 견적을 버릴 수 있다 → `deleted_at` 기록 (soft delete, 상태를 추가하지 않음, S15P31D110-380). 리비전·품목·검토 기록은 남긴다
- 버린 견적은 목록·상한 계산에서 빠지고, 번호는 재사용하지 않는다
- 그 견적 전용 사양서는 같은 트랜잭션에서 삭제 처리한다
- `IN_REVIEW` 견적은 철회할 수 없고 결과를 기다린다 (검토 큐로 갈 때 이미 로그인한 회원). `ACCEPTED`(주문함)도 버릴 수 없다

### 4.6 개수 상한·호출 제한

| 대상 | 상한 |
|---|---|
| 비회원 세션당 파일 | 20개 |
| 진행 중 `DRAFT` (버리지 않은 것) | 회원 계정당 50개, 비회원 세션당 20개 |
| 견적당 품목 | 99개 |
| 회원 계정당 저장한 배송지 | 10개 (5.14) |
| 견적 생성 (하루, 만들어진 견적만·버린 견적 포함) | 회원 계정당 100건, 비회원 세션·IP당 50건 (IP는 해시, 견적을 만드는 트랜잭션 안에서 센다) |
| AI 해석·가입·로그인 | IP·계정 기준 호출 제한 |

**비회원 파일 수 세기**
- 삭제되지 않은 파일은 업로드 중(`UPLOADING`)까지 모두 센다. 업로드 URL을 받는 순간 자리를 차지하고, 1시간 정리·삭제 때 풀린다
- 크기·형식으로 거절된 파일은 바로 삭제 처리되므로 자동으로 빠진다
- 파싱 실패 `INVALID`는 원본이 남으므로 센다
- 넘으면 `429` (`details.reason: GUEST_FILE_LIMIT`)와 함께 로그인을 안내한다 → 로그인 후 가져오면 회원 기준으로 계속 업로드

**상한 검사** (동시 요청으로 상한을 넘지 못하게)
- 상한을 검사하는 생성 요청(비회원 업로드 URL 발급·견적 생성·재주문)은 주체 행(사용자·비회원 세션)을 공유 대신 배타 잠금(`FOR UPDATE`)으로 잡고 센 뒤 만든다. 3D 작업 접수도 진행 중 1건을 세려고 `users` 행을 `FOR UPDATE`로 잡는다
- 회원 업로드 URL 발급은 파일 상한이 없어 공유 잠금
- 품목 추가는 견적 행을 배타 잠금으로 잡고, 다음 번호(= 발급된 최대 `item_no` + 1)가 99 이하인지 확인한다
- 가져오기는 회원의 진행 중 `DRAFT` 상한을 검사하지 않는다. 옮긴 뒤 상한을 넘으면 새 견적 생성만 막힌다

### 4.7 리비전

- 리비전 = 견적서 전체의 스냅샷. 리비전마다 그때의 모든 품목을 `quote_revision_items`로 복사해 계산한다 (품목마다 1행)
- 리비전은 [견적 받기], 고객 옵션 변경, 운영자 조정 때 생긴다
- `DRAFT` 견적은 리비전 0개
- 한 번 저장하면 수정하지 않는다. 예외 (판정·측정값·가격은 그대로)
  - 커밋 후 비동기로 채울 `dfm_results`의 AI 설명 필드 (4.12)
  - 탈퇴·비회원 정리 때 비우는 고객 원문 필드
- 가격 출처: `calc_status`는 형상·엔진 계산을 했는지, `pricing_source`는 가격이 어디서 왔는지(`ENGINE` / `MANUAL`)를 나타낸다. 둘 다 품목 단위
- 가격 규칙: 견적 받기 전(`DRAFT`)에는 항상 최신 단가. 확정(`QUOTED`) 후에는 14일간 가격 보장 (정책 스냅샷은 리비전 생성 시)

### 4.8 분석 상태에 따른 처리

**분석이 대기·처리 중이고 계산 가능한 결과가 아직 없는 품목이 하나라도 있음**
- 견적 받기·옵션 변경·검토 조정은 `409 QUOTE_NOT_READY` (`details.itemNos`)
- 미리보기는 409를 내지 않고 그 품목을 빼고 나머지를 계산한다. 그 품목은 `ANALYSIS_FAILED`로도 세지 않는다
- 수동 단가로 확정된 견적을 재분석하는 중이어도 같다
- 화면은 그 품목의 분석 진행을 표시한다

**분석이 끝났는데 계산 가능한 결과가 없는 품목** (작업 실패·기한 초과·수리 실패·측정 미완료)
- 미리보기는 그 품목을 계산하지 않고 `calcStatus = NOT_COMPUTED`, 견적 전체 `reviewRequired = true`를 반환한다
- 이런 품목이 있는 상태에서 옵션을 바꾸면 새 리비전은 `IN_REVIEW` (사유 `ANALYSIS_FAILED` + `itemNo`)
- 판단 기준은 `calc_status`가 아니라 계산 가능한 결과가 있는지다
- 파일이 `INVALID`(파싱 실패)면 미리보기도 `422 FILE_INVALID`

### 4.9 계산 없이 저장되는 리비전 품목 (`calc_status = NOT_COMPUTED`)

- 이런 경우에 생긴다: 계산 가능한 분석 결과가 없거나, 재질·수량이 미확정이거나, 마스터에 없는 재질을 요청한 상태에서 고객이 검토를 요청함
- 측정값·옵션·가격 컬럼이 비어 있을 수 있다
- 운영자가 수동 가격을 확정하기 전에는 그 품목의 `line_total_krw`는 null이다. 4.15에 따라 `NOT_COMPUTED` + `MANUAL`로 가격을 확정하면 해당 가격을 저장하고 조회에 표시한다. `calc_status`는 형상·엔진 계산 여부이므로 그대로 유지한다
- 리비전의 `items_total_krw`·`total_krw`는 가격이 있는 품목만 더한 값이다. 실제 가격이 없는 품목이 있을 때만 "일부 품목 가격 미정"을 표시한다
- 그래도 판정된 DFM 항목(예: 수리 실패 `MESH_ERROR = FAIL`)은 `dfm_results`에 저장하고 고객에게 보여 준다

### 4.10 출력 파일 결정

리비전 품목을 만들 때 `mesh_analysis_id`와 `output_mesh_analysis_id`를 같은 트랜잭션에서 한 번에 정한다.

- 계산 가능한 결과가 있으면 그 결과. 계산한 품목은 `output_mesh_analysis_id = mesh_analysis_id` → 가격을 계산한 형상과 출력하는 형상이 항상 같다 (옵션 미정 등으로 계산하지 않은 품목은 `mesh_analysis_id`만 null)
- 없을 때만 그 파일의 현재 분석기 버전 가장 최근 `SUCCEEDED` 결과(수리 실패, 국소 벽 두께 미측정·미세 피처 측정 실패)를 쓴다 → 계산은 못 했어도 출력은 그 결과의 mm 출력용 파일(INCH 변환·수리본)로 나간다. 운영자가 검토에서 그 형상을 보고 단가를 정한다
- 그것도 없으면 null (원본 출력, `MM` 파일만)
- 구매 시 주문 품목으로 복사한다

### 4.11 금액 계산

공식 전체는 [계산 공식](./pricing-formula.md). 단계마다 원 단위로 반올림(0.5 이상 올림)하고, 다음 단계는 저장된 정수로 계산한다 → 공급가는 견적·주문·PDF·결제 확인에서 항상 같다.

1. **개당 원가** (품목마다)
   - 재료비·장비비: 보정계수까지 곱한 뒤 원 단위 반올림 (보정 전 값은 `breakdown`)
   - 개당 후공정비(`PER_SURFACE`: 서포트 제거·연마·도색·코팅): 후공정마다 원 단위 반올림해 합산
   - 개당 원가 = 세 값의 합
   - 품목당 후공정비(`PER_ITEM`: 기본 후처리 2,000원)는 개당 계산에 넣지 않고 따로 둔다
2. **단가** — 마진 = 원(개당 원가 × 마진율). 할인 전 개당 단가 = 개당 원가 + 마진
3. **품목 합계** (공급가) = 원(개당 단가 × 수량 × 수량 할인율) + 품목당 후공정비 → `line_total_krw`. 품목당 후공정비에는 마진·할인을 적용하지 않는다
4. **견적서 합계**
   - 공급가: 품목 합계의 합(`items_total_krw`)을 100원 단위로 1번 반올림 → `total_krw`
   - 부가세: 원(`total_krw` × `ACTIVE` 정책의 `vat_rate`) → `vat_krw`
   - 청구 금액 = `total_krw` + `vat_krw`
   - 주문은 리비전의 이 세 값을 그대로 복사하고 다시 계산하지 않는다
5. **판단 기준**: `HIGH_AMOUNT`(300만 원)는 4번 `total_krw`(공급가), 최소 주문 금액(2만 2천 원)은 `total_krw` + `vat_krw`(부가세 포함, 4차 QA 7번 · S15P31D110-393)
6. **견적서 표시**: 품목별 품목 합계(공급가), 견적서 합계(공급가) / 부가세 / 합계(= 청구 금액). 계산에 쓴 `vat_rate`는 리비전의 정책 스냅샷에서 읽는다

**마진 노출**
- 고객 견적서에 마진을 보여 주지 않는다
- 항목별 내역(재료비·장비비·후공정비·마진)은 운영자 화면 기준이다. 품목마다 `cost_krw`, `margin_rate`, `margin_krw`를 저장한다
- 고객 응답·PDF: 품목별 `unitPrice`·`quantityDiscountRate`·`lineFixedCost`·`lineTotal`과 견적서 합계(공급가 / 부가세 / 합계)만
- 고객에게서 빼는 것: 재료비·장비비·후공정비·원가·마진·RAG 계수 (원가 항목을 보여 주면 마진이 역산되므로 함께 숨김)
- 운영자·관리자 응답에는 전부 포함한다

**최소 주문 금액**
- 부가세 포함 합계가 2만 2천 원 미만이어도 견적 받기(`QUOTED`)는 된다. 고객이 품목을 더 담아 옵션을 바꿀 수 있다
- 미리보기·견적 상세 응답에 `minimumOrderMet: false`와 부족 금액 `shortfallKrw`(부가세 포함 기준)를 보여 준다
- 구매(`POST /orders`)는 `409 MINIMUM_ORDER_NOT_MET` (`details.total`·`details.totalWithVat`·`details.shortfallKrw`)

### 4.12 DFM

- DFM은 재질이 정해진 뒤(미리보기·견적 받기·조정)에만 판정한다

**출력 방향** (`BUILD_VOLUME`)
- 워커가 축 정렬 6방향별 bbox와 오버행 비율을 `orientations`에 저장한다
- 백엔드가 장비 빌드 크기와 비교한다. 원본 방향이 우선
- 회전해야만 들어가면 WARN. 들어가는 방향 중 Z가 가장 낮은 방향으로 출력시간을 계산한다
- 이번 DFM 연동의 동률 규칙: Z가 같으면 `ORIGINAL → X_UP → Y_UP`, 같은 축은 측정 코드 `ORIGINAL → ROT_X_180 → ROT_X_90 → ROT_X_270 → ROT_Y_90 → ROT_Y_270` 순서. 오버행 최소화로 방향을 재선택하지 않는다.
- 선택한 실제 측정 코드의 오버행 비율을 `OVERHANG` 판정과 서포트 제거비에 같이 사용한다. `mesh_analyses.overhang_ratio`는 원본 값으로 유지한다. 기존 계산 엔진의 방향 측정 없는 호출에만 원본 비율을 사용하는 호환 동작을 둔다.
- bbox는 원본 3축의 순열로 전달하며 회전 재측정 오차를 넣지 않는다. 불일치는 DFM 미완료·`ANALYSIS_FAILED` 검토 근거로 처리한다. 상세 입력 계약은 [API 12.1](./api.md)을 따른다.
- `mesh_analyses`의 bbox 3축·오버행·벽 두께 P01·미세 피처와 `dfm_results`의 측정값·기준값은 precision·scale 제한 없는 `numeric`으로 저장한다(`0009`). JSON과 numeric 저장 간 반올림 차이를 만들지 않는다.
  - `0009`는 타입만 넓힌다. 그 전에 이미 반올림돼 저장된 값은 복원되지 않는다 (새 분석 결과로만 정확한 값이 생긴다)
- 6방향은 후보 방향일 뿐 모든 회전을 검사한 것이 아니다
- 6방향 모두 안 들어가면 "출력 불가"로 단정하지 않고 `BUILD_VOLUME = FAIL`로 검토 큐에 보내 운영자가 최종 판단한다

**벽 두께** (`MIN_WALL`)
- 측정 상태 v1·상태 없는 행: 두께 분포 하위 1% 값(`wall_thickness_p01_mm`)을 쓴다
- 측정 상태 v2: `min(P01, 인정 국소 최솟값 wall_local_min_mm)`으로 판정한다. P01이 작은 얇은 구간을 가리는 것을 막는다 (S15P31D110-108·208)
  - 국소 측정이 `NOT_RUN`·`FAILED`면 P01로 완료 판정을 대신하지 않는다 → `ANALYSIS_FAILED`. P01이 FAIL이면 그 FAIL은 남긴다 (`DFM_FAIL`도)
  - 인정값 판정이 PASS인데 제외 관측(마주 보지 않는 면까지의 짧은 거리)을 넣어 다시 판정하면 더 나쁜 경우: `MIN_WALL`을 동의 없는 안내로 바꾼다(`verdict` WARN, `ack_required` false, 측정값·기준은 그대로, 고객 화면 '안내'). 검토 사유는 붙이지 않는다 (2026-11-20, [AI 문서](./ai/min-wall-excluded-notice.md)). 그 전에는 판정을 두고 `MIN_WALL_UNCERTAIN`으로 관리자가 확인했다
- FAIL = 전역 `DFM.min_wall_fail_mm`(0.4mm) 미만
- WARN = 선택한 재질의 `materials.min_wall_mm` 미만 (스탠다드 0.6, Tough·Durable·High Temp 0.8, Flexible 1.0)
- `dfm_results.threshold`에는 FAIL이면 0.4, 아니면 그 재질의 WARN 기준(`min_wall_mm`)을 기록한다

**DFM 설명**
- 견적 받기 트랜잭션 안에서는 AI를 부르지 않는다
- 규칙 기반 기본 문구(`DEFAULT`)로 저장해 확정을 끝낸다
- 커밋된 뒤 품목마다 WARN·FAIL 판정만 AI에 보내 고객 언어 설명을 받는다(`DFM_EXPLAIN_ENABLE_MODEL=1`일 때, 견적 받기·옵션 변경·운영자 조정 리비전). 모두 PASS면 부르지 않는다
- 받은 설명은 그 행이 아직 `DEFAULT`이고 문구가 보낸 기본 문구 그대로일 때만 `explanation`·`explanation_source = AI`·모델·프롬프트 버전으로 바꾼다. 리비전 행은 새로 만들지 않으므로 고객이 옵션을 바꾸면 새 리비전이 따로 설명을 받는다
- 하나라도 바꾸면 같은 트랜잭션에서 `pg_notify('quote_events', quoteNo)` → 보고 있는 견적 화면이 다시 읽는다(7.5). 응답에는 `explanationSource`로 나간다
- 서버마다 한 번에 1개씩 차례로 부른다 → 공용 AI 대기열(동시 4) 중 최대 1자리만 써서 주문 해석·자연어 3D를 밀어내지 않는다. 밀린 설명이 50개를 넘으면 새 품목은 부르지 않는다(기본 문구)
- 실패·시간 초과(자기 차례부터 15초)·꺼짐이면 기본 문구 그대로, 재시도 없음. 서버가 꺼질 때는 기다리지 않고, 진행 중이던 설명과 차례가 안 온 설명은 버린다(기본 문구로 남음). 같은 설명 재사용 키는 없다

### 4.13 검토 사유

- 품목 단위 사유는 `itemNo`를 함께 기록하고, 고객 화면에 검토 대상 품목을 표시한다
- 품목 하나만 걸려도 견적서 전체가 `IN_REVIEW`

| 코드 | 단위 | 조건 |
|---|---|---|
| `DFM_FAIL` | 품목 | DFM 판정에 FAIL 항목 존재 (수리 실패한 메시의 `MESH_ERROR` 포함) |
| `HIGH_AMOUNT` | 견적서 | 견적서 합계 `total_krw`(공급가, 100원 반올림 뒤)가 300만 원 이상. 장바구니 합계 기준 |
| `QUANTITY_LIMIT` | 품목 | 수량 100개 이상 또는 레진 5L 초과 |
| `DUE_DATE_TOO_SHORT` | 견적서 | 희망 납기 < 예상 납기 (품목 중 최대) |
| `UNKNOWN_MATERIAL_OR_FINISH` | 품목 | 마스터에 없는 재질·후공정 요청 |
| `AI_UNRESOLVED` | 견적서 | `needs_review` 켜짐 (4.4: 주의 키워드·사양서 못 읽음·사양서 치수 다름, 또는 회차 상한의 마지막 회차 미해결) |
| `RAG_BOUNDARY` | 품목 | **2026-11-19부터 쓰지 않음**(옛 검토 건에만 남음). 자르기·반올림 전 RAG 보정계수가 0.8 이하 또는 1.5 이상이었다. 지금은 계산 내역 `rag.boundary`로만 남기고 자른 계수로 계산한다 ([계산 공식](./pricing-formula.md) 5번) |
| `RAG_UNAVAILABLE` | 품목 | **2026-11-19부터 쓰지 않음**(옛 검토 건에만 남음). 같은 재질 이력이 있는데 보정을 못 했을 때였다. 지금은 계수 1.0 + 서버 경고 로그 |
| `KEYWORD` | 견적서 | 주의 키워드(의료·식품·인증 등). 견적 받기 때 요청 글·사양서 해석 결과를 검사. 사양서가 붙었는데 해석 결과가 없어도 같은 `KEYWORD` (따로 상세는 없음) |
| `PROHIBITED_KEYWORD` | 견적서 | 금지 키워드(총기·무기 등) → 운영자가 반려 (승인·조정은 `409 PROHIBITED_KEYWORD_REJECT_ONLY`) |
| `ANALYSIS_FAILED` | 품목 | 계산 가능한 형상 분석 결과 없음 (작업 실패·기한 초과·수리 실패·국소 벽 두께 미측정·미세 피처 측정 `FAILED`. 미세 피처 `NOT_RUN`은 사유 없이 WARN) |
| `COMPLEX_MODEL` | 품목 | 측정을 시간·메모리 상한으로 끝까지 못 한 복잡한 모델 (2026-11-19). 분석 작업이 `MODEL_TOO_COMPLEX`·`ANALYZER_MEMORY_LIMIT`로 실패했거나, 결과의 측정 상태 사유가 `_TIME_LIMIT`·`_TIMEOUT`·`_MEMORY_LIMIT`·`_MEMORY_ESTIMATE_LIMIT`·`_DEADLINE_EXCEEDED`로 끝나거나, 온전한 메시에서 자기 교차·내부 빈 공간을 확인하지 못함. 이때는 `ANALYSIS_FAILED`를 넣지 않는다. 판정을 끝낸 품목도 미세 피처 `NOT_RUN`(시간 상한)·핀 분리 포기(`PIN_TIME_LIMIT`·`PIN_CANDIDATE_LIMIT`)면 판정은 두고 이 사유를 더한다 ([AI 복잡한 모델 검토](./ai/complex-model-review.md)) |
| `MIN_WALL_UNCERTAIN` | 품목 | 벽 두께 제외 관측 때문에 `MIN_WALL` 판정이 좋아짐 (4.12 벽 두께). 가격은 계산한다. 2026-11-20부터 새로 만들지 않고 안내로 바꿨다(옛 검토 건 표시용으로 코드는 남김) |
| `MANUAL_PRICE_CHANGE` | 견적서 | 운영자 수동 단가 견적의 옵션 변경 |

**키워드 검사** (`KEYWORD`·`PROHIBITED_KEYWORD`)
- 견적 받기(`DRAFT` → 확정) 때 서버가 정책 설정(REVIEW)의 주의·금지 키워드 목록으로 판정한다 (공백·대소문자를 무시한 부분 일치)
- 대상
  - 고객이 쓴 글: `request_text`·`customer_note`·되물음 답변·품목의 마스터에 없는 재질·후공정 요청 원문
  - 사양서 해석 결과
- AI는 같은 키워드 목록을 입력으로 받아, 글·답변·사양서에서 찾은 것을 `flaggedKeywords`로 돌려준다 (JSON Schema에서 목록 값만 허용)
- 서버는 요청 글·답변과, `input_file_id`가 null이거나 현재 `spec_file_id`와 같은 `INTERPRET` 로그의 입력 글·성공한 결과 JSON 전체를 문자열로 이어 키워드를 부분 일치로 찾는다 (`flaggedKeywords`만 따로 보지 않음)
  - `input_file_id`는 모델에 실제로 넘긴 파일만 기록하므로, 백업 AI로 글만 해석한 회차는 사양서를 확인한 것으로 치지 않는다
  - 회차마다 결과가 달라도 한 번 걸린 키워드는 남는다
- 사양서를 바꾸거나 빼면 이전 사양서에 대한 결과는 판정에서 제외한다
- 사양서 파일이 붙어 있는데 현재 사양서에 대한 성공한 해석 결과가 없으면(해석하지 않았거나, 실패했거나, 해석하는 사이 조건이 바뀌어 결과를 버렸거나(`stale`), 해석 뒤 사양서를 바꿈) 내용을 확인할 수 없으므로 `KEYWORD`로 검토한다 (`{code}`만 저장. "사양서 미확인" 상세는 남지 않는다)
- 회차 상한에 걸려 더 해석할 수 없어도 같다 (안전한 쪽)
- 금지 키워드는 `PROHIBITED_KEYWORD` → 운영자가 반려

### 4.14 검토 처리

- 검토는 항상 특정 리비전을 대상으로 한다
- 한 견적에 열린 검토는 1건
- 운영자 조정 시 새 리비전이 생기고, 검토 건은 그 결과로 닫힌다
- 예상 회신 시각은 정책 설정(`REVIEW.reply_target_business_hours`)과 영업일 달력으로 계산한다
- 검토 중(`IN_REVIEW`)인 견적은 고객이 수정할 수 없고 철회도 없다
- 결과(승인·조정·반려)는 이메일과 화면 알림(`quote_events`, 커밋될 때 전달)으로 전달한다
- 승인·조정 모두 어느 품목의 파일이든 `INVALID`이거나 원본이 삭제됐으면 불가 (`422 FILE_INVALID` / `410 FILE_DELETED`) → 구매할 수 없는 확정 견적을 만들지 않는다. 반려만 가능

### 4.15 운영자 조정

품목마다 옵션·단가를 정하고 리비전 1개를 만든다.

- 리비전은 `created_by_type = OPERATOR`, `change_reason` = 조정 사유. 현재 정책으로 계산하고 희망 납기는 견적 값 그대로
- 검토 사유는 다시 보지 않고 바로 `QUOTED` (운영자가 판단). 유효기간은 승인과 같이 새로 시작
- 옵션을 정한 품목은 요청 원문을 지우고(4.16과 같음) 작업용 품목(`quote_items`)에도 반영한다 → 고객의 다음 미리보기·옵션 변경이 조정된 옵션에서 시작
- 요청 원문이 남은 품목을 옵션 없이 두면 `400` (원문을 말없이 버리지 않음)
- 분석이 대기·처리 중인 품목이 있으면 `409 QUOTE_NOT_READY` (곧 나올 결과를 수동 단가로 덮지 않음)

**계산 가능한 결과가 있는 품목**
- 운영자가 정한 옵션으로 엔진을 다시 실행해 `COMPUTED`로 만들고 DFM도 판정한다
- 단가를 직접 입력하면 그 값으로 덮어쓰고 `pricing_source = MANUAL`
- 출력 방향·납기는 엔진이 정한다. 운영자가 보내면 `400` → 가격을 낸 방향과 출력 방향이 어긋나지 않게
- 조정하지 않은 품목은 현재 옵션으로 다시 계산한다

**계산 가능한 결과가 없는 품목**
- 옵션·단가·예상 납기·출력 방향을 운영자가 모두 입력한다 → `NOT_COMPUTED` + `MANUAL`. 필수 후공정은 서버가 넣는다
- 파일 단위가 `INCH`인데 `output_mesh_analysis_id`가 없거나 그 결과에 mm 출력용 파일이 없으면 조정 불가 (`409 UNIT_CONVERSION_REQUIRED`) → 재분석하거나 반려

**`MANUAL` 단가**
- 최종 개당 단가다. 수량 할인 1.0
- `line_total = 단가 × 수량 + 품목당 후공정비(정책의 PER_ITEM 합)`
- 조정 전 엔진 값은 `breakdown`에만 남긴다
- 고객 응답은 엔진 단가와 같은 형식 (`unitPrice`·`lineFixedCost`·`lineTotal`과 견적서 합계·부가세, 공급가·부가세·합계 구분 표기)

### 4.16 옵션 변경

- `QUOTED` 견적의 품목 옵션을 바꾸면 같은 견적의 새 리비전이 생긴다. 이전 리비전은 보존한다
- 요청은 원하는 품목 목록 전체(`items[]`: 기존 품목은 `itemNo`, 새 품목은 `fileId`)를 보낸다. 목록에 없는 기존 품목은 빠진다 (`removed_at`)
- → 품목 추가·빼기도 리비전으로 처리하고 상태를 추가하지 않는다
- 현재 정책으로 재계산하고 검토 조건을 다시 평가한다. 유효기간은 새로 시작한다
- 요청에 `baseRevisionNo` 필수 (오래된 화면에서의 변경 차단)

**다시 평가하는 사유**
- 옵션·가격에 따라 달라지는 사유만: `DFM_FAIL`·`MIN_WALL_UNCERTAIN`(옛 건)·`HIGH_AMOUNT`·`QUANTITY_LIMIT`·`DUE_DATE_TOO_SHORT`·`ANALYSIS_FAILED`·`COMPLEX_MODEL`·`MANUAL_PRICE_CHANGE`
- 옵션 변경은 마스터 재질·후공정만 받으므로, 새 리비전 품목은 `requested_material_text`·`requested_finish_text`를 복사하지 않는다 (`UNKNOWN_MATERIAL_OR_FINISH`는 견적 받기에서만)
- 요청 글에 대한 판정(`AI_UNRESOLVED`·`KEYWORD`·`PROHIBITED_KEYWORD`)과 `needs_review`는 견적 받기(`DRAFT` → 확정) 때만 보고, 옵션 변경에서는 다시 보지 않는다 → 한 번 검토·확정된 견적이 옵션 변경만으로 다시 걸리지 않는다
- 미리보기도 견적 상태에 맞는 목록으로 판정한다 (`DRAFT`면 견적 받기 목록, `QUOTED`면 이 목록)

**그 밖의 규칙**
- 수동 단가 견적: 현재 리비전에 `pricing_source = MANUAL`인 품목이 있으면 옵션 변경은 항상 검토 대상 (`MANUAL_PRICE_CHANGE`)
- 검토가 반려되면 견적은 `REJECTED`로 끝나고 직전 리비전으로 되돌리지 않는다

| 코드 | 언제 |
|---|---|
| `401 LOGIN_REQUIRED` | 비회원인데 결과가 검토 대상. `acceptReview`와 무관하게 먼저 |
| `409 REVIEW_CONFIRMATION_REQUIRED` | 결과가 `IN_REVIEW`인데 요청에 `acceptReview = true`가 없음. 저장하지 않음 |
| `422 FILE_INVALID` / `410 FILE_DELETED` | 어느 품목의 파일이든 `INVALID`이거나 원본이 삭제됨 (`details.itemNo`) |

### 4.17 유효기간

- 견적이 `QUOTED`가 될 때마다(최초 확정·검토 승인·검토 조정·옵션 변경) `expires_at` = 그 시각 + `PRICING.quote_validity_days`(기본 14) × 24시간
  - 일수는 그 시각의 활성 정책 값이다. 검토 승인도 검토 대상 리비전의 정책이 아니라 승인 시각의 활성 정책을 읽는다
- 날짜 단위로 올리거나 자정에 맞추지 않는다 (예: 2026-10-20 14:30 KST 확정 → 2026-11-03 14:30 KST)
- 만료 작업: 기한이 지났거나(`expires_at <= now()`) 기한이 없는 `QUOTED`를 `EXPIRED`로 바꾸는 한 문장, 1시간마다 (서버가 켜지고 1분 뒤 첫 실행). 아래 요청의 만료 판단과 같은 조건
  - 다른 요청이 잠근 견적은 `FOR UPDATE SKIP LOCKED`로 건너뛰고 다음 실행에서 처리한다
  - 만료한 견적마다 화면 신호(`quote_events`, 7.5)를 보낸다. 이메일은 보내지 않는다
- 모든 요청이 `expires_at`을 직접 확인한다 → 아직 만료 작업이 돌지 않았어도 만료된 견적의 미리보기·옵션 변경·구매를 막는다
  - 상태가 `EXPIRED`이거나, `QUOTED`인데 기한이 지났으면 다른 상태 검사보다 먼저 `410 QUOTE_EXPIRED`
  - `IN_REVIEW`·`ACCEPTED` 등 다른 상태에서는 `expires_at`을 보지 않는다
- 만료된 견적은 현재 정책으로 새 견적을 받는다

## 5. 회원·인증

고객·운영자·관리자 계정과 로그인·토큰. 계정을 잠그지 않고, 실패가 쌓이면 시도를 늦춘다.

### 5.1 테이블

#### `users` — 회원

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `public_id` | varchar UK | JWT `sub`에 담는 값 (내부 `id`는 담지 않음) |
| `email` | varchar UK | 정규화해서 저장 (5.2) |
| `password_hash` | varchar | 초대 수락 전 null |
| `name` | varchar | |
| `phone` | varchar | |
| `role` | user_role | `CUSTOMER` `OPERATOR` `ADMIN` |
| `status` | user_status | `INVITED` `ACTIVE` `DISABLED` |
| `token_version` | int | 역할·상태·비밀번호 변경, 탈퇴 때 +1 |
| `created_at` | timestamptz | |
| `deleted_at` | timestamptz | 탈퇴 시각. 탈퇴 시 개인정보 익명화 |

**이메일 검색 인덱스**: `users_email_prefix_idx`는 `email varchar_pattern_ops`의 비고유 B-tree 인덱스다. 직원용 주문 목록의 이메일 접두어 검색에 사용하며 `0006_email_prefix_index` 마이그레이션으로 추가한다. 기존 `email` UNIQUE 제약은 유지하고 고객 이름으로 검색하거나 주문에 이메일을 복제하지 않는다.

#### `user_consents` — 약관 동의 기록

가입 때 동의한 필수 약관(5.13). 회원 1명당 종류별 1행으로 시작하고, 약관이 바뀌어 다시 동의받으면 행을 더한다(이력).

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK → users | 인덱스 `user_consents_user_idx` |
| `kind` | consent_kind | `TERMS_OF_SERVICE` `PRIVACY_POLICY` |
| `version` | varchar(40) | 동의 당시 서버의 약관 버전 (`CONSENT_VERSIONS`) |
| `agreed_at` | timestamptz | 동의 시각 = 가입 시각 |

#### `user_addresses` — 저장한 배송지

회원이 미리 저장해 두고 주문할 때 골라 쓰는 배송지(5.14). 회원당 10개까지. 주문은 값을 복사해 가므로(`orders`의 받는 분·배송지 칸) 이 표를 참조하는 FK는 없다.

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `public_id` | varchar(24) UK | API의 `addressId` (`adr_…`) |
| `user_id` | uuid FK → users | 인덱스 `user_addresses_user_idx` |
| `label` | varchar(30) | 배송지 이름(집·회사). 선택 |
| `recipient_name` | varchar(50) | 받는 분 |
| `recipient_phone` | varchar(20) | 받는 분 연락처 (숫자만, `orders.recipient_phone`과 같음) |
| `postal_code` | varchar(5) | 우편번호 |
| `address1` | varchar(200) | 기본 주소 |
| `address2` | varchar(200) | 상세 주소 (필수) |
| `note` | varchar(200) | 배송 요청. 선택 |
| `is_default` | boolean | 기본 배송지. 회원당 하나 |
| `created_at` | timestamptz | |
| `updated_at` | timestamptz | |

> 부분 UNIQUE `user_addresses_default_uq`: `(user_id)` where `is_default` → 회원당 기본 배송지는 하나 (마이그레이션 0032)

#### `refresh_families` — 로그인 묶음

로그인 1번 = 묶음 1개. 같은 로그인에서 이어진 refresh 토큰을 묶는다.

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK → users | |
| `remember_me` | boolean | 로그인 유지. true면 refresh 쿠키 14일 영속·서버 만료 갱신 + 14일, false(기본)면 세션 쿠키·서버 만료 `created_at` + 1일 고정. 교체 때 같은 종류 유지. 가입 직후는 true, 칸이 생기기 전 묶음은 마이그레이션 0024에서 true |
| `created_at` | timestamptz | |
| `revoked_at` | timestamptz | 묶음 폐기 시각 (로그아웃·탈취 감지·버전 불일치·사용자 전체 폐기) |

#### `refresh_tokens` — refresh 토큰

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK → users | |
| `family_id` | uuid FK → refresh_families | 같은 로그인에서 이어진 토큰 묶음 |
| `token_version` | int | 발급 시점의 사용자 `token_version` |
| `token_hash` | char UK | |
| `expires_at` | timestamptz | 발급 + 14일 (`remember_me`) 또는 묶음 `created_at` + 1일 |
| `used_at` | timestamptz | 교체에 쓰인 시각 |
| `grace_used_at` | timestamptz | 30초 유예 재사용을 쓴 시각 (토큰당 1번) |
| `revoked_at` | timestamptz | |

#### `user_tokens` — 초대·재설정 토큰

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK → users | |
| `purpose` | user_token_purpose | `INVITE` `PASSWORD_RESET` |
| `token_hash` | char UK | |
| `expires_at` | timestamptz | |
| `created_at` | timestamptz | 재설정 메일 시간당 횟수를 셀 때 씀 |
| `used_at` | timestamptz | |
| `revoked_at` | timestamptz | |

#### `login_attempts` — 로그인 실패 카운터

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `subject_key` | varchar PK | `EMAIL:{해시}` `IP:{해시}` `EMAIL_IP:{해시}` `DEVICE:{해시}` |
| `failed_count` | int | |
| `window_started_at` | timestamptz | |
| `delay_until` | timestamptz | 이 시각 전 시도는 비밀번호 확인 없이 거부. 이메일 단위는 신뢰 기기 제외 |

#### `rate_limit_counters` — 호출 제한 카운터

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `counter_key` | varchar PK | `{대상}:{주체 해시}`. 예: `GUEST_SESSION:IP:{해시}` |
| `window_started_at` | timestamptz | |
| `count` | int | |

### 5.2 이메일 정규화

- 앞뒤 공백을 지우고 소문자로 바꿔서 저장·조회·해시한다
- 가입·로그인·재설정·초대·실패 제한 키에 모두 적용한다
- 대소문자만 다른 중복 가입과 실패 제한 우회를 막는다

### 5.3 초대·비밀번호 재설정

**초대**
- 운영자는 관리자가 초대한다 (`user_tokens`, `purpose = INVITE`)
- 초대 수락은 `status = INVITED`일 때만. 비밀번호를 설정하면 `ACTIVE`
- 초대가 만료되면 관리자가 재초대한다. 기존 초대 토큰을 폐기하고 새로 발급

**재설정**
- `ACTIVE` 계정만 재설정할 수 있다
- 재설정 요청 응답은 이메일이 있든 없든 같다
- 이메일 단위로 시간당 3번. 넘어도 같은 `202` 응답이고 메일만 보내지 않는다 (`user_tokens.created_at`으로 셈)
  - 같은 이메일로 동시에 와도 넘지 않게 계정 행을 `FOR NO KEY UPDATE`로 잠그고 센다
- 링크는 1시간, 한 번만 쓸 수 있다. 새로 요청하면 그 전 링크를 폐기한다 (마지막 링크만 유효)
- IP 단위로 요청·변경을 합쳐 1시간 10번 (가입과 같게). 넘으면 `429`
- 변경은 초대 수락과 같은 순서로 처리한다: 사용자 잠금 → 토큰 사용 처리 → 비밀번호·`token_version` +1 → 토큰 전부 폐기 (5.9)

**초대·재설정 메일**
- 토큰을 만든 트랜잭션이 커밋된 뒤 바로 보낸다
- 재설정 메일은 발송을 기다리지 않고 `202`로 응답한다 → 발송 시간만큼 계정이 있을 때만 늦어지지 않게. 실패한 발송도 시간당 3번에 센다
- 원문 토큰은 메모리에만 두고 DB에는 해시만 저장한다
- `notifications`·outbox를 쓰지 않는다
- 발송이 실패하면 사용자가 재요청하거나 관리자가 재초대한다

### 5.4 로그인

- 비밀번호는 Node 내장 scrypt(N=2^15, r=8, p=1)로 해시한다. 8~128자

- `ACTIVE`만 로그인할 수 있다
- 아래는 모두 같은 `401 INVALID_CREDENTIALS`이고 실패로 센다. 계정 존재 여부와 상관없다
  - 비밀번호가 틀림
  - 비밀번호는 맞지만 계정이 `ACTIVE`가 아님 (`INVITED`·`DISABLED`·탈퇴)
- 계정이 없어도 같은 시간이 걸리도록 더미 해시와 비교한다

### 5.5 로그인 실패 제한 (`login_attempts`)

**한도** (15분 창): IP 30회 · (이메일, IP) 5회 · 이메일 10회 · 기기 10회
- 한도에 닿는 시도는 비밀번호를 확인하되, 같은 문장에서 거부 시간 30초를 미리 건다 → 동시에 온 다른 시도는 확인 없이 `429`
- 거부 중에 온 시도는 세지 않는다 (실패 수·거부 시간을 늘리지 않음). 단위 행들을 키 순서로 잠가 판단한다
- 거부 시간이 끝난 뒤 첫 시도는 다시 확인한다. 또 실패하면 거부 시간을 두 배씩(최대 5분)
- 성공하면 이 시도가 건 거부 시간도 되돌린다

계정을 잠그지 않는다. 단위별로 실패를 센다.

**IP 단위 · (이메일, IP) 단위**
- 한도를 넘으면 `delay_until`까지 비밀번호를 확인하지 않고 `429 RATE_LIMITED`
- 거부 시간은 점점 늘고 상한은 5분
- 막히는 것은 그 IP뿐

**이메일 단위** (IP를 바꿔 가며 한 계정을 노리는 공격 대비)
- 한도를 넘어도 신뢰 기기에서 온 시도는 막지 않는다
- 신뢰 기기가 아닌 기기만 `delay_until`까지 `429`
- 그래서 공격자가 실패를 쌓아도 평소 쓰던 브라우저의 본인 로그인은 막히지 않는다

**기기 단위** (`DEVICE:`)
- 기기 쿠키도 자기 단위로 실패를 센다
- 훔친 기기 쿠키로 비밀번호를 대입하는 것을 막는다

**신뢰 기기**
- 그 계정으로 로그인에 성공한 브라우저에 주는 기기 쿠키
- httpOnly·Secure·SameSite=Strict, 90일, 계정마다 따로
- 서명 값에 사용자 `public_id`와 `token_version`을 넣는다 → 그 계정의 시도에만 신뢰
- 비밀번호 재설정·비활성화·역할 변경으로 `token_version`이 바뀌면 무효
- 단 비밀번호 재설정을 끝낸 브라우저에는 새 `token_version`으로 기기 쿠키를 다시 준다 → 공격이 이어지는 중에 재설정해도 본인은 그 브라우저로 로그인할 수 있다

**세는 순서**
1. 비밀번호 확인 전에 해당 단위 행들을 upsert로 +1 한다
2. 돌려받은 값으로 한도를 판단한다 → 동시에 여러 요청을 보내 한도를 넘기는 것을 막음
3. 로그인에 성공하면 (이메일, IP)·기기 단위는 초기화하고, 이메일·IP 단위는 올린 1을 되돌린다

### 5.6 호출 제한 (`rate_limit_counters`)

- 모든 호출 제한은 API 인스턴스가 함께 보는 `rate_limit_counters`에 upsert로 원자적으로 센다. 로그인 실패만 `login_attempts`에 센다
- 인스턴스 수만큼 한도가 늘지 않는다
- 가입·초대 수락은 IP 기준으로 제한한다 (가입: IP당 1시간 10회)
- 비밀번호 재설정 요청 제한은 5.3
- 창이 지난 `rate_limit_counters`·`login_attempts` 행은 매일 삭제한다 (서버가 켜지고 1분 뒤 첫 실행, 잠긴 행은 다음 실행에서)
  - 호출 제한: 창 길이가 키마다 달라 가장 긴 창(1일)보다 오래된 행만 지운다. 1일보다 긴 창은 쓰지 않는다
  - 로그인 실패: 15분 창이 지났고 거부 시간도 끝난 행만 지운다 (거부 중인 행을 지우면 거부가 일찍 풀림)
- 인프라가 Redis를 두면 옮길 수 있다

### 5.7 access token과 `token_version`

- 역할·상태·비밀번호가 바뀌거나 탈퇴하면 `token_version` +1
- access token에 `token_version`을 담는다. JWT `sub`는 내부 `id`가 아니라 `public_id`
- 인증 가드가 요청마다 사용자의 `status`·`deleted_at`·`token_version`을 확인한다 (캐시 없이 요청마다 `public_id`로 조회)
- 그래서 비활성·강등·탈퇴가 15분을 기다리지 않고 바로 반영된다

### 5.8 refresh 토큰

- 유효기간 14일, 교체형. 교체할 때 이전 토큰에 `used_at`을 기록한다

**묶음 행으로 순서 보장**
- 로그인할 때 `refresh_families` 행을 만든다 (`remember_me` = 로그인 유지 선택)
- 교체·유예 판단은 묶음 행을 `FOR UPDATE`로 잠그고 `revoked_at`이 없을 때만 진행한다. 폐기됐으면 `401 UNAUTHORIZED`
- 묶음 폐기(로그아웃·탈취 감지·`token_version` 불일치): 그 묶음 행에 `revoked_at`을 기록한 뒤 그 묶음의 토큰을 폐기한다
- 사용자 전체 폐기(비밀번호 재설정·탈퇴·비활성화·역할 변경): 그 사용자의 묶음 행 전체에 기록한다
- 그래서 폐기와 교체가 차례로 처리되고, 폐기하는 동안 동시 교체로 새로 생긴 토큰이 살아남지 않는다
- 잠금 순서: 사용자 → 로그인 묶음. 교체도 회원 행을 먼저 `FOR KEY SHARE`로 잡는다(새 토큰의 회원 FK 확인이 잡는 잠금) → 회원 행을 배타 잠금한 탈퇴와 교착하지 않음

**발급 시점 `token_version`**
- 토큰마다 발급 시점의 `token_version`을 저장한다
- 갱신할 때 사용자의 현재 값과 다르면 그 묶음을 폐기하고 `401 UNAUTHORIZED`
- 그래서 비밀번호 재설정·역할 변경과 동시에 진행된 로그인·갱신이 만든 토큰(폐기 문장 뒤에 들어간 행)도 쓸 수 없다
- 로그인은 비밀번호 해시와 `token_version`을 같은 행 읽기에서 함께 가져와 토큰에 담는다

**이미 쓴 토큰이 다시 올 때**

| 경우 | 처리 |
|---|---|
| 30초 안에 다시 옴, 유예를 아직 안 씀 | 탭 여러 개의 동시 갱신으로 보고 폐기하지 않음. `401 REFRESH_TOKEN_ROTATED`. 브라우저 쿠키는 이미 새 토큰이므로 프론트가 한 번 다시 시도 |
| 유예를 이미 쓴 토큰이 또 옴 | 탈취로 보고 같은 `family_id` 전체 폐기 |
| 30초가 지나 다시 옴 | 탈취로 보고 같은 `family_id` 전체 폐기 |

- 유예는 토큰당 1번 (`grace_used_at`)
- 묶음 전체를 폐기하면, 훔친 토큰으로 먼저 교체한 공격자의 묶음도 이때 끊긴다
- 유예 안에서도 새 토큰은 주지 않는다 → 훔친 토큰으로 30초 안에 새 토큰을 받는 것을 막음
- 그래서 첫 교체 응답이 네트워크에서 유실돼 쿠키가 바뀌지 않았다면, 다시 시도해도 이전 토큰을 보내 결국 묶음이 폐기되고 다시 로그인해야 한다. 드문 경우라 보안을 우선해 감수한다
- 프론트는 탭 사이에서 갱신을 하나만 하도록 맞춘다 (Web Locks 등)

### 5.9 계정 상태·역할 변경

**토큰을 전부 폐기하는 경우**
- 비밀번호 재설정, 탈퇴, `DISABLED`, 역할 변경
- refresh 토큰 전부와 쓰지 않은 `user_tokens` 전부가 무효가 된다
- 단 수락 전(`INVITED`) 계정의 역할만 바꿀 때는 초대 토큰을 유지한다 (초대 메일 링크가 그대로 동작)

**재활성화**
- 관리자가 `DISABLED → ACTIVE`로 바꾼다
- 비밀번호가 없는 초대 계정이었으면 `INVITED`로 돌아가고 재초대한다
- `token_version` +1이므로 비활성화 전 토큰은 계속 무효

**역할 변경 범위**
- `OPERATOR` ↔ `ADMIN` 사이만 바꿀 수 있다
- 고객 계정을 직원으로, 직원 계정을 고객으로 바꿀 수 없다 (`409 ROLE_CHANGE_NOT_ALLOWED`) → 고객의 주문·견적 기록과 직원 권한이 한 계정에 섞이지 않음
- 비활성화는 모든 역할에 가능

**마지막 관리자 보호**
- 관리자는 자기 자신의 역할·상태를 바꿀 수 없다 (`409 LAST_ADMIN`)
- 활성 관리자 수는 따로 세지 않는다. 요청자가 활성 관리자이고 자신은 바꿀 수 없으므로 활성 관리자는 항상 1명 이상 남는다
- 확인 전에 활성 관리자 행 전체를 `FOR NO KEY UPDATE`로 잠근다. FK 검사의 `KEY SHARE`와 부딪히지 않는다
- 그래서 두 관리자가 동시에 서로를 바꿔 0명이 되는 경우도 막는다

### 5.10 쓰기 요청의 계정 재확인

**회원**
- 모든 쓰기 요청(업로드·견적 수정·확정·옵션 변경·가져오기·구매 등)은 업무 트랜잭션 안에서 `users` 행을 공유 잠금으로 잡는다
- 견적 생성·다시 견적(재주문)·3D 작업 접수는 상한·진행 중 1건을 세므로 `users` 행을 처음부터 `FOR UPDATE`로 잡는다
- 배송지 추가·수정·삭제도 상한(10개)과 기본 배송지 하나를 지키려고 `users` 행을 처음부터 `FOR UPDATE`로 잡는다 (5.14)
- 그 안에서 `ACTIVE`·탈퇴 여부·`token_version`을 다시 확인한다. 어긋나면 `401 UNAUTHORIZED`
- 내 정보 수정은 먼저 잠그지 않고, 계정 상태·역할·`token_version`을 조건으로 건 `UPDATE` 한 문장으로 한다 (0행이면 `401`) → 공유 → 배타 승격 교착이 없다
- 탈퇴·비활성화·역할 변경은 같은 행을 배타 잠금으로 잡는다 → 쓰기 요청과 동시에 진행되지 않음
- 탈퇴가 먼저 커밋되면 뒤 요청은 재확인에서 거부된다 → 익명화된 행·비운 자유 입력에 다시 쓰지 못함

**운영자·관리자**
- 검토 처리·주문 상태 변경·결제 확인·정책 저장·재분석 등 모든 쓰기 요청도 업무 트랜잭션 안에서 요청자의 `users` 행을 공유 잠금으로 잡는다
- 그 안에서 `ACTIVE`·역할·`token_version`이 토큰과 같은지 다시 확인한다
- 인증 가드 확인 뒤 업무 트랜잭션 전에 강등·비활성화된 요청은 `401 UNAUTHORIZED`
- 사용자 관리 요청은 활성 관리자 행 전체를 id 순서로 `FOR NO KEY UPDATE`로 잡는 것으로 이 확인을 대신한다. 공유 잠금을 먼저 잡지 않으므로 교착이 없다

### 5.11 탈퇴

1. `users` 행을 배타 잠금(`FOR UPDATE`)으로 잡고 확인한다
2. 잠근 행의 비밀번호 해시로 현재 비밀번호를 다시 확인한다. 틀리면 `401 INVALID_CREDENTIALS`(아래 409보다 먼저). 로그인 실패 제한과 같은 단위로 센다. 잠근 뒤 확인하므로 확인과 잠금 사이에 비밀번호가 바뀌는 틈이 없다
3. 아래 중 하나라도 있으면 거부한다 (`409 ACCOUNT_HAS_ACTIVE_ITEMS`, `details.reason`으로 구분)
   - 끝나지 않은 주문 (출고·취소·반려 전)
   - 환불 대기(`REFUND_REQUESTED`) 주문
   - 검토 중(`IN_REVIEW`) 견적
4. 개인정보를 익명화한다 (`notifications.recipient_email` 포함): 이메일 → `deleted+{public_id}@withdrawn.invalid`(고유·형식 유지, 같은 이메일 재가입 가능. 이 도메인은 가입·초대 이메일 검증에서 거부한다. 거부 전에 같은 주소로 가입한 계정이 있으면 `deleted+{public_id}.{무작위 hex 12자}@withdrawn.invalid`), 이름·전화·비밀번호 해시 → null, `deleted_at`, `token_version` +1. `status`는 그대로 두고 탈퇴 여부는 `deleted_at`으로 본다
5. 보내지 않은 `PENDING`·`SENDING` 알림은 `CANCELLED`. 그 회원 알림의 PDF 저장본(`notification_documents`, 받는 분 이름이 들어 있음)은 모두 지운다
   - 보장 범위: 발송기의 보내기 직전 점유 연장(7.4 보내기 2)보다 먼저 취소된 알림만 보내지 않는다. 이미 그 확인을 지나 보내는 중이던 메일은 탈퇴 뒤에 도착할 수 있고, 메일 서버가 받은 메일은 회수하지 않는다
6. 그 회원 주문의 받는 분·배송지(`recipient_name`·`recipient_phone`·`shipping_postal_code`·`shipping_address1`·`shipping_address2`·`shipping_note`)를 null로 지운다. 동의 기록인 `shipping_privacy_agreed_at`은 남긴다. 탈퇴는 끝난 주문만 있을 때 되므로 이 쓰기는 다른 주문 쓰기와 겹치지 않는다 (S15P31D110-287). 저장해 둔 배송지(`user_addresses`)는 그 회원의 행을 모두 지운다(물리 삭제, 5.14). 배송지 쓰기도 `users` 행을 배타 잠금으로 잡으므로 탈퇴와 겹치지 않고, 탈퇴 뒤에 온 쓰기는 재확인에서 `401`
7. 아래 표대로 고객이 쓴 글과 파일을 정리한다

| 대상 | 처리 |
|---|---|
| 주문되지 않은 견적 | 고객이 쓴 글을 모두 비움: 견적의 `request_text`·`customer_note`, 품목·리비전 품목의 `requested_material_text`·`requested_finish_text`, 그 견적의 `ai_call_logs` 입력·원출력·결과 |
| 회원 소유 파일 중 주문 품목도, 주문된 견적의 현재 사양서(`spec_file_id`)도 아닌 것 | 종류와 상관없이 모두 원본 삭제(`deleted_at`) + `original_name` 비움. 견적에 붙지 않은 파일, 교체돼 빠진 사양서도 포함 |
| 주문에 쓰인 견적 | 사양서·글까지 모두 유지 (주문 기록) |

- 그 주체의 멱등성 키도 삭제한다 (7.3)
- 약관 동의 기록(`user_consents`)은 지우지 않는다 (5.13)
- **미정**: 주문 기록 보관 기간

### 5.12 비회원 세션

로그인하지 않은 고객이 파일을 올리고 견적을 받을 수 있게 하는 임시 세션. 로그인·가입 직후 그 견적(과 연결된 묶음)만 회원 계정으로 가져간다.

#### `guest_sessions` — 비회원 세션

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `token_hash` | char UK | 쿠키 토큰의 해시 |
| `created_at` | timestamptz | |
| `last_seen_at` | timestamptz | |
| `expires_at` | timestamptz | 마지막 활동 + 30일 (활동할 때마다 다시 계산) |
| `claimed_by` | uuid FK → users | 가져간 사용자 (마지막) |
| `closed_at` | timestamptz | 남은 파일·견적이 없어 닫힘 |
| `purged_at` | timestamptz | 만료 30일 뒤 정리를 마침. 다음 정리에서 다시 훑지 않는다 |

**세션 만들기·만료**
- 첫 업로드 전에 프론트가 `POST /guest-session`을 한 번 불러 임시 세션을 만든다. 유효한 세션 쿠키가 있으면 그대로 돌려준다
- 토큰은 httpOnly 쿠키로 전달하고, DB에는 해시만 저장한다
- 업로드 URL 발급은 세션을 만들지 않는다 → 파일 여러 개를 동시에 올려도 세션이 하나
- `POST /guest-session`은 IP 기준 호출 제한
- 세션 만료는 마지막 활동 + 30일 (활동할 때마다 다시 계산, 생성 시점 기준 상한 없음) → 확정한 견적의 유효기간(14일)보다 항상 길다

**소유**
- `uploaded_files`·`quotes`는 회원 또는 비회원 세션 중 정확히 하나가 소유한다 (CHECK 제약)
- 품목의 파일과 견적의 소유자는 항상 같다

**비회원이 할 수 있는 것**
- 파일 업로드, 견적 작성·품목 담기·AI 해석·미리보기·견적 받기·옵션 변경·버리기
- 결과가 검토 대상이면 로그인을 요구한다

**가져오기** (견적 단위, 로그인을 받은 그 견적)
- 로그인·가입 API는 아무것도 옮기지 않는다. 로그인 직후 프론트가 그 견적 번호로 가져오기를 부른다 (공용 PC에서 앞사람이 남긴 다른 견적이 들어오지 않게)
- 만료되지 않은 세션을 `CUSTOMER` 계정으로만 가져온다. 운영자·관리자 계정으로는 불가
- 그 견적과 연결된 묶음 전체를 함께 옮긴다. 행의 주인만 바꾸므로 견적 번호·파일 id·분석·AI 해석 회차·리비전은 그대로
  - 묶음 = 그 견적이 쓰는 파일(품목·뺀 품목·리비전 품목·사양서) → 그 파일들을 쓰는 세션의 다른 견적(버린 견적 포함) → 그 견적들의 파일 … 으로 이어지는 파일↔견적 연결을 끝까지 따라간 것
  - 한 파일을 여러 견적에 담을 수 있으므로, 견적 하나만 옮기면 남은 견적이 회원 파일을 가리키게 된다 → 묶음으로 옮겨 한 파일·한 견적의 소유자가 둘로 갈리지 않게 한다
- 회원 진행 중 `DRAFT` 상한(4.6)은 적용하지 않는다
- 이미 그 회원의 견적이면(재시도) 세션 상태와 관계없이 성공

| 코드 | 언제 |
|---|---|
| `404 NOT_FOUND` | 세션에 없는 견적 (다른 세션·다른 회원·없는 번호·버린 견적) |
| `409 GUEST_SESSION_NOT_CLAIMABLE` | 쿠키 없음·모르는 토큰·만료·닫힌 세션 |

**가져오기 잠금 순서**
1. 회원 행 (공유), 세션 행 (배타)
2. 묶음의 파일 전부 (id 순, 사양서 포함)
3. 묶음의 견적 전부 (id 순)
4. 소유를 확인하고 옮긴다
5. "남은 것 없음"을 판정한다

- 세션 배타 잠금 중에는 비회원 쓰기가 막힌다 → 그 사이 묶음이 커지지 않고, 품목·사양서가 바뀌지 않는다
- 품목 추가도 파일 행을 잠근 상태에서 소유를 확인한다

**가져온 뒤**
- 묶음에 들지 않은 파일·견적은 세션에 그대로 남고, 세션 토큰도 유지한다
- 세션에 남은 것이 없으면 `closed_at`을 기록하고 토큰을 무효로 한다
  - 남은 것 = 3D 파일·견적·업로드 중인 파일
  - 업로드가 끝났는데 견적에 붙지 않은 사양서는 세지 않는다 (정리 대상)
- 옮긴 견적에 진행 중(`IN_PROGRESS`) AI 해석 기록이 있으면 같은 트랜잭션에서 포기(`ABANDONED`)로 닫는다
  - 그 해석은 모델 응답 뒤 저장 단계에서 비회원 소유 확인에 실패한다(`401`·`404`). 닫지 않으면 회원의 재해석이 5분 동안 `409 INTERPRET_IN_PROGRESS`가 된다
  - 포기한 회차도 쓴 것으로 센다 (5분이 지나 포기한 기록과 같음)

**세션 행 잠금**
- 비회원의 모든 쓰기 요청(업로드·견적 생성·품목 추가·수정·확정·옵션 변경·버리기 등)은 업무 트랜잭션 안에서 세션 행을 공유 잠금으로 잡고, 열려 있는지(닫히지 않음·미만료) 확인한다
- 단 상한을 검사하는 업로드 URL 발급·견적 생성은 같은 행을 배타 잠금으로 잡는다 (4.6 상한 검사)
- 가져오기는 세션 행을 배타 잠금으로 잡는다 (위 순서)
- → 가져오기와 비회원 쓰기(품목·사양서 교체·새 파일 포함)가 동시에 진행되지 않고, 닫힌 세션에 새 파일이 생기지 않는다

**활동 시각 갱신**
- `last_seen_at`·`expires_at` 갱신은 업무 트랜잭션 밖에서 1분에 한 번만, 한 문장으로 한다 (`WHERE closed_at IS NULL AND expires_at > now()`)
- 행이 잠겨 있으면 `SKIP LOCKED` 하위 질의로 기다리지 않고 다음 기회로 넘긴다
- 이때 쿠키도 다시 내려 `Max-Age`를 서버 만료와 맞춘다 → 브라우저가 서버보다 먼저 쿠키를 지우지 않는다

**프론트 계약**
- 로그인 전에 받은 업로드 URL의 `complete`는 `Authorization` 없이 세션 쿠키로 보낸다 (`Authorization`이 있으면 회원으로 판단해 비회원 파일은 404)
- 끝난 뒤 가져오기를 한다

**정리** (매일, 기록 정리 작업과 함께)
- 만료 뒤에는 쿠키로 쓸 수도 가져올 수도 없다 → 세션 행을 `FOR UPDATE SKIP LOCKED`로 잠그면 비회원 쪽 쓰기와 겹치지 않는다. 잠겨 있던 세션은 다음 날 다시 본다
- 빈 세션: 삭제된 것을 포함해 파일·견적 행이 하나도 없는 세션만 만료 후 삭제한다 (업무 기록이 아님). 삭제된 파일 행이 남은 세션은 30일 정리 뒤에도 행을 남긴다
  - 세션 행을 잠근 뒤 새 문장으로 "비었음"을 다시 확인한다 → 잠금 전에 커밋된 파일·견적을 보고, 잠근 뒤에는 새 행이 이 세션을 참조하지 못한다
- 세션 소유로 남은 파일
  - 회원 견적·주문 품목이 참조하지 않는 것만, 세션 만료 후 30일이 지나면 `deleted_at`을 기록하고 `original_name`을 비운다
  - 이미 삭제 처리된 세션 소유 파일(거절·1시간 정리·사양서 정리·교체된 사양서)의 `original_name`도 모두 비운다
  - 원본 객체는 1장 공통 규칙대로 커밋 후 삭제한다
- 세션 소유 견적
  - 견적 행은 물리 삭제하지 않는다
  - 고객이 쓴 글은 비운다: 견적의 `request_text`·`customer_note`, 품목·리비전 품목의 `requested_material_text`·`requested_finish_text`, 그 견적의 `ai_call_logs` 입력·원출력·결과
  - 그 견적의 사양서 원본도 삭제한다
- 그 세션의 멱등성 키도 삭제한다 (7.3)
- 마친 세션은 `purged_at`을 기록한다. 30일 정리는 세션 한 번만 한다
- 원본이 삭제된 파일이 품목에 있는 견적은 확정·구매 불가

### 5.13 약관 동의

- 가입(`POST /auth/signup`)은 서비스 이용약관·개인정보 수집·이용 동의가 둘 다 `true`여야 한다. 아니면 `400 VALIDATION_FAILED`(회원 행도 만들지 않는다)
- 회원 행과 `user_consents` 행(종류별 1행)을 한 트랜잭션으로 만든다. 버전은 요청으로 받지 않고 서버 상수 `CONSENT_VERSIONS`(`backend/src/auth/auth.constants.ts`)를 기록한다. 약관 본문은 기업에서 받기 전이라 임시 버전 `2026-11-draft`. 본문을 받으면 시행일로 바꾸고 약관이 바뀔 때마다 올린다
- 운영자 초대 수락은 직원 계정이라 동의를 받지 않는다. 이 기능 전에 가입한 회원은 기록이 없고, 재동의 흐름은 범위 밖
- 탈퇴해도 지우지 않는다(5.11). 기록에는 개인정보가 없고(회원 `id`·종류·버전·시각) 익명화된 회원 행에 매달려 동의 근거로 남는다. **미정**: 보관 기간(개인정보 보유 기간과 함께 기업 확인)

### 5.14 저장한 배송지

- 고객(`CUSTOMER`)만 쓰고 본인 행만 다룬다. 조회·수정·삭제 조건에 `user_id`를 넣어 남의 배송지는 `404`
- **주문과 연결하지 않는다**: 주문은 화면이 고른 값을 `orders`의 받는 분·배송지 칸에 복사해 저장한다. 배송지를 고치거나 지워도 지난 주문은 그대로이고, 주문이 있어도 배송지를 지울 수 있다
- 받는 분·연락처·우편번호·주소 규칙은 주문의 `shipping`과 같은 검증 스키마를 쓴다 → 저장한 배송지는 그대로 주문에 쓸 수 있다. 연락처는 숫자만 저장
- 쓰기(추가·수정·삭제)는 `users` 행을 `FOR UPDATE`로 잡고 계정을 재확인한 뒤(5.10) 한다. 한 회원의 배송지 쓰기는 차례로 실행된다
  - 추가: 그 회원의 행을 세어 10개면 `409 ADDRESS_LIMIT_REACHED`. 첫 배송지는 늘 기본 배송지
  - 기본 지정: 그 회원의 기존 기본 표시를 내린 뒤 올린다. 부분 UNIQUE `user_addresses_default_uq`가 한 번 더 막는다
  - 삭제: 행을 지운다(1.3 예외). 기본 배송지를 지우면 가장 최근에 추가한 행(`created_at`, 같으면 `id` 내림차순)을 기본으로 올린다 → 배송지가 있으면 기본 배송지도 있다
- 목록은 기본 배송지 먼저, 그다음 `created_at` 내림차순
- 탈퇴하면 그 회원의 행을 모두 지운다 (5.11)
- 05-3의 '이 배송지를 배송지 목록에 저장'은 주문 트랜잭션에 넣지 않았다. 주문 생성은 `users` 행을 공유 잠금으로만 잡아 그 안에서는 상한을 셀 수 없고, 저장 실패가 주문을 되돌리면 안 되기 때문이다. 화면이 주문 성공 뒤 `POST /me/addresses`를 따로 부른다
- **미정**: 배송지 보관 기간(개인정보 보유 기간과 함께 기업 확인). 지금은 고객이 지우거나 탈퇴할 때까지. 내 정보의 배송지 추가 · 수정 창은 수집 · 이용 고지(항목 · 목적 · 보유 기간)만 보이고 동의는 따로 받지 않는다. 고지 문구와 동의를 받을지도 함께 확인한다

## 6. 주문

주문 1건 = 견적서 1장. 품목은 구매한 리비전의 품목을 그대로 복사한다(최대 99개). 상태는 주문 단위로만 있고 품목에는 없다.

### 6.1 테이블

#### `orders` — 주문

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `order_no` | varchar UK | `ORD-261020-0003` (순번 4자리 이상) |
| `customer_id` | uuid FK → users | |
| `quote_id` | uuid FK → quotes, UK | 견적서 1장은 1번만 주문 |
| `quote_revision_id` | uuid FK → quote_revisions | 구매한 리비전 |
| `status` | order_status | 6.2 상태 |
| `status_occurred_at` | timestamptz | 마지막으로 적용된 이벤트 시각 |
| `production_started_at` | timestamptz | 처음 `QUEUED`가 된 시각 (MES 조회 범위) |
| `printing_started_at` | timestamptz | 처음 `PRINTING`이 된 시각. 이후 취소 불가 |
| `payment_status` | payment_status | `UNPAID` → `PAID` → `REFUND_REQUESTED` → `REFUNDED` |
| `items_total_krw` | bigint | 품목 합계의 합 (공급가) |
| `total_krw` | bigint | 주문 합계 (공급가, 100원 단위 반올림) |
| `vat_krw` | bigint | 부가세. 청구 금액 = `total_krw + vat_krw` |
| `vat_rate` | numeric | 부가세율 |
| `currency` | varchar | `KRW` |
| `review_flags` | jsonb | 운영자 주의 표시 (`DUE_DATE_AT_RISK`) |
| `lead_time_business_days` | int | 예상 납기 (영업일) |
| `payment_due_date` | date | 무통장 입금 기한(KST, 그날 23:59:59까지). 주문일 다음 영업일부터 3영업일째(주말·`CALENDAR` 휴일 제외). 주문 때 저장해 달력이 바뀌어도 그대로. 이 칸이 생기기 전 주문은 null이고 조회 때 같은 규칙으로 계산 ([API 입금 기한](./api.md#입금-기한)). 지나도 표시만 |
| `remake_count` | int | 재제작 횟수 |
| `remake_charge_krw` | bigint | 고객 귀책 재제작 청구 누계 (공급가) |
| `remake_charge_vat_krw` | bigint | 위 청구의 부가세 누계. 청구 건마다 원(청구액 × `vat_rate`)을 구해 더함 |
| `dfm_warn_acknowledged_at` | timestamptz | 고객이 DFM 경고를 확인하고 주문한 시각. 경고가 없으면 null |
| `recipient_name` | varchar(50) | 05-3 받는 분 (S15P31D110-287). 지금은 선택이라 null일 수 있다 |
| `recipient_phone` | varchar(20) | 받는 분 연락처 (숫자만) |
| `shipping_postal_code` | varchar(5) | 우편번호 |
| `shipping_address1` | varchar(200) | 기본 주소 |
| `shipping_address2` | varchar(200) | 상세 주소 (선택) |
| `shipping_note` | varchar(200) | 배송 요청 (선택) |
| `shipping_privacy_agreed_at` | timestamptz | 배송 개인정보 수집·이용 동의 시각. 탈퇴로 배송 칸을 지워도 남긴다 |
| `status_notifications` | bool | 진행 알림(출력 시작·제작 완료·출고) 메일 수신 동의. 기본 true. false여도 주문 접수·결제·환불·재제작 청구·취소·반려 메일은 보낸다 (6.9) |
| `created_at` `updated_at` | timestamptz | |

> 금액 컬럼은 모두 구매한 리비전에서 복사한다 (주문에서 다시 계산하지 않음).
>
> CHECK `orders_shipping_complete`: 받는 분·연락처·우편번호·기본 주소는 함께 있거나 함께 없다. 없으면 상세 주소·배송 요청도 없다. 있으면 `shipping_privacy_agreed_at`이 있어야 한다 (마이그레이션 0022)

조회 인덱스: `orders_customer_id_idx`는 `customer_id`의 비고유 B-tree 인덱스다. 고객별 주문 조회와 회원·주문 JOIN에 사용하며, 같은 고객의 여러 주문을 허용한다.

#### `order_items` — 주문 품목 (제작 지시서)

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `item_no` | varchar UK | `ORD-261020-0003-01`. 끝 2자리 = 견적 품목 번호 |
| `order_id` | uuid FK → orders | |
| `quote_revision_item_id` | uuid FK → quote_revision_items | 복사 원본 |
| `file_id` | uuid FK → uploaded_files | |
| `output_mesh_analysis_id` | uuid FK → mesh_analyses | 출력 파일을 정하는 분석 결과 |
| `material_code` | varchar | |
| `quantity` | int | |
| `layer_height_mm` | numeric | |
| `finish_codes` | varchar[] | 필수 후공정 포함 |
| `orientation` | orientation | `ORIGINAL` `X_UP` `Y_UP` |
| `requested_due_date` | date | 희망 납기 |
| `unit_price_krw` | int | 할인 전 개당 단가 |
| `quantity_discount_rate` | numeric | |
| `pricing_source` | pricing_source | `ENGINE` `MANUAL` |
| `line_fixed_cost_krw` | int | 품목당 1회 후공정비 |
| `line_total_krw` | bigint | 원(단가 × 수량 × 할인율) + 품목당 후공정비 |
| `currency` | varchar | |
| `remake_count` | int | 이 품목의 재제작 횟수 |
| `acknowledged_warn_rules` | dfm_rule_code[] | 고객이 확인한 DFM 경고 규칙. 경고가 없으면 빈 배열 |
| `external_ref` | varchar | 사내 파트넘버 (예비) |

조회 인덱스: `order_items_order_id_idx`는 `order_id`의 비고유 B-tree 인덱스다. 주문별 품목 조회와 목록의 품목 수 계산에 사용하며, 한 주문의 여러 품목을 허용한다. 두 조회 인덱스는 `0005_order_query_indexes` 마이그레이션으로 추가한다.

#### `order_status_events` — 상태 이력

쓰기만 한다. UPDATE·DELETE는 DB 트리거가 막는다.

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `order_id` | uuid FK → orders | |
| `seq` | int | 주문별 순번. (`order_id`, `seq`) UK |
| `from_status` `to_status` | order_status | |
| `applied` | bool | false = 기록만 하고 상태는 안 바꿈 |
| `not_applied_reason` | not_applied_reason | `LATE` `DUPLICATE` |
| `is_rollback` | bool | 재제작 되돌림 여부 |
| `rollback_item_nos` | jsonb | 재제작할 품목 번호(`ORD-…-NN` 전체 문자열) 목록. null = 전 품목 |
| `fault` | remake_fault | `COMPANY` `CUSTOMER`. 되돌림이면 필수 |
| `remake_charge_krw` | bigint | 고객 귀책일 때 청구액 (공급가) |
| `remake_due_date` | date | 고객 귀책일 때 새 예상 납기 |
| `reason` | text | |
| `actor_type` | actor_type | `CUSTOMER` `OPERATOR` `SYSTEM` `EXTERNAL` |
| `actor_user_id` | uuid FK → users | |
| `service_client_id` | uuid FK → service_clients | |
| `source` | event_source | `WEB` `MES`. 서버가 요청 주체로 정함 |
| `occurred_at` | timestamptz | MES만 직접 보냄. 그 외는 서버 시각 |
| `recorded_at` | timestamptz | |

**CHECK**
- `is_rollback`이면 `fault` 필수
- `fault = CUSTOMER`면 `remake_charge_krw`·`remake_due_date` 둘 다 NOT NULL, 그 밖(`COMPANY`·되돌림 아님)이면 둘 다 NULL

### 6.2 상태

```
RECEIVED → REVIEWING → QUEUED → PRINTING → COMPLETED → SHIPPED
                │                  │            │
                ├→ REJECTED        └──── QUEUED ┘   (재제작 되돌림)
RECEIVED·REVIEWING·QUEUED → CANCELLED
```

| 전이 | 누가 | 조건 |
|---|---|---|
| → `RECEIVED` | 고객 | 구매할 때. 첫 이벤트는 `actor_type = CUSTOMER`(고객 id)로 기록 |
| `RECEIVED` → `REVIEWING` | 운영자 | 결제 확인·파일 최종 점검 단계. 모든 주문이 거침 |
| `REVIEWING` → `QUEUED` | 운영자 | `PAID`일 때만 |
| `QUEUED` → `PRINTING` | 운영자, MES | 재제작 청구가 미납이면 불가 |
| `PRINTING` → `COMPLETED` → `SHIPPED` | 운영자, MES | |
| `REVIEWING` → `REJECTED` | 운영자 | 사유 필수 |
| → `CANCELLED` | 고객: `RECEIVED`·`REVIEWING` / 운영자: `QUEUED`까지 | 한 번이라도 출력이 시작됐으면(`printing_started_at`) 불가 |
| `PRINTING`·`COMPLETED` → `QUEUED` | 운영자 | 재제작: 출력 실패(`PRINTING`)·품질 불량(`COMPLETED`). 사유·귀책 필수 |

- `SHIPPED`·`CANCELLED`·`REJECTED` 뒤에는 어떤 전이도 없다
- (P1) `ORDER.auto_queue_on_paid`가 켜져 있고, 주문에 `review_flags`가 없고, 견적이 검토(`review_tasks`)를 거치지 않은 자동 견적이면 결제 확인 트랜잭션에서 시스템이 `QUEUED`까지 넘긴다 (`RECEIVED`면 `REVIEWING` 이벤트를 먼저 남김, `actor_type = SYSTEM`, `production_started_at` 기록). 그 밖의 주문은 운영자가 직접 `QUEUED`로 넘긴다

### 6.3 구매 (`POST /orders`)

1. 견적 행을 잠그고 확인한다
   - `QUOTED`이고 만료 전
   - 요청한 `revisionNo`가 현재 리비전
   - 모든 품목의 파일이 유효하고 원본이 있음, INCH 파일이면 mm 출력용 파일이 있음
2. 부가세 포함 합계가 그 리비전 정책(`pricing_policy_id`)의 `PRICING.minimum_order_krw`(부가세 포함 2만 2천 원) 미만이면 거부 (`shortfallKrw` = 모자란 금액)
3. DFM 경고(WARN) 품목이 있으면 `acknowledgeDfmWarnings: true`가 있어야 한다. 품목마다 경고 규칙 코드를 `acknowledged_warn_rules`에, 시각을 `dfm_warn_acknowledged_at`에 저장
4. 리비전의 금액·품목을 그대로 복사하고 견적을 `ACCEPTED`로 바꾼다
5. 예상 납기가 희망 납기보다 늦으면 `review_flags`에 `DUE_DATE_AT_RISK`

- 주문이 취소·반려돼도 견적은 되살리지 않는다 (새 견적을 받음)
- 300만 원 검토는 견적 단계에서 끝났으므로 다시 보지 않는다

| 에러 | 언제 |
|---|---|
| `409 QUOTE_NOT_PURCHASABLE` | `QUOTED`가 아니거나 이미 주문됨 |
| `410 QUOTE_EXPIRED` | 만료 |
| `409 QUOTE_REVISION_CHANGED` | 요청한 리비전이 최신이 아님 |
| `404 NOT_FOUND` | 남의 파일이거나 3D 파일이 아닌 품목 |
| `422 FILE_INVALID` · `410 FILE_DELETED` · `409 FILE_NOT_READY` | 품목 파일 문제 (`details.itemNo`, 1.9 순서) |
| `409 UNIT_CONVERSION_REQUIRED` | INCH 파일인데 mm 출력 파일 없음 |
| `409 MINIMUM_ORDER_NOT_MET` | 부가세 포함 합계가 리비전 정책의 최소 주문 금액 미만 |
| `422 DFM_WARN_NOT_ACKNOWLEDGED` | 경고 확인 없음 (`details.items: [{ itemNo, ruleCodes }]`) |

### 6.4 제작 지시와 출력 파일

- `order_items` 한 행만으로 "단가 × 수량 × 할인율 + 품목당 후공정비 = 품목 합계"가 맞는다. 통계와 제작 지시는 이 테이블 기준
- 출력 파일: `output_mesh_analysis_id`의 mm 출력용 파일이 있으면 그것, 없으면 원본. 원본을 그대로 주는 것은 단위가 `MM`일 때만
- 출력 파일 요청은 주문이 `QUEUED`·`PRINTING`·`COMPLETED`일 때만 (`409 ORDER_NOT_IN_PRODUCTION`, `details.orderStatus`)

### 6.5 결제·환불

- 운영자가 입금을 확인하면 `PAID`. 취소·반려된 주문은 확인할 수 없다
- 취소·반려할 때 `PAID`면 같은 트랜잭션에서 `REFUND_REQUESTED`로 바꾼다
- 운영자가 외부에서 돌려준 뒤 "환불 완료"를 기록하면 `payments`에 `REFUND` 행(`provider = MANUAL`) + `REFUNDED` + 환불 완료 알림. 전액 환불만 (부분 환불·PG 자동 환불은 P2)
- 환불 대기 목록 = `payment_status = REFUND_REQUESTED`

### 6.6 재제작

- 운영자만 되돌린다. 사유와 귀책(`fault`) 필수
- `orders.remake_count` +1, `itemNos`의 품목(생략하면 전 품목) `remake_count` +1
- 귀책 판단: 실패 원인이 그 품목의 `acknowledged_warn_rules`에 있으면 `CUSTOMER`, 아니면 `COMPANY`. 운영자가 판단하고 서버는 강제하지 않는다

| | `COMPANY` | `CUSTOMER` |
|---|---|---|
| 비용 | 없음 | 기본값 = 재제작 품목의 `line_total_krw` 합. 운영자가 `remakeChargeKrw`로 바꿀 수 있음 (0 가능, 이유는 `reason`에) |
| 납기 | 다시 계산 안 함 | 되돌림 일자(KST) 다음 영업일부터, 재제작 품목의 리비전 품목 `lead_time_business_days` 중 최대 영업일만큼 센 날짜([계산 공식](./pricing-formula.md) 13번 규칙) → `remake_due_date` |
| 고객 안내 | 운영자가 지연 안내 | 청구액·부가세·새 납기 메일 |
| 재출력 | 추가 청구 없음 (단 이전 고객 귀책 청구가 미납이면 `PRINTING` 불가) | 입금 확인(`purpose = REMAKE`) 전에는 `PRINTING` 불가 (`409 PAYMENT_REQUIRED`, `REMAKE_CHARGE`) |

- 청구는 `orders.remake_charge_krw`·`remake_charge_vat_krw`에 누적. 미납 = 청구 누계 + 부가세 누계 − `REMAKE` 성공 결제 합
- 입금은 운영자가 `payments`에 `kind = PAYMENT`, `purpose = REMAKE` 행으로 기록한다 (금액 = 미납 추가 청구 공급가 + 부가세)
- 미납 추가 청구가 있으면 귀책과 상관없이 `QUEUED → PRINTING` 불가 (운영자·MES 모두)
- **미정**: 고객이 재견적을 거부할 때의 처리

### 6.7 상태 이벤트 적용 순서

고객·운영자·MES의 상태 변경 요청은 모두 `POST /orders/{orderNo}/status-events` 하나로 보내고, 이 순서로 판단한다.

공통 처리 순서: 인증·허용 범위(`403 FORBIDDEN`) → 소유·관계(남의 것·MES 조회 범위 밖은 `404`) → 멱등성 → 요청 검증(`400 VALIDATION_FAILED`) → 상태 검사. 단 이 주문의 품목이 아닌 번호(`itemNos`)는 멱등성 확인 전에 `400`이다. 아래는 상태 검사부터의 순서다.

1. **요청 가능한 상태인지** — 고객은 `CANCELLED`만, MES는 `PRINTING`·`COMPLETED`·`SHIPPED`만. 아니면 `403 FORBIDDEN`, 기록 없음 (인증·허용 범위 단계). 단 MES의 `RECEIVED`·`REVIEWING`·`QUEUED`(되돌림)는 2단계에서 `409`
2. **상태 검사** — 아래면 `409`, 기록 없음
   - `REVIEWING → QUEUED`인데 `UNPAID` → `PAYMENT_REQUIRED`
   - `QUEUED → PRINTING`인데 재제작 청구 미납 → `PAYMENT_REQUIRED` (`REMAKE_CHARGE`)
   - MES의 `RECEIVED`·`REVIEWING`·`QUEUED` 요청(되돌림) → 현재 상태·시각과 상관없이 `INVALID_STATUS_TRANSITION`
   - MES가 진행 순서(`RECEIVED < REVIEWING < QUEUED < PRINTING < COMPLETED < SHIPPED`)상 현재보다 앞 상태를 요청 → 시각과 상관없이 `INVALID_STATUS_TRANSITION`
   - 끝난 상태에서 다른 상태 요청 → `INVALID_STATUS_TRANSITION`
3. **이미 그 상태** — `applied = false` (`DUPLICATE`)로 기록, 성공 응답
4. **늦은 보고 (MES만)** — `occurred_at`이 마지막 적용 시각보다 이르면 전이 허용 여부와 상관없이 `applied = false` (`LATE`)로 기록, 상태 유지. 예: 재제작 되돌림 뒤 1차 출력의 `PRINTING`·`COMPLETED`가 늦게 와도 적용되지 않음
5. **허용된 전이** — 적용. `status_occurred_at` = `occurred_at`(MES) 또는 서버 시각
6. **그 밖** — `409 INVALID_STATUS_TRANSITION`. 중간 상태를 끼워 넣지 않음

- 이벤트 추가와 상태 변경은 `orders` 행을 잠근 한 트랜잭션에서 한다
- `occurred_at`은 MES만 보낸다. 서버 시각 + 5분보다 미래면 `400 VALIDATION_FAILED`

### 6.8 MES가 지킬 것

- 앞 이벤트가 성공 응답을 받은 뒤 다음 이벤트를 보낸다
- `PRINTING`이 `201` 또는 `200 DUPLICATE`를 받은 뒤에만 실제 출력을 시작한다. `LATE`면 출력하지 않는다
- 시계를 서버와 맞춘다(NTP). 늦어도 앞서도 안 된다. 서버 시각 + 5분까지 받는 것은 `400` 기준일 뿐, 그 안의 오차에서 `LATE` 판정이 맞는다는 뜻이 아니다
  - 늦으면: `occurredAt`이 주문의 마지막 적용 시각보다 이르면 `LATE`라서, 운영자가 방금 바꾼 상태 바로 뒤의 보고(예: `QUEUED` 직후 `PRINTING`)도 `LATE`가 되어 출력하지 못한다
  - 앞서면: 운영자 전이·되돌림은 마지막 적용 시각을 서버 시각으로 다시 정한다. 앞선 시각으로 보고한 뒤 운영자가 되돌리면 마지막 적용 시각이 그 보고들보다 이르게 되어, 1차 출력의 늦은 `PRINTING`이 `LATE`가 아니라 `201`로 적용되고 늦은 `COMPLETED`는 `409`를 받는다
- 재전송 응답(`Idempotent-Replayed: true`)을 받았으면 출력 전에 `GET /orders/{orderNo}`로 현재 상태·`remakeCount`를 확인한다
- 재제작은 주문이 `GET /orders?status=QUEUED`에 다시 나타나는 것으로 안다

### 6.9 알림 (이메일)

보내는 때: 주문 접수, 결제 확인, 첫 `PRINTING`, 첫 `COMPLETED`, 출고, 취소·반려, 환불 완료, 고객 귀책 재제작 안내와 그 추가 청구 입금 확인, 견적 검토 결과(승인·조정·반려, 4.14. 조정 메일은 새 리비전 금액과 조정 사유).
되돌림 자체, 중복·늦은 이벤트로는 보내지 않는다.
주문의 진행 알림 동의(`orders.status_notifications`)가 false면 첫 `PRINTING`·첫 `COMPLETED`·출고 메일은 만들지 않는다. 나머지(접수·결제·취소·반려·환불·재제작 안내)는 거래 안내라 동의와 상관없이 보낸다 (S15P31D110-287).

### 6.10 재주문 (P1)

고른 품목을 같은 파일로 새 `DRAFT` 견적 1장에 담고, 원래 옵션을 `draft_options`에 미리 채우고 응답에도 돌려준다. 가격은 견적 받기 때 현재 정책으로 계산한다. `DRAFT` 개수 상한 대신 하루 생성 한도만 적용한다. 작업 품목의 옵션(`material_code` 등)에는 원래 옵션 중 지금 정책에서 고를 수 있는 값만 넣는다(못 쓰는 재질이면 재질·후공정·두께를 비움, 필수 후공정은 계산 때 추가). 하루 한도는 새 견적 생성과 같은 카운터이고 견적이 만들어진 요청만 센다 (api.md 7장, S15P31D110-193).

## 7. 결제·외부 연동·알림·발번

결제·환불 기록, 외부 시스템(MES) 인증, 멱등성 키, 알림 발송, 업무일자별 번호 발급.

### 7.1 테이블

#### `payments` — 결제·환불 기록

행 추가만 한다.

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `order_id` | uuid FK → orders | |
| `kind` | payment_kind | `PAYMENT` `REFUND` |
| `purpose` | payment_purpose | `ORDER`(주문 대금) `REMAKE`(고객 귀책 재제작 추가 청구) |
| `provider` | payment_provider | `MANUAL`(운영자 확인) `PG`(P2) |
| `method` | varchar | 결제 수단 (계좌이체 등) |
| `status` | payment_result | `SUCCEEDED` `FAILED` |
| `amount_krw` | bigint | |
| `currency` | varchar | |
| `provider_ref` | varchar | |
| `memo` | text | |
| `confirmed_by` | uuid FK → users | 운영자가 확인했을 때 |
| `occurred_at` | timestamptz | |
| `created_at` | timestamptz | |

#### `service_clients` — 외부 시스템

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `public_id` | varchar UK | |
| `name` | varchar | `MES` |
| `token_hash` | char UK | |
| `scopes` | service_scope[] | `PRODUCTION_READ` `PRODUCTION_EVENT_WRITE`(`PRINTING`·`COMPLETED`) `SHIPMENT_WRITE`(`SHIPPED`) `GPU_WORKER`(자연어 3D GPU 워커 내부 API, 10장) |
| `revoked_at` | timestamptz | 폐기 시각. null이면 사용 가능 |

#### `idempotency_keys` — 멱등성 키

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `scope_type` | idempotency_scope PK | `USER` `GUEST` `SERVICE` |
| `scope_id` | uuid PK | `users.id`, `guest_sessions.id`, `service_clients.id` |
| `key` | varchar PK | |
| `request_hash` | char | 메서드 + 경로 + 본문의 해시 |
| `status` | idempotency_status | `IN_PROGRESS` `COMPLETED` |
| `owner_token` | uuid | 처리 중인 요청의 식별자 |
| `locked_until` | timestamptz | `IN_PROGRESS` 점유 만료. 요청 처리 시간 제한보다 김 |
| `response_status` | int | |
| `response_body` | jsonb | |
| `created_at` | timestamptz | |
| `expires_at` | timestamptz | 생성(넘겨받으면 그때) + 24시간. 만료된 키는 매일 삭제 |

**제약**
- PK = (`scope_type`, `scope_id`, `key`)

#### `notifications` — 알림

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid FK → users | |
| `order_id` | uuid FK → orders | 주문 알림 |
| `quote_id` | uuid FK → quotes | 견적 검토 결과 알림 |
| `channel` | notification_channel | `EMAIL` |
| `template` | varchar | |
| `recipient_email` | varchar | 발송 당시 주소. 탈퇴 시 익명화 |
| `dedupe_key` | varchar UK | 같은 알림 중복 방지 |
| `status` | notification_status | `PENDING` `SENDING` `SENT` `FAILED` `CANCELLED`(탈퇴로 발송 전에 취소. 보내는 중이던 메일이 나간 경우도 있음) |
| `lease_until` | timestamptz | 발송기 점유 만료 |
| `send_token` | uuid | 이번 발송 점유 식별자. 집을 때마다 새로 발급 |
| `attempts` | int | 최대 5번 |
| `last_error` | text | |
| `next_attempt_at` | timestamptz | |
| `created_at` | timestamptz | |
| `sent_at` | timestamptz | |

#### `notification_documents` — 메일에 붙인 PDF 저장본 (S15P31D110-362)

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `notification_id` | uuid PK, FK → notifications (`ON DELETE CASCADE`) | 알림 1건에 파일 1개 |
| `file_name` | varchar(80) | `quote-{quoteNo}-r{revisionNo}.pdf`·`order-{orderNo}.pdf` (조회 API와 같은 이름) |
| `content` | bytea | 보낸 PDF 그대로 |
| `created_at` | timestamptz | 30일 뒤 정리 기준 (인덱스) |

#### `daily_sequences` — 업무일자별 번호 카운터

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `prefix` | varchar PK | `Q` `ORD` |
| `biz_date` | date PK | KST 업무일자 |
| `last_value` | int | |

**제약**
- PK = (`prefix`, `biz_date`)

### 7.2 외부 시스템 권한 범위

- `scopes`로 허용 행위를 나눈다
- 외부 시스템이 볼 수 있는 주문은 `production_started_at`이 있는 주문만이다 (한 번이라도 제작 대기가 된 주문, 취소 포함)
- 서버가 쿼리와 상관없이 이 범위를 고정한다
- 응답에는 제작 지시 필드만 담는다. 고객 개인정보(이름·연락처·이메일)는 뺀다
- 상태 이력은 제작 단계 이후 이벤트만 준다. `reason`은 마스킹하고 `actor_user_id`는 뺀다
- 검색어(`q`)는 주문·품목 번호로만 찾는다
- 상태 변경 경로는 `POST /orders/{orderNo}/status-events` 하나뿐. 본문은 `{toStatus, reason, occurredAt, source}`
- 본문의 `source`는 받아도 무시하고 서버가 `MES`로 정한다

### 7.3 멱등성 키

키 저장과 업무를 원자적으로 처리한다.

처리 순서: 인증·허용 범위 → 소유 확인 → **키 확인** → 요청 검증 → 업무

1. 키 행을 `IN_PROGRESS`·`owner_token`·`locked_until`과 함께 먼저 넣는다 (별도 커밋) → 같은 키의 동시 요청을 막음
2. 업무 트랜잭션 안에서 응답을 저장하며 `COMPLETED`로 바꾼다 (`WHERE owner_token = :me`)
3. 갱신이 0행이면(다른 요청이 키를 넘겨받음) 업무 트랜잭션을 롤백한다
4. 서버가 업무 커밋 전에 죽으면 업무는 롤백되고, 키는 `locked_until` 이후 다음 재시도가 넘겨받아 처음부터 처리한다

**정합성과 시간 제한**
- 정합성은 3번(`owner_token` 조건부 갱신이 0행이면 업무 트랜잭션 전체 롤백)이 보장한다
- 보조 장치: 멱등성 키를 쓰는 요청은 업무 트랜잭션에 처리 시간 제한을 `locked_until`보다 짧게 둔다 → 키를 넘겨받는 일 자체를 줄임
  - 업무 트랜잭션에 조건 없이 `statement_timeout`·`idle_in_transaction_session_timeout`을 각 30초로 건다(`set_config(..., true)`, 그 트랜잭션에만) < 점유 `locked_until` 60초. 키가 선택인 요청에 키가 없어도 같은 제한을 건다 (잠금을 쥔 채 무한정 기다리지 않게)
  - 운영 DB가 PostgreSQL 15라 트랜잭션 전체 제한(`transaction_timeout`, 17부터)은 쓰지 않는다. 문장 하나와 문장 사이 대기만 제한하므로 짧은 문장이 이어지면 전체가 60초를 넘을 수 있다
  - 애플리케이션 타임아웃은 없다
- 시간 제한은 정합성 근거가 아니다. 전체가 점유 기한을 넘어 다른 요청이 키를 넘겨받아도 3번에서 롤백된다

| 코드 | 언제 |
|---|---|
| `409 IDEMPOTENCY_KEY_REUSED` | 같은 키인데 메서드·경로·본문 중 하나라도 다름 |
| `409 IDEMPOTENCY_KEY_IN_PROGRESS` | 같은 키가 처리 중 |

**저장하는 응답**
- 저장하는 것은 2xx와 본문만으로 결정되는 형식 오류(400)뿐이다
- 시점·상태에 따라 달라지는 400도 저장하지 않는다 (비활성 재질·허용되지 않는 후공정·미래 `occurredAt` 등)
- 상태에 따라 달라지는 응답(409·410·422 등)은 저장하지 않고 키를 놓아 준다 → 재시도하면 그때 상태로 다시 판단
- 인증·권한·소유 오류(401·403·404)는 키 확인 전에 걸러진다
- 키 확인 뒤에 나오는 401·404도 저장하지 않고 키를 놓아 준다
  - 401: 비회원 검토 대상의 `LOGIN_REQUIRED`, 업무 트랜잭션 안 계정 재확인의 `UNAUTHORIZED`
  - 404: 잠근 뒤 소유 재확인
- 저장된 응답을 돌려줄 때는 `Idempotent-Replayed: true` 헤더를 붙인다

**보관**
- 키는 24시간 보관하고(`expires_at`) 만료된 키는 매일 삭제한다
  - 키를 넘겨받을 때도 `expires_at`을 그때부터 24시간으로 새로 잡는다 → 넘겨받아 저장한 응답도 24시간 다시 돌려줄 수 있음
  - 처리 중(`IN_PROGRESS`)인 키는 `expires_at`이 지났어도 `locked_until`까지 보관이 끝나지 않은 것으로 본다(삭제·덮어쓰기 안 함, 그동안 같은 키로 다른 본문을 보내면 `409 IDEMPOTENCY_KEY_REUSED`)
- 탈퇴·비회원 정리 때 그 주체의 키도 삭제한다 → 저장된 응답 본문에 고객 원문 사본이 남지 않음

### 7.4 알림 발송 (이메일)

보내는 때는 6.9.

- 알림 행은 업무 트랜잭션 안에서 `PENDING`으로 만든다 → 커밋되면 알림도 반드시 남음

**집기**
1. 대상: `attempts < 5`인 `PENDING` 중 재시도 시각이 된 것, 또는 점유가 만료된 `SENDING`(`lease_until < now()`)
2. `FOR UPDATE SKIP LOCKED`로 한 번에 1건씩 집는다. 묶음으로 집으면 뒤쪽 건이 점유 시간을 넘겨 시도만 소모된다
3. 집을 때 `attempts` +1, 새 `send_token`, `SENDING` + `lease_until`로 점유한다
   - `lease_until` 기본 2분. 메일 API 호출 시간 제한 30초보다 충분히 김

- 점유가 만료된 `SENDING`인데 `attempts >= 5`면 `FAILED`(운영자 확인, `last_error`: `LEASE_EXPIRED`) → 보낸 뒤 매번 죽는 알림도 5번에서 멈춤

**보내기와 결과 기록**
1. 보내기 직전 같은 `send_token` 조건으로 점유를 한 번 더 연장한다
2. 0행이면(취소됐거나 다른 발송기가 다시 집음) 보내지 않는다 → 탈퇴로 취소된 알림이나 점유를 잃은 발송기가 메일을 보내지 않음
3. 성공하면 `SENT`
4. 실패하면 `attempts`는 바꾸지 않는다 (집을 때 이미 셈)
   - `attempts >= 5`면 `FAILED` (운영자 확인)
   - 아니면 `PENDING` + `last_error`·`next_attempt_at`으로 재시도 (탈퇴 때 함께 취소됨)
   - 재시도 간격: 1번째 실패 뒤 1분, 2번째 5분, 3번째 15분, 4번째 1시간
   - `last_error`에는 오류 코드만 남긴다 (예: `ECONNECTION`, `EENVELOPE 550`). SMTP 오류 문장에 받는 주소가 섞일 수 있어서
5. 모르는 종류(`template`)면 보내지 않고 실패와 같이 재시도한다(`UNKNOWN_TEMPLATE`). 배포 중 새 버전이 만든 알림을 이전 버전 인스턴스가 먼저 집을 수 있어서이고, 5번까지 모르면 `FAILED`. 내용에 꼭 필요한 값이 없으면(참조 행·주문번호·금액 등) 빈 값으로 보내지 않고 실패와 같이 재시도(`RENDER_FAILED`). DB 장애 같은 다른 오류는 그 회차 발송을 멈추고 로그에 오류 코드를 남긴다 → 점유 만료 뒤 다시 집음

- 성공·실패 기록과 점유 연장은 모두 `WHERE id = :id AND status = 'SENDING' AND send_token = :mine` 조건으로 한다
- 그래서 이미 취소됐거나 다른 발송기가 다시 집은 행은 바뀌지 않는다. 멈췄다 돌아온 발송기도 이 행을 바꾸지 못한다
- 시도는 알림당 최대 5번

**발송기 실행**
- API 서버 안에서 5초마다 확인하고, 집을 알림이 없을 때까지 1건씩 보낸다. 인스턴스가 여러 개여도 위 규칙으로 한 건은 한 발송기만 보낸다
- `SMTP_URL`이 없으면 켜지 않는다(시작할 때 경고). 알림은 `PENDING`으로 남았다가 설정하면 나간다
- `NODE_ENV=test`에서도 켜지 않는다(테스트가 1건씩 직접 돌린다). 배포 환경은 `development`·`production`으로 둔다
- 메일 호출 하나는 30초로 묶는다(넘으면 `SEND_TIMEOUT` 실패)
- 서버를 끌 때는 보내는 중인 1건이 끝나 결과를 기록할 때까지 최대 35초 기다린 뒤 멈춘다. 그 전에 강제 종료되면 장애와 같이 점유 만료 뒤 다시 보낼 수 있으므로, 배포 환경의 종료 대기 시간(예: Docker `stop_grace_period`)은 40초 이상으로 둔다
- 받는 주소는 알림을 만들 때 저장한 `recipient_email`. 내용(금액·사유·납기)은 보낼 때 DB에서 읽는다
- 재제작 추가 청구액이 0원이면 입금 안내 없이 새 예상 납기만 보낸다
- 제목은 `[flickdone] …`, 본문 끝에 주문·견적 화면 링크(`APP_ORIGIN` + `/orders/{orderNo}`·`/quotes/{quoteNo}`). 운영자 메모(`resolution_note`)는 넣지 않는다

**PDF 첨부 (기업 추가 요구, S15P31D110-362)**
- 견적 검토 승인·조정(`QUOTE_APPROVED`·`QUOTE_ADJUSTED`)에는 견적서, 주문 접수(`ORDER_RECEIVED`)에는 주문서를 붙인다. 반려·결제 확인·진행 알림·비밀번호 재설정·초대 메일은 붙이지 않는다
- 파일은 조회 API(`GET /quotes/{quoteNo}/pdf`·`GET /orders/{orderNo}/pdf`)와 같은 내용·이름이다. 견적서는 알린 리비전이 지금도 현재 리비전이고 가격이 확정됐을 때만 붙이고, 그사이 견적이 바뀌었으면 첨부 없이 보낸다
- 처음 보낼 때 만들어 `notification_documents`에 저장한 뒤 보낸다. 재시도는 저장본을 그대로 보낸다 → 고객이 받는 파일(출력일 포함)이 바뀌지 않음
- 저장은 내 점유(`status = 'SENDING' AND send_token = :mine`)인 알림 행을 `FOR SHARE`로 잠근 채 한다. 탈퇴가 먼저 취소했으면 저장하지 않는다
- 저장본은 만든 지 30일 뒤 매일 정리 작업이 지운다(첫 회차는 서버 시작 1분 뒤). 탈퇴하면 바로 지운다(5.11)
- PDF를 만들거나 저장하다 난 오류는 그 알림의 실패(`last_error = ATTACHMENT_FAILED <코드>`)로 기록하고 1분 뒤 다시 보낸다. 2번째 시도에서도 실패하면 첨부 없이 보낸다 → 입금 안내가 든 주문 접수 메일이 PDF 때문에 막히지 않음 (MR !358 리뷰)

**중복 발송**
- 동시 발송은 막고 중복은 최소화한다
- 메일을 보낸 직후 결과를 기록하기 전에 발송기가 죽거나 그 기록이 DB 오류로 실패하면, 점유 만료 뒤 다시 보낼 수 있다
- 메일 호출이 30초를 넘겨 실패로 기록됐는데 실제로는 나간 경우도 재시도에서 한 번 더 갈 수 있다
- 외부 메일 서비스가 멱등 키를 지원하지 않으면 완전히 막을 수 없다
- `dedupe_key`는 같은 알림 행이 두 번 생기는 것만 막는다

**`dedupe_key` 형식**

| 알림 | `dedupe_key` |
|---|---|
| 견적 검토 결과 | `QUOTE_REVIEWED:{quoteId}:{revisionNo}` (승인·반려는 검토한 리비전, 조정은 새로 만든 리비전 → 메일 금액을 그 리비전에서 읽음) |
| 주문 (알림 대상인 주문 단위 이벤트에만 만듦) | `ORDER:{orderId}:{eventSeq}` |
| 결제 확인·환불 완료·추가 청구 입금 확인 | `PAYMENT:{payments.id}` (결제 행·환불 행 각각) |
| 추가 청구 안내 | `REMAKE_CHARGE:{orderId}:{eventSeq}` |

### 7.5 화면 알림 (SSE)

- 분석 완료뿐 아니라 검토 결과·만료·주문 변경·AI DFM 설명 저장(4.12) 등 모든 `QUOTE_UPDATED` 신호를 `pg_notify('quote_events', quoteNo)` 한 채널로 보낸다
- 모든 API 인스턴스가 받아 자기에게 연결된 SSE에만 전달한다
- 신호는 쓰는 트랜잭션 안에서 보내 커밋될 때만 전달된다(롤백된 요청은 신호 없음). 한 트랜잭션의 같은 신호는 하나로 합쳐진다
- SSE는 30초마다 주석 줄로 연결을 유지하고(nginx 읽기 제한 130초), 서버가 꺼질 때는 HTTP 서버를 닫기 전에 스트림을 끝낸다

### 7.6 발번 (`daily_sequences`)

- KST 업무일자별 카운터를 원자적으로 올린다

  ```sql
  INSERT ... ON CONFLICT (prefix, biz_date) DO UPDATE SET last_value = last_value + 1 RETURNING last_value
  ```

- 자정 초기화 작업이 필요 없다
- 번호는 최소 4자리로 채운다
- 9,999를 넘으면 자릿수를 늘린다 (`Q-261020-10000`) → 번호가 바닥나 서비스가 멈추는 일이 없음

## 8. 마스터·정책

견적 엔진이 쓰는 장비·재질·후공정과 정책 설정. 관리자가 백오피스에서 저장할 때마다 정책 버전이 하나 생긴다.

### 8.1 테이블

#### `machine_profiles` — 장비

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `code` | varchar UK | `SLA_F4` |
| `name` | varchar | |
| `build_x_mm` `build_y_mm` `build_z_mm` | int | |
| `setup_seconds` | int | |
| `hourly_rate_krw` | int | |
| `layer_heights_mm` | numeric[] | |
| `default_layer_height_mm` | numeric | |
| `active` | bool | |

#### `materials` — 재질

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `code` | varchar UK | `STD_GREY` |
| `name` | varchar | |
| `price_per_cm3_krw` | int | |
| `density_g_cm3` | numeric | |
| `support_factor` | numeric | |
| `min_wall_mm` | numeric | 두께 DFM WARN 기준 |
| `sec_per_layer` | jsonb | 키 = 이 재질이 지원하는 레이어 두께, 소수 2자리 문자열(`"0.05"`, `"0.10"` — `layer_height_mm` 값과 같은 형식) → 레이어당 초 |
| `active` | bool | |

#### `finishes` — 후공정

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `code` | varchar UK | `SANDING` |
| `name` | varchar | |
| `required` | bool | 필수 후공정 |
| `pricing_type` | finish_pricing_type | `PER_ITEM`(품목당 1회, 수량 무관) `PER_SURFACE`(개당, 표면적 기준) |
| `base_krw` | int | |
| `krw_per_cm2` | int | |
| `overhang_multiplier` | numeric | |
| `lead_time_add_days` | int | |
| `active` | bool | |

#### `material_finishes` — 재질별 허용 후공정

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `material_id` | uuid PK, FK → materials | |
| `finish_id` | uuid PK, FK → finishes | |

**제약**
- PK = (`material_id`, `finish_id`)

#### `policy_settings` — 정책 설정

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `key` | policy_setting_key PK | `PRICING` `RAG` `DFM` `REVIEW` `CALENDAR` `ORDER` (8.3) |
| `value` | jsonb | |
| `updated_by` | uuid FK → users | |
| `updated_at` | timestamptz | |

#### `pricing_policies` — 정책 버전

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | |
| `version` | varchar UK | |
| `status` | policy_status | `ACTIVE` `RETIRED` |
| `snapshot` | jsonb | 편집용 테이블 전체 사본. 테이블과 같은 단위·형식 |
| `change_note` | text | |
| `published_by` | uuid FK → users | |
| `effective_from` | timestamptz | |

**제약**
- `status = ACTIVE`인 행만 부분 unique → 활성 정책은 최대 1개
- 정확히 1개는 초기 데이터 입력과 정책 교체(이전 행 `RETIRED` + 새 행 `ACTIVE`)를 한 트랜잭션에서 처리해 보장

### 8.2 정책 저장과 버전

- 관리자가 저장 요청을 1번 보낼 때마다 전체를 묶어 `pricing_policies`에 새 버전을 추가한다. 한 요청에 여러 항목·여러 종류를 담을 수 있다
- 견적 엔진은 항상 `ACTIVE` 버전을 쓴다
- 동시 수정 충돌은 `baseVersion`으로 검사한다
  - `WHERE status = 'ACTIVE' AND version = :baseVersion FOR UPDATE`로 잠근다
  - 0행이면(다른 관리자가 먼저 저장) `409 POLICY_VERSION_CONFLICT`
- 스냅샷은 편집용 테이블과 같은 단위·형식(초, 대문자 enum)으로 저장한다
- 더미 `pricing_policy.json`은 가져오기 스크립트가 이 형식으로 바꿔 첫 버전으로 넣는다

**저장 시 검증** (어기면 `400 VALIDATION_FAILED`)
- 모든 활성 재질의 허용 후공정에 필수 후공정이 들어 있다
- 필수 후공정은 활성이다 (비활성화 불가)
- 활성 재질과 활성 장비가 각각 1개 이상이다
- `PRICING.default_machine_code`가 활성 장비이다
- 그 장비의 `default_layer_height_mm`이 `layer_heights_mm`에 있다
- 모든 활성 재질에 그 장비와 겹치는 레이어 두께가 1개 이상 있다 (8.5)
- `RAG.default_when_no_match`가 `clamp_min` 이상 `clamp_max` 이하다 (일치 이력이 없을 때 이 값을 그대로 쓰므로)

### 8.3 정책 설정 키 (`policy_settings`)

값은 더미 `pricing_policy.json`의 기본값으로 시작하고 백오피스에서 수정한다. 더미에 없는 `nesting_gap_mm`·`resin_tank_mm3`·`reply_target_business_hours`·`dimension_tolerance`·휴일·`auto_queue_on_paid`는 설계값(`DESIGN_DEFAULTS`)으로 시작한다.

- `PRICING`
  - 마진율 0.35
  - 최소 주문 20,000
  - 반올림 단위 100
  - 수량 할인 구간
  - 견적 유효기간 14일
  - 기본 납기 5영업일
  - `vat_rate` 0.1
  - 동시 적재 간격 `nesting_gap_mm` 5 (동시 적재 공식의 여유 간격)
  - 기본 장비 `default_machine_code` (`SLA_F4`)
- `RAG`
  - `top_k` 5, `clamp_min` 0.8, `clamp_max` 1.5, `default_when_no_match` 1.0
- `DFM`
  - `min_wall_fail_mm` 0.4 (전역 FAIL 기준. WARN은 재질별 `min_wall_mm`)
  - `min_feature_warn_mm` 0.3
  - `overhang_warn_ratio` 0.3
  - 이 셋뿐이다. 빌드 크기 초과·메시 오류·밀폐 공동은 정책 값 없이 장비 빌드 크기·분석 결과로 판정한다
- `REVIEW`
  - 검토 조건 임계값
    - `quote_total_krw_gte` 3,000,000. 견적서 합계 기준. 더미의 `order_amount_krw_gte`에서 가져옴
    - `item_quantity_gte` 100
    - `ai_clarification_max_rounds` 2. 저장 요청·시드는 1~10만 받는다(AI 해석이 읽는 범위). 옛 스냅샷을 읽을 때는 검사하지 않는다
    - 더미의 `lead_time_business_days_lt`는 쓰지 않는다. 납기 검토는 희망 납기 < 예상 납기(품목 최대)로 판정
  - 레진 탱크 용량 `resin_tank_mm3` 5,000,000
  - 주의·금지 키워드 `keywords`·`prohibited_keywords`
  - 검토 회신 목표 시간 `reply_target_business_hours`
  - 사양서 치수 비교 허용 비율 `dimension_tolerance` (±10%). 축마다 max(0.5mm, 비율 × 파일 치수)까지 같은 크기로 본다. 2차 QA 41부터 사양서 치수를 비교하지 않아 쓰지 않는다(키와 운영 화면은 남김)
- `CALENDAR`
  - 영업일 계산에 쓰는 휴일 목록
- `ORDER`
  - `auto_queue_on_paid` (P1, 기본 false)

### 8.4 장비 선택

- MVP는 활성 장비 1대
- 여러 대가 활성이면 `PRICING.default_machine_code`의 장비로 계산하고 리비전 `machine_profile_code`에 기록한다
- 장비별 자동 배정은 범위 밖
- 저장 검증에 "기본 장비가 활성인지"가 들어 있다 (8.2)

### 8.5 레이어 두께

- 선택 가능한 값 = 재질 `sec_per_layer`의 키 ∩ 장비 `layer_heights_mm`
- 생략하면 장비 `default_layer_height_mm` (0.1)
- 그 재질이 기본값을 지원하지 않으면 그 재질이 지원하는 값 중 가장 두꺼운 것 → 기본값이 0.05로 바뀌어도 0.1만 지원하는 재질이 막히지 않음
- 운영자 조정(`adjust`)의 옵션도 같은 검증을 한다
- 고객 화면의 "고정밀(0.05mm)" 옵션은 그 재질이 0.05를 지원할 때만 보여 준다
- 지원하지 않는 값을 보내면 `400 VALIDATION_FAILED`
- 활성 재질은 선택 가능한 값이 1개 이상이어야 한다. 없으면 그 재질의 견적이 전부 실패하므로 정책 저장 때 `400`(`materials.<code>.secPerLayer`, 8.2)
- 계산 순서는 [계산 공식](./pricing-formula.md)

## 9. DB 제약 모음

| 제약 | 목적 |
|---|---|
| `quote_revisions (quote_id, revision_no)` unique | 같은 견적에 같은 리비전 번호 중복 방지 |
| `order_status_events (order_id, seq)` unique | 주문별 이벤트 순번 중복 방지 |
| `orders (quote_id)` unique | 견적서 1장은 주문 1번만 |
| `mesh_analyses (analysis_key)` unique | 같은 분석 결과 중복 저장 방지 |
| `analysis_jobs (file_id)` 부분 unique (`status IN ('QUEUED','RUNNING')`인 행만) | 파일당 진행 중 작업 1개 |
| `quote_items (quote_id, item_no)` unique, `quote_revision_items (quote_revision_id, item_no)` unique. 주문 품목은 `order_items.item_no`가 전체 번호라 전역 unique | 견적·리비전·주문 안 품목 번호 중복 방지 |
| `review_tasks (quote_id)` 부분 unique (`status = OPEN`인 행만) | 한 견적에 열린 검토는 1건만 |
| `exhibits (number)` unique | 작품 번호 중복 방지(숨긴 작품 포함) |
| `user_addresses (user_id)` 부분 unique (`is_default`인 행만) | 회원당 기본 배송지는 하나 |
| `pricing_policies (status)` 부분 unique (`status = ACTIVE`인 행만) | 활성 정책은 최대 1개. 정확히 1개는 초기 데이터 입력과 정책 교체(이전 행 `RETIRED` + 새 행 `ACTIVE`)를 한 트랜잭션에서 처리해 보장 |
| `refresh_tokens`, `user_tokens`, `guest_sessions`, `service_clients`의 `token_hash` unique | 토큰 조회·충돌 방지 |
| `notifications (dedupe_key)` unique | 같은 알림 행 중복 생성 방지 (발송 중복은 7.4) |
| `notifications (created_at, id)` 부분 인덱스 (`status IN ('PENDING','SENDING')`인 행만) | 발송기가 보낼 알림만 빠르게 찾음 (7.4 집기). 보낸 알림이 쌓여도 커지지 않음 |
| `notification_documents (created_at)` | 30일 지난 PDF 저장본 정리 (7.4 PDF 첨부) |
| `outbox_events (available_at)` 부분 인덱스 (`status = 'PENDING'`인 행만) | 발행기가 1초마다 보낼 행만 빠르게 찾음 (3.11 발행기). 보낸 행이 쌓여도 커지지 않음 |
| `uploaded_files (deleted_at)` 부분 인덱스 (`deleted_at IS NOT NULL AND purged_at IS NULL`인 행만) | 원본 삭제 작업이 지울 파일만 빠르게 찾음 (1.3). 지운 파일이 쌓여도 커지지 않음 |
| `quote_revisions (quote_id, id)` unique + `review_tasks`, `orders`의 `(quote_id, quote_revision_id)` → `quote_revisions (quote_id, id)` 복합 FK | 리비전이 실제로 그 견적에 속하는지 DB에서 보장 |
| `quote_items (quote_id, id)` unique + `quote_revision_items`의 `(quote_id, quote_item_id)` → `quote_items (quote_id, id)` 복합 FK. `quote_id`가 리비전의 견적과 같은지는 리비전 생성 트랜잭션에서 확인 | 리비전 품목이 다른 견적의 품목을 가리키지 않음 |
| `uploaded_files`, `quotes`의 소유자 CHECK | 회원 또는 비회원 세션 중 정확히 하나 |
| `quote_items.quantity`, `quote_revision_items.quantity` CHECK (1 ~ 10,000) | 수량 범위 |
| `quote_items.item_no` CHECK (1 ~ 99) | 품목 번호 범위 (주문 품목 번호 2자리) |
| `order_status_events`: 되돌림(`is_rollback`)이면 `fault` NOT NULL | 되돌림은 귀책 필수 |
| `order_status_events`: `fault = CUSTOMER`면 `remake_charge_krw`·`remake_due_date` 둘 다 NOT NULL, 그 밖이면 둘 다 NULL | 고객 귀책 재견적만 청구액·새 납기를 가짐 |
| `quotes (spec_file_id)` unique (null 제외) | 사양서 파일은 견적 1건 전용 |
| 견적 생성·품목 추가·가져오기 시 견적·품목 파일·사양서 소유자 일치 검증 | 소유가 갈리지 않음 |
| `order_status_events` UPDATE·DELETE 차단 트리거 | append-only |
| `model_jobs`: `kind = GENERATE`이면 `source_file_id`·`source_job_id` 둘 다 NULL, 아니면 둘 중 정확히 하나만 NOT NULL (CHECK 2개) | 생성은 원본 없이, 편집은 올린 파일 또는 다 만든 작업 하나를 원본으로 |
| `model_jobs (customer_id)` 부분 unique (`status`가 `SUCCEEDED`·`FAILED`·`CANCELED`가 아닌 행만) | 고객당 진행 중 작업 1개 (GPU 1장을 나눠 씀) |

## 10. 자연어 3D 작업

구현: S15P31D110-174. 자연어 3D 생성·형태 편집·정밀 편집의 작업 상태를 둔다. 형상 분석(`analysis_jobs`)과 의미가 달라 따로 둔다: 입력이 업로드 파일이 아니라 계획(JSON)이고, GPU 단계와 CPU 단계를 차례로 거친다. 구성 간 계약은 [자연어 3D 연동 계약](./ai/213-nl3d-contract.md) 4장.

### 10.1 `model_jobs`

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | UUIDv7 |
| `public_id` | varchar(24) unique | `mjb_…` 고객 API용 |
| `customer_id` | uuid FK `users` | 회원 고객만 |
| `kind` | enum `model_job_kind` | `GENERATE`·`SHAPE_EDIT`·`PRECISE_EDIT` |
| `source_file_id` | uuid FK `uploaded_files` | 편집 원본 `MODEL` 파일. 생성이면 NULL (CHECK) |
| `source_job_id` | uuid FK `model_jobs` | 다 만든 내 작업의 결과(`result.stl`, mm)를 다시 고칠 때 그 원본 작업(178, 계약 8.2). 편집은 `source_file_id`와 이것 중 정확히 하나, 생성이면 둘 다 NULL (CHECK) |
| `interpretation_id` | varchar(64) | AI 해석 추적용 |
| `plan` | jsonb | 고객이 확정한 계획 (계약 3장 형식) |
| `output` | jsonb | `maxDimensionMm`(생성), `minWallMm`(기본 0.6) |
| `status` | enum `model_job_status` | `WAITING_GPU` → `GPU_RUNNING` → `WAITING_CPU` → `CPU_RUNNING` → `SUCCEEDED`·`FAILED`·`CANCELED` |
| `stage` | varchar(32) | 화면 진행 단계 (계약 4.2) |
| `attempt_id`·`attempts`·`lease_until` | uuid·int·timestamptz | 지금 단계를 점유한 실행(점유할 때마다 새로 발급하는 펜싱 토큰), 그 단계의 실행 횟수(최대 3), 점유 만료(GPU 90초, 하트비트로 연장). 단계가 바뀌면 비우고 횟수를 0으로 |
| `gpu_output` | jsonb | GPU 단계 결과: 보고한 `attemptId`(재전송 판별), `seed`, `mmPerUnit`(형태 편집), `files`(`baked.glb`·`concept.png`의 키·크기), `timingSeconds` |
| `result` | jsonb | CPU 단계 결과 (계약 7.1). 고객 응답에는 공개 항목만 |
| `failure` | jsonb | 실패 (계약 7.2). `code`·`message`·`retryable`·공개 `details`, 내부용 `attemptId`·`detail`(워커 원문) |
| `result_file_id` | uuid FK `uploaded_files` | 고객이 확정해 등록한 결과 파일 (175) |
| `demo` | boolean | 마스터 모드로 접수한 작업(10.2). 워커 대신 서버가 정한 시간 뒤 관리자 모델로 끝낸다. 기본 false |
| `job_deadline_at` | timestamptz | 접수 + 30분. 넘으면 감시기가 `TIMEOUT` |
| `created_at`·`updated_at`·`finished_at` | timestamptz | |
| `started_at` | timestamptz | 워커가 처음 점유한 시각(생성·형태 편집은 GPU, 정밀 편집은 CPU). 다시 점유해도 `COALESCE`로 유지. 화면 경과 시간용 (S15P31D110-244) |

- 인덱스: `(customer_id, created_at)`, GPU 대기 작업 찾기용 부분 인덱스 `(created_at) WHERE status = 'WAITING_GPU'`.
- 정밀 편집만인 작업은 접수 트랜잭션에서 `outbox_events`에 `MODEL_JOB_CPU_REQUESTED`(`payload.jobPublicId`)를 함께 만든다. 형상 분석 발행기는 `ANALYSIS_REQUESTED`만 집으므로 섞이지 않는다. CPU 발행기(212 2차)는 `WAITING_CPU`·`CPU_RUNNING` 작업의 해당 이벤트만 CPU 전용 `PUBSUB_MODEL_JOB_TOPIC_ID`로 보낸다(취소·종료 작업 제외). 형상 분석의 `last_published_at`은 CPU 테이블에 추가하지 않으며 발행 시각은 outbox에만 기록한다.
- GPU 결과가 보고되면(`complete`) 같은 트랜잭션에 `WAITING_CPU`로 바꾸고 같은 outbox 이벤트를 만든다.
- Python CPU 워커는 별도 구독 `PUBSUB_MODEL_JOB_SUBSCRIPTION_ID`를 Pull한다. `attempts < 3`·마감 전 `WAITING_CPU`를 원자 점유하고 새 attempt/90초 점유/최초 started_at을 저장한다. 하트비트는 20초, 결과 저장은 같은 attempt·CPU_RUNNING·살아 있는 점유·마감 전 조건이다. 점유·단계·종료/재대기 커밋에서 `model_job_events`를 알리고 **DB 확정 후 ACK**한다.
- 일시 오류는 같은 SQL 문장에서 작업을 재대기시키고 outbox `PENDING`·1분 뒤 발행을 기록한다. 재예약 표시는 이미 배달된 중복 메시지도 즉시 재점유하지 못하게 한다. 로컬 개발 모드는 outbox의 발행 상태/횟수/발행 시각을 유지하고 예약 시각·오류만 갱신한다. 마이그레이션은 추가하지 않았다.
- 감시기(15초): 접수 후 30분 넘김 → `TIMEOUT`, 점유 기한 + 15초 지남 + 3회 실행 → `WORKER_LOST`, 점유 기한 + 15초 지남 + 시도 남음 → 대기로 되돌림(CPU였으면 같은 문장에서 outbox를 다시 `PENDING`). [API 14.2](./api.md)
- 접수 때 GPU 대기열(`WAITING_GPU`+`GPU_RUNNING`)이 10건이면 생성·형태 편집을 거절한다(`429 RATE_LIMITED`, `details.reason: QUEUE_FULL`·`details.queued`).
- 상태·진행 단계가 바뀌면 `pg_notify('model_job_events', public_id)`. 고객 SSE(`GET /model-jobs/{jobId}/events`)가 받는다.
- 결과 파일은 Object Storage `model-jobs/{publicId}/{attemptId}/…`에 두고 DB에는 키만 둔다(시도별로 섞이지 않게). 고객이 확정하면 `result.stl`을 새 `MODEL` 파일로 등록한다(원본을 덮어쓰지 않음, 175).

### 10.2 `master_mode_settings`

말로 만들기 마스터 모드 설정 한 줄(`id = 1` CHECK). [API 14.3](./api.md)

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | smallint PK | 늘 1 |
| `enabled` | boolean | 켜짐 |
| `delay_seconds` | int | 결과까지 기다릴 초 (5~600, 기본 60) |
| `subject_ko` | varchar(40) | 확인 카드 · 요약 · 모델 칩 · 등록 파일 이름에 보일 이름 |
| `customer_ids` | uuid[] | 시연 결과를 받을 고객 계정 |
| `source_file_id` | uuid FK `uploaded_files` | 관리자 소유 분석용 `MODEL` 파일(`upload_key`가 `master-mode-source:`로 시작). 형상 분석 결과를 고객 복사본이 재사용한다 |
| `preview_key` | varchar(64) | 화면 미리보기 `master-mode/<32hex>.glb` |
| `model_name` | varchar(255) | 올린 파일 이름 |
| `mesh` | jsonb | 서버가 STL에서 잰 `bboxMm`·`volumeMm3`·`triangleCount`·`components` |
| `dfm_check_enabled` | boolean, 기본 `true` | 견적 DFM 검증. `false`면 모든 고객의 새 견적 계산에서 제작 검사 6개를 `PASS`로 둔다(마스터 모드 켜짐과 별개, API 14.3) |
| `updated_by`·`updated_at` | uuid FK `users`·timestamptz | |

- 시연 작업은 접수 때 `gpu_output.demo`(`sourceFileId`·`previewKey`·`delaySeconds`·`mesh`)를 남겨, 진행 중에 모델을 바꿔도 그 값으로 끝낸다.
- 고객이 시연 결과를 확정한 파일은 `upload_key`를 `master-mode-result:{결과 키}`로 둔다. 견적 계산은 이 표시로 제작 검사를 모두 통과로 두고 모델 사유의 운영자 확인을 뺀다.

## 11. 작품 안내·주문

구현: S15P31D110-304·359. 정의서 밖 추가 기능. 번호로 작품 설명과 녹음을 듣고, 사진·3D 모델을 보고, 회원 고객은 기본 조건으로 견적을 만든다([API 15장](./api.md#15-작품-안내주문)). 견적·주문 테이블과 외래 키로 잇지 않는다: 주문하기는 모델을 고객 `uploaded_files` 행으로 복사해 보통 견적을 만든다.

### 11.1 `exhibits`

| 컬럼 | 타입 | 설명 |
|---|---|---|
| `id` | uuid PK | UUIDv7 |
| `public_id` | varchar(24) unique | `exh_…` 운영 API용 |
| `number` | int unique | 작품 번호 1~9999(앱 검증). 숨긴 작품 번호도 다시 쓰지 않는다 |
| `title` | varchar(200) | |
| `artist` | varchar(100) | 작가(앱 검증 1~100자). 작자 미상이면 NULL (S15P31D110-374) |
| `description` | text | 설명 글(앱 검증 5000자) |
| `audio_key` | varchar(64) | Object Storage `exhibits/<32자리 16진수>.mp3`. 아직 안 올렸으면 NULL |
| `image_key` | varchar(64) | 사진 1장 `exhibits/<32자리 16진수>.jpg\|png\|webp`. NULL이면 없음 |
| `model_key` | varchar(64) | 3D 모델 `exhibits/<32자리 16진수>.stl\|obj`(mm, 출력 크기 그대로). NULL이면 주문 불가 |
| `default_material_code` | varchar(32) | 주문하기 기본 재질. NULL이면 기본 조건 없음(주문 불가). 저장 때 활성 정책으로 검사, 외래 키 없음 |
| `default_finish_codes` | varchar(32)[] | 기본 선택 후공정(필수 후공정 제외), 기본 `{}` |
| `default_layer_height_mm` | numeric(4,2) | NULL이면 장비 기본값 |
| `rights_note` | text | 저작권 확인 근거 |
| `rights_confirmed_at` | timestamptz | 저작권 확인 시각. NULL이면 주문 불가 |
| `hidden_at` | timestamptz | 숨긴 시각. NULL이면 공개. 물리 삭제 대신 쓴다 |
| `created_at`·`updated_at` | timestamptz | |

- 음성·사진·모델은 서명 PUT으로 최종 키에 바로 올린다(복사 없음). `complete`가 형식·크기를 확인한 뒤에만 `*_key`를 바꾼다.
- `exhibits/`는 고아 객체 정리(3.14) 접두어가 아니다. 연결하지 않은 업로드와 교체된 옛 파일은 남는다.
- 주문하기는 `model_key`를 `files/…`로 복사해 고객 `uploaded_files` 행(`upload_key` = 원본 `model_key`)을 만든다. 같은 고객·같은 `model_key`의 지우지 않은 행이 있으면 다시 쓴다(고객·모델별 advisory lock으로 직렬화). 지워질 수 있는 것은 고객 복사본뿐이고 작품 원본은 그대로다.
