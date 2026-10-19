# API 설계서 v1.0

- 버전: **v1.0** (2026-10-19 확정, 개발 기준선). 이후 변경은 v1.x, 구조 변경은 v2.0 / 필드 단위 상세는 OpenAPI에서 확정하며 이 문서와 같은 버전을 씀
- 근거: 요구사항 정의서 v1.0 (5장 기능, 8장 상태 모델, 9.4 API 규칙), [ERD 설계서](./erd.md), 팀 결정표(2026-10-14)
- 범위: 엔드포인트 목록, 권한, 핵심 요청·응답, 내부 계약. 필드 단위 상세는 2주차 OpenAPI에서 확정
- 업무 규칙 결정(R1~R4), 기본값, 기업 승인 필요 항목은 [ERD 0장](./erd.md#0-결정-사항승인-필요-항목) 참고

## 0. 공통 규칙

| 항목 | 규칙 |
|---|---|
| 기본 경로 | `/api/v1` |
| 형식 | JSON, 필드는 camelCase, enum은 UPPER_SNAKE_CASE |
| 인증 | 사용자: `Authorization: Bearer <accessToken>` (JWT 15분, `sub`는 사용자 `publicId`, `tokenVersion` 포함) + refresh 토큰은 httpOnly·Secure·SameSite=Strict 쿠키(`/api/v1/auth` 경로 한정, 14일, 교체형) + 신뢰 기기 쿠키(같은 속성, 90일, 로그인 실패 제한용) / 외부 시스템: `Authorization: Bearer <serviceToken>` + 허용 범위(`scopes`) |
| 요청 주체 | `Authorization` 헤더가 있으면 **회원으로만** 판단하고 비회원 쿠키는 무시. 비회원 쿠키는 로그인하지 않은 요청과 가져오기(`/guest-session/*`)에서만 사용 |
| 인증 가드 | 요청마다 사용자의 `status`(=`ACTIVE`)·`deleted_at`·`tokenVersion`을 확인(짧은 캐시) → 비활성·강등·탈퇴가 즉시 반영. 쓰기 요청은 업무 트랜잭션 안에서 한 번 더 확인(아래 동시성) |
| 로그인 | 비회원은 파일 업로드·견적 확정까지 가능(임시 세션 쿠키). 검토 요청·장바구니·구매·주문은 로그인 필요 (R4, 2.10 참고) |
| 식별자 | 내부 UUID는 노출하지 않음. 견적·주문은 `quoteNo`, `orderNo`, `itemNo`(번호는 최소 4자리, 하루 9,999를 넘으면 자릿수 확장). 업무 번호가 없는 리소스(파일, 사용자, 검토 건, 서비스 클라이언트)는 `publicId`(예: `fil_8Kd2xQ`). 업무 번호는 순번이라 추측 가능하므로 **모든 요청에서 소유·권한을 먼저 확인하고 남의 것은 항상 `404`**(존재 여부를 409 등으로 드러내지 않음) |
| 금액 | 정수(원) + 상위 객체에 `currency`. 합계는 64비트 정수 범위 |
| 단위 | 길이 mm, 부피 mm³, 면적 mm², 시간 초 (화면 변환은 프론트) |
| 일시 | ISO 8601 UTC (`2026-10-20T01:30:00Z`). `occurredAt`은 외부 시스템만 직접 보내고(서버 시각 + 5분보다 미래면 `400`), 그 외 요청은 서버 시각 |
| 목록 | `?page=1&size=20` → `{ items, page, size, total }` |
| 에러 | `{ "error": { "code", "message", "details" } }` (9.4) |
| 상태 변경 | 생성·수정은 리소스 경로, 상태 전이·행위는 하위 동사 경로 (`/finalize`, `/approve`) |
| 처리 순서 | **인증·허용 범위 → 소유 확인(남의 것은 404) → 멱등성 키 조회 → 요청 검증 → 상태 검사·업무 처리** (모든 엔드포인트 공통). 소유는 대상 행을 잠그거나 조건부로 갱신할 때 한 번 더 확인(그 사이 가져오기로 소유자가 바뀌었으면 404). 잠금 순서는 [ERD 공통 규칙](./erd.md) |
| 멱등성 | `Idempotency-Key` 헤더. 키는 요청 주체(회원·비회원 세션·외부 시스템)별로 구분. **필수**: `POST /orders`, 외부 시스템의 모든 상태 변경. **권장**: `POST /quotes/{quoteNo}/finalize`, `POST /quotes/{quoteNo}/revisions`. 응답 기록은 업무 트랜잭션 안에서 저장(원자적). 같은 키 + 같은 메서드·경로·본문이면 처음 응답 반환, 하나라도 다르면 `409 IDEMPOTENCY_KEY_REUSED`, 처리 중이면 `409 IDEMPOTENCY_KEY_IN_PROGRESS`. **저장하는 응답은 2xx와 본문만으로 결정되는 형식 오류(400)뿐**이고, 상태·시점에 따라 달라지는 응답(401·404·409·410·422, 비활성 재질·미래 시각 같은 400)은 저장하지 않음(재시도 시 다시 판단). 저장된 응답을 돌려줄 때는 `Idempotent-Replayed: true` 헤더. 자세한 규칙은 [ERD 4.2](./erd.md#42-결제-기록외부-연동알림발번) |
| 동시성 | 상태를 바꾸는 요청은 대상 행을 잠그거나 현재 상태를 조건으로 거는 한 문장으로 변경. 이미 다른 요청이 처리했으면 `409`. **회원·운영자·관리자의 모든 쓰기 요청**은 요청자 행을 공유 잠금으로 잡고 계정 상태·역할·`tokenVersion`을 다시 확인(탈퇴·비활성화·강등과 동시 진행 방지, 어긋나면 `401 UNAUTHORIZED`). 사용자 관리 요청은 활성 관리자 행 전체 잠금으로 대신 |
| 호출 제한 | 공개 인증 API(가입·로그인·재설정·초대 수락, 로그인은 IP·(이메일, IP)·이메일·기기 단위 실패 제한, 이메일 단위는 신뢰 기기 제외), 비회원 세션 시작(IP 기준), 업로드 URL 발급, 견적 생성(하루 회원 100건·비회원 세션·IP 50건, 버린 견적 포함), 미리보기(`estimate`), AI 해석에 IP·계정·비회원 세션 기준 제한 → `429 RATE_LIMITED`. 카운터는 API 인스턴스가 함께 보는 DB(`rate_limit_counters`)에서 셈, IP·이메일은 서버 비밀 키 HMAC으로 해시 |
| 파일 저장소 | 운영: KakaoCloud Object Storage / 로컬: MinIO (S3 호환). 경로: `uploads/`(서명 PUT 임시, 1일 뒤 자동 삭제), `files/`(불변 원본), `analyses/`(공유 출력용 파일) |
| SSE | 브라우저 기본 `EventSource`는 Authorization 헤더를 못 붙이므로 fetch 기반 클라이언트 사용. 회원은 Authorization 헤더, 비회원은 세션 쿠키. 서버 간 전달은 `pg_notify('quote_events')` 한 채널 → API가 여러 대여도 전달됨 |

## 1. 핵심 흐름

```mermaid
sequenceDiagram
    autonumber
    participant FE as 프론트
    participant API as NestJS API
    participant OS as Object Storage
    participant PS as Pub/Sub
    participant W as Python 워커 (별도 VM)
    participant MES as MES (외부)

    FE->>API: POST /files/upload-url
    API-->>FE: uploadUrl(서명 PUT, 임시 키), fileId
    FE->>OS: PUT 파일 (uploads/)
    FE->>API: POST /files/{fileId}/complete
    API->>API: UPLOADING → UPLOADED 조건부 갱신 (이긴 요청만 진행)
    API->>OS: 임시 객체 크기 확인(HEAD) → 새 불변 키(files/{임의 값})로 복사 → 다시 확인
    API->>API: storage_key + analysis_jobs + outbox_events 저장 → 커밋 → 임시 키 삭제
    par 분석 (견적 작성과 동시에 진행)
        API->>PS: 발행기가 분석 요청 발행
        W->>PS: Pull
        W->>W: DB에서 작업 점유(커밋) → ACK
        W->>OS: 불변 키 읽기 (sha256 계산)
        W->>W: 측정 → 결과 저장 + pg_notify (한 트랜잭션)
        W-->>API: NOTIFY → 한 인스턴스가 후처리(임베딩·알림)
        API-->>FE: SSE QUOTE_UPDATED (견적이 이미 있으면)
    and 견적 작성
        FE->>API: POST /quotes (파일 + 사양서) → DRAFT
        FE->>API: POST /quotes/{quoteNo}/interpret → 옵션 제안
        loop 분석이 QUEUED·RUNNING인 동안 3초마다
            FE->>API: GET /quotes/{quoteNo} (알림 유실 대비)
        end
    end
    FE->>API: POST /quotes/{quoteNo}/estimate → 미리보기 (저장 안 함)
    FE->>API: POST /quotes/{quoteNo}/finalize → QUOTED 또는 IN_REVIEW
    FE->>API: POST /cart/items (선택)
    FE->>API: POST /orders (Idempotency-Key)
    API-->>FE: orderNo (RECEIVED, UNPAID)
    Note over API: 운영자: 검토 시작 → (고액이면 검토 승인) → 결제 확인 → 제작 투입(QUEUED)
    MES->>API: GET /orders?itemStatus=QUEUED
    MES->>API: GET .../production-file → 출력 파일(mm)
    MES->>API: POST .../items/{itemNo}/status-events (PRINTING) → 201 받은 뒤 출력 시작
    MES->>API: POST .../items/{itemNo}/status-events (COMPLETED)
    MES->>API: POST /orders/{orderNo}/status-events (SHIPPED)
```

- 견적서 1장 = 3D 파일 1개 + 옵션 (기업 승인 필요). 한 파일로 견적을 여러 장 받을 수 있음
- 옵션을 고르는 동안은 저장하지 않는 미리보기(`estimate`)로 실시간 계산
- 결제: 주문 생성 시 `UNPAID` → 운영자가 결제 확인 → `PAID` (정의서 8.4, R1). `REVIEWING → QUEUED`는 `PAID`일 때만 (팀 결정)

## 2. 엔드포인트 목록

권한 표기: **G** 비회원(본인 세션 것만) · **C** 고객(본인 것만) · **O** 운영자 · **A** 관리자 · **S** 외부 서비스 토큰(허용 범위 안에서) · **공개** 로그인 불필요

### 2.1 인증·회원

| 메서드 | 경로 | 설명 | 권한 | 우선 |
|---|---|---|---|---|
| POST | `/auth/signup` | 이메일·비밀번호 가입 (역할 CUSTOMER 고정, 이메일은 공백 제거·소문자로 정규화). 이미 있는 이메일이면 `409 EMAIL_ALREADY_EXISTS`(기본값으로 정한 예외). 응답에 비회원 세션의 가져올 수 있는 파일 수 포함 | 공개 | P0 |
| POST | `/auth/login` | `ACTIVE` 계정만. 비밀번호가 틀리거나 계정이 `ACTIVE`가 아니면 계정 존재 여부와 무관하게 같은 `401 INVALID_CREDENTIALS`(실패로 셈). 실패 제한(계정은 잠그지 않음): IP·(이메일, IP) 단위로 한도를 넘으면 최대 5분 `429 RATE_LIMITED`. 이메일 단위 한도를 넘으면 **신뢰 기기 쿠키**(전에 이 계정으로 로그인에 성공한 브라우저, 계정 `publicId`·`tokenVersion`에 묶임)가 없는 시도만 `429`. 실패 수는 비밀번호 확인 전에 먼저 올림(동시 요청으로 한도를 넘기지 못함). 성공 시 accessToken + refresh 쿠키 + 신뢰 기기 쿠키, 비회원 세션의 가져올 수 있는 파일 수 포함 | 공개 | P0 |
| POST | `/auth/refresh` | accessToken 재발급 + refresh 토큰 교체(로그인 묶음 행을 잠그고, 묶음이 폐기됐으면 `401 UNAUTHORIZED`). 토큰의 발급 시점 `tokenVersion`이 현재 값과 다르면(비밀번호 재설정·역할 변경 등과 동시에 발급된 토큰 포함) 그 묶음 폐기 → `401 UNAUTHORIZED`. 이미 교체에 쓴 토큰이 30초 안에 다시 오면(탭 동시 갱신) 폐기하지 않고 `401 REFRESH_TOKEN_ROTATED` → 프론트가 한 번 다시 시도. 이 유예는 **토큰당 1번**이고, 또 오거나 30초가 지나 다시 오면 탈취로 보고 그 로그인 묶음 전체 폐기 → `401 UNAUTHORIZED`. 유예 안에서도 새 토큰은 주지 않으므로, 첫 응답이 유실돼 쿠키가 바뀌지 않았다면 다시 로그인해야 함(보안 우선, 기본값 — ERD 0장) | 공개 | P0 |
| POST | `/auth/logout` | 현재 refresh 토큰의 로그인 묶음(`family_id`) 전체 폐기(묶음 행을 잠가 동시 교체로 새로 생긴 토큰까지 막음). 이미 교체에 쓴 토큰으로 와도 같은 묶음을 끊음(탈취한 쪽이 먼저 교체했어도 함께 끊김) | C O A | P0 |
| POST | `/auth/accept-invite` | 초대 토큰 + 비밀번호 → `INVITED` 계정만 `ACTIVE`. 토큰이 무효·만료·사용됨이거나 계정이 `INVITED`가 아니면 `400 TOKEN_INVALID` | 공개 | P0 |
| GET | `/me` | 내 정보 | C O A | P0 |
| PATCH | `/me` | 이름·회사명·연락처 수정 | C O A | P1 |
| DELETE | `/me` | 탈퇴 `{ password }` (현재 비밀번호 재확인, 틀리면 `401 INVALID_CREDENTIALS`이고 로그인 실패로 셈. 사용자 행 배타 잠금 후 확인, 개인정보 익명화, 주문 품목이 참조하지 않는 견적의 고객 원문(리비전 원문·AI 호출 기록 포함) 비움, 주문 품목도 주문된 견적의 현재 사양서도 아닌 회원 파일은 종류와 상관없이 원본 삭제, 보내지 않은 알림 취소, `tokenVersion` +1, 주문 기록 유지). 끝나지 않은 주문이나 환불 대기(`REFUND_REQUESTED`) 주문이 있으면 `409 ACCOUNT_HAS_ACTIVE_ITEMS`. 검토 중 견적은 자동 철회. 모든 토큰 폐기 | C | P1 |
| POST | `/auth/password-reset` | 재설정 메일 요청: 이메일이 있든 없든 같은 `202` 응답(`ACTIVE` 계정에만, 이메일당 시간당 3번까지 실제 발송) / 토큰으로 변경: 무효면 `400 TOKEN_INVALID`. 변경되면 모든 refresh 토큰 폐기, 재설정을 끝낸 브라우저에 신뢰 기기 쿠키를 새로 발급 | 공개 | P1 |
| POST | `/guest-session` | 비회원 세션 시작: 유효한 세션 쿠키가 있으면 그대로 돌려주고, 없으면(만료·닫힘 포함) 새로 만들어 쿠키 발급. 프론트는 첫 업로드 전에 한 번만 부름(여러 파일을 동시에 올리기 전, 탭 사이에서도 Web Locks로 하나만). Authorization이 있으면 아무것도 하지 않고 `204` | 공개 | P0 |
| GET | `/guest-session/claimable` | 현재 비회원 세션의 가져올 수 있는 3D 파일 목록(업로드가 끝났고 삭제되지 않은 파일만, 파일마다 그 파일을 쓰는 견적 포함). 사양서는 목록에 없고 견적과 함께 옮겨짐 | C | P0 |
| POST | `/guest-session/claim` | `{ fileIds }` 고객이 고른 **파일과 그 파일을 쓰는 세션의 견적 전부**를 내 계정으로 가져옴(파일 행 잠금 후 소유 확인). 세션이 만료됐거나 닫혔으면(쿠키가 없거나 모르는 토큰이어도) `409 GUEST_SESSION_NOT_CLAIMABLE`, 고른 파일이 삭제됐으면 `410 FILE_DELETED`, 아직 `UPLOADING`이면 `409 FILE_NOT_READY`. 사양서 파일을 직접 고르면 `400 VALIDATION_FAILED` | C | P0 |

- 가져오기는 `CUSTOMER` 역할만(권한 C). 운영자·관리자 계정은 역할 검사에서 `403`

### 2.2 파일·형상 분석

| 메서드 | 경로 | 설명 | 권한 |
|---|---|---|---|
| POST | `/files/upload-url` | `{ fileName, sizeBytes, kind: MODEL\|SPEC_DOC, unit }` → 임시 키에 대한 서명 PUT URL (5분, 가능하면 크기 고정 서명, `Content-Type`을 형식별 값으로 서명에 고정). 형식이 `MODEL`은 STL·OBJ, `SPEC_DOC`은 PDF·PNG·JPG가 아니면 `400 UNSUPPORTED_FILE_FORMAT`, 100MB 초과면 `413 FILE_TOO_LARGE`. 비회원 파일 20개 상한을 넘으면 `429`(`details.reason: GUEST_FILE_LIMIT`). 비로그인이면 유효한 비회원 세션 쿠키가 있어야 함(없으면 `401 GUEST_SESSION_REQUIRED` → `POST /guest-session` 후 다시 요청). 여기서 세션을 만들지 않음 | G C |
| POST | `/files/{fileId}/complete` | 업로드 완료 통보. 아래 순서로 처리. 다시 호출하면 저장소를 건드리지 않고 **파일 상태와, 있으면 분석 작업**을 반환(사양서는 작업 없음). 크기·형식으로 거절된 파일이면 처음과 같은 `413`/`400`, 1시간 정리로 삭제됐으면 `410 FILE_DELETED` | G C |
| GET | `/files/{fileId}` | 파일 상태 (거절된 파일은 `rejectReason`) | G C O A |
| GET | `/files/{fileId}/analysis` | 분석 작업 상태 + 가장 최근 계산 가능한 결과. 계산 가능한 결과가 없으면 가장 최근 성공 결과의 측정값(바운딩박스 등)을 `computable: false`로 함께 반환 → 수리에 실패한 메시도 3D 미리보기에 치수를 보여 줌(F1-02) | G C O A |
| GET | `/files/{fileId}/download-url` | 3D 뷰어·사양서 확인용 서명 GET URL (5분, 불변 키, 응답 헤더를 형식별 `Content-Type`과 `Content-Disposition: attachment`로 지정 → 올린 파일이 저장소 도메인에서 웹 페이지로 열리지 않음). 원본이 삭제된 파일은 `410 FILE_DELETED` | G C O A |
| POST | `/files/{fileId}/reanalyze` | 분석이 `WORKER_ERROR`·`QUEUE_TIMEOUT`으로 실패하고 계산 가능한 결과가 없는 자기 파일 다시 분석 (파일당 하루 3번, 초과 시 `429`). 그 외 상태면 `409 ANALYSIS_NOT_RETRYABLE` | G C |
| POST | `/admin/files/{fileId}/reanalyze` | 운영자 재분석 (워커 수정 후 등). 업로드가 끝나(`storage_key` 있음) 원본이 남아 있는 `MODEL` 파일만(사양서는 고객 경로와 같이 `404`, 그 외는 `409 ANALYSIS_NOT_RETRYABLE` / `410 FILE_DELETED`) | O A |

**`complete` 처리 순서**
1. 주체 행(사용자·비회원 세션) 공유 잠금 → `UPLOADING → UPLOADED` 조건부 갱신(`deleted_at IS NULL`)으로 파일 행을 잠금 → 이긴 요청만 진행, 진 요청·재호출은 상태로 판단(거절된 파일 → 처음과 같은 `413`/`400`, 그 밖에 삭제된 파일 → `410`, 업로드 완료 → 파일 상태 + 있으면 작업)
2. 임시 객체 크기를 HEAD로 먼저 확인 → 100MB 초과면 복사하지 않음. 통과하면 **매번 새로 만든 불변 키**(`files/{임의 값}`, 경로에 내부 id 없음)로 서버 측 복사하고 복사본의 크기·확장자를 다시 확인. HEAD는 시간 제한 5초, 복사는 30초(넘으면 롤백 + `503 STORAGE_UNAVAILABLE`·`Retry-After`, 파일은 `UPLOADING`으로 남아 다시 호출 가능). 임시 객체가 없으면(PUT이 안 끝남) 롤백 + `409 UPLOAD_NOT_FOUND`. 크기·형식이 어긋나면 같은 트랜잭션에서 파일을 `INVALID` + `rejectReason` + `deleted_at`으로 커밋(`storage_key` 없음)하고 임시 키·복사본을 즉시 삭제 → `413 FILE_TOO_LARGE` / `400 UNSUPPORTED_FILE_FORMAT`
3. 같은 트랜잭션에서 `storage_key`·`size_bytes` 기록 + `MODEL`이면 분석 작업·outbox 생성 → 커밋 → 임시 키 삭제
4. 커밋 전에 실패하면 전부 롤백 → 파일은 `UPLOADING`으로 남아 다시 호출 가능
5. 이후 모든 읽기는 불변 키만 → 같은 서명 URL로 다시 올려도 원본은 바뀌지 않음

```json
GET /files/fil_8Kd2xQ/analysis

{
  "status": "SUCCEEDED",
  "attempts": 1,
  "measuredTarget": "ORIGINAL",
  "repairStatus": "NOT_NEEDED",
  "bboxMm": { "x": 40.0, "y": 20.0, "z": 30.0 },
  "volumeMm3": 9062.0,
  "isWatertight": true,
  "isManifold": true,
  "hasSelfIntersection": false,
  "computable": true
}
```

- `status`: `QUEUED` · `RUNNING` · `SUCCEEDED` · `FAILED`. `FAILED`면 `failureReason`(`PARSE_ERROR` · `WORKER_ERROR` · `QUEUE_TIMEOUT`)과 고객용 안내 문구 포함
- **계산 가능한 결과**: `SUCCEEDED`이면서 수리에 실패하지 않은 결과. 수리 실패(세 조건 중 하나라도 남음)는 `SUCCEEDED`여도 계산하지 않고 검토로 보냄
- **3D 뷰어 첫 표시 목표 3초**(정의서 11장): 100MB 원본을 그대로 내려받으면 맞추기 어려우므로 방식(프론트 점진 로딩 / 워커가 경량 미리보기 메시 생성)은 프론트와 정함(ERD 6장 팀 확인 10)
- **정상 목표와 장애 상한은 다름**: 정상 처리 목표는 10MB 이하 파일 기준 업로드 완료부터 견적 미리보기까지 30초(정의서 비기능 요구). 아래 기한(30분·15분·90분)은 워커 장애 때 흐름이 영영 멈추지 않게 하는 상한
- **고객 안내** (계산 가능한 결과가 아직 없는 파일에서만. 이미 결과가 있으면 운영자 재분석 중이어도 견적은 그대로 쓰므로 안내하지 않음): 분석이 60초를 넘으면 "평소보다 오래 걸리고 있어요. 화면을 닫아도 분석은 계속되고, 견적 목록에서 이어서 볼 수 있어요"를 보여 줌(재조회는 계속). `QUEUE_TIMEOUT`·`WORKER_ERROR`로 끝나면 "분석하지 못했어요" + 재분석 버튼(하루 3번) + 그대로 검토를 요청할 수 있다는 안내(비회원은 "로그인하고 이 파일을 가져온 뒤 검토 요청"). `PARSE_ERROR`면 파일을 다시 올려 달라는 안내(비회원은 실패한 파일도 20개 상한에 포함된다는 안내 함께). 수리 실패(분석은 끝났지만 계산 불가)면 "자동 견적이 어려운 형상이에요. 검토를 요청하면 운영자가 확인해요"(비회원은 로그인하고 이 파일을 가져온 뒤)
- **기한** (견적 흐름이 멈추지 않도록)
  - 한 번도 처리되지 못하고 30분이 지나면 `QUEUE_TIMEOUT`
  - 시도당 실행 시간 15분, 시도 3번을 다 쓰면 `WORKER_ERROR`
  - 작업 전체 기한 90분이 지나면 점유 연장이 멈추고 점유도 그 시각에 만료(점유·시도 기한은 전체 기한을 넘지 않음) → 감시기가 `FAILED` 처리(워커가 점유한 채 죽은 경우 포함)
- **재분석**: 진행 중 작업이 있으면 `409 ANALYSIS_IN_PROGRESS`. 같은 분석기 버전·설정이면 기존 결과를 재사용하므로 결과가 같음. 재분석이 실패해도 기존 결과는 유지(성공 결과가 있는 파일은 `INVALID`가 되지 않음). 성공하면 `INVALID`였던 파일도 `UPLOADED`로 복구
- 재사용: 워커가 불변 키의 sha256을 직접 계산해, sha256 + 단위 + 분석기 버전 + 설정 해시가 같은 성공 결과가 있으면 측정을 건너뛰고 연결. `reused` 표시는 운영자·관리자 응답에만 포함
- STL/OBJ 파싱 실패(`PARSE_ERROR`)는 파일 `INVALID`(그 파일에 성공 결과가 한 번도 없을 때만. 업로드 직후 분석이든 재분석이든 같음) → 견적 생성·미리보기·확정 불가(`422 FILE_INVALID`), 재업로드 안내
- 사양서(`SPEC_DOC`) 파일은 분석하지 않음 → `GET /files/{fileId}/analysis`·`reanalyze`는 `404`
- 업로드 URL을 받고 1시간 안에 `complete`되지 않은 `UPLOADING` 파일은 정리(`deleted_at`, 비회원 파일 자리도 풀림). 그 뒤 온 `complete`는 `410 FILE_DELETED`. `uploads/` 경로 객체는 1일 뒤 자동 삭제

### 2.3 재질·후공정 조회

| 메서드 | 경로 | 설명 | 권한 |
|---|---|---|---|
| GET | `/materials` | 활성 재질 목록 + 허용 후공정 + 선택 가능한 레이어 두께(`layerHeightsMm`, 기본 0.1, 0.05를 지원하는 재질만 "고정밀" 노출 — 회사 답변 A3) + 재질별 최소 벽 두께(`minWallMm`) | 공개 |
| GET | `/finishes` | 활성 후공정 목록 (필수 여부 포함) | 공개 |

### 2.4 견적·장바구니

| 메서드 | 경로 | 설명 | 권한 | F-ID |
|---|---|---|---|---|
| POST | `/quotes` | 견적 작성 시작 `{ fileId, requestText?, specFileId?, customerNote?, requestedDueDate? }` → `DRAFT`. 본인 소유·`MODEL`·`UPLOADED` 파일만(`fileId`가 사양서면 `400 VALIDATION_FAILED`, `409 FILE_NOT_READY` / `422 FILE_INVALID` / `410 FILE_DELETED`). `specFileId`도 파일 행을 잠그고 확인: 본인 소유·`UPLOADED`·삭제 안 됨(3D 파일과 같은 오류 코드), `SPEC_DOC`이고 다른 견적에 쓰이지 않은 파일만(사양서는 견적 1건 전용, 아니면 `400 VALIDATION_FAILED`). 진행 중 `DRAFT` 상한(회원 50, 비회원 20)·하루 생성 한도를 넘으면 `429` | G C | F1-01 |
| GET | `/quotes` | 내 견적 목록 (비회원은 현재 세션의 견적) | G C | — |
| GET | `/quotes/{quoteNo}` | 견적 상세 (상태, 분석 상태, 현재 리비전의 옵션·가격·DFM) | G C O A | F2-02, F2-03 |
| PATCH | `/quotes/{quoteNo}` | `DRAFT`일 때 사양서·메모·희망 납기 수정. `specFileId`는 `POST /quotes`와 같은 검증. 바꾸거나 뺀 이전 사양서는 삭제 처리(사양서는 견적 1건 전용) | G C | F1-03 |
| POST | `/quotes/{quoteNo}/discard` | `DRAFT` 견적 버리기 → `DISCARDED`. `DRAFT`가 아니면 `409 QUOTE_NOT_EDITABLE` | G C | — |
| POST | `/quotes/{quoteNo}/withdraw-review` | `IN_REVIEW` 견적의 검토 철회 → 견적 `DISCARDED`, 검토 건 `WITHDRAWN` (견적 행을 잠근 뒤 판단: 검토 건이 `OPEN`이면 철회. 견적이 `IN_REVIEW`가 아닌데 그 견적의 마지막 검토 건이 이미 끝났으면(승인·조정·반려) `409 REVIEW_ALREADY_RESOLVED`, 검토 건이 아예 없거나 이미 철회됐으면(`WITHDRAWN`) `409 INVALID_STATUS_TRANSITION`) | C | — |
| GET | `/quotes/{quoteNo}/events` | SSE. `{ "type": "QUOTE_UPDATED" }` 신호만 전송 (분석 완료·실패, 검토 결과, 만료 시) | G C | F2-06 |
| POST | `/quotes/{quoteNo}/interpret` | 사양서·되물음 답변 AI 해석 → 제안만 반환. `DRAFT`에서만(아니면 `409 QUOTE_NOT_EDITABLE`). 2회 후 미확정이거나 스키마 검증·AI 호출이 재시도까지 실패한 회차가 2회면 `needs_review` 표시(실패한 회차도 회차로 셈). 실패한 회차는 `200` + `manualInputRequired: true`(고객이 직접 입력). AI 호출은 잠금 밖, 로그 저장은 계정·소유를 재확인하는 짧은 트랜잭션 | G C | F1-03~05 |
| POST | `/quotes/{quoteNo}/estimate` | `{ materialCode, quantity, finishCodes, layerHeightMm?, requestedDueDate? }` → 가격·DFM·예상 납기·`reviewRequired` 미리보기 (저장 안 함). 재질에서 허용하지 않는 후공정이면 `400 MATERIAL_FINISH_INCOMPATIBLE`(견적 받기·옵션 변경도 같음). `DRAFT`·`QUOTED`(미만료)에서 사용. DFM은 규칙 판정과 기본 안내 문구만. 대상 메시의 활성 버전 임베딩이 없으면 견적 받기와 같이 5초 안에 한 번 만들어 보고 계산(같은 입력·정책·임베딩 버전·이력 상태면 미리보기와 확정 결과가 같음). `reviewRequired`는 견적 상태에 맞는 사유 목록으로 판정(`DRAFT`: 견적 받기 기준, `QUOTED`: 옵션 변경 기준 — 수동 단가 견적이면 `MANUAL_PRICE_CHANGE`로 항상 `true`) | G C | F2-06 |
| POST | `/quotes/{quoteNo}/finalize` | `{ materialCode?, quantity?, finishCodes?, layerHeightMm?, requestedDueDate?, requestedMaterialText?, requestedFinishText? }` → 아래 표에 따라 `QUOTED` / `IN_REVIEW` | G C | F2-09 |
| POST | `/quotes/{quoteNo}/revisions` | `{ baseRevisionNo, materialCode, quantity, finishCodes, layerHeightMm?, requestedDueDate?, acceptReview? }` → `QUOTED`(미만료) 견적의 옵션 변경 → 새 리비전 | G C | 8.1 |
| GET | `/quotes/{quoteNo}/revisions` | 리비전 목록 | G C O A | 8.1 |
| GET | `/quotes/{quoteNo}/revisions/{revisionNo}` | 리비전 상세. 운영자·관리자 응답에는 RAG 근거(`ragMatches`: 유사 이력·유사도·보정계수, 불량 제외 표시) 포함 | G C O A | 8.1, F2-05 |
| GET | `/quotes/{quoteNo}/pdf` | 견적서 PDF | G C O A | F2-07 (P1) |
| GET | `/cart` | 장바구니: 견적서 목록(각 견적의 **현재 리비전**) + 합계 미리보기(최소 주문 금액 충족 여부 포함). `QUOTED`·미만료이고 파일이 정상인 견적만 `purchasable: true`, 그 외(검토 중·반려·만료·버림, 파일 `INVALID`·삭제)는 모두 `false`로 표시하고 합계에서 제외. 구매한 견적은 목록에서 빠짐(`purchased_at`) | C | F1-06 |
| POST | `/cart/items` | `{ quoteNo }` 확정된 견적서 담기(견적 행을 잠그고 확인). 남의 견적이면 `404`, 만료됐으면 `410 QUOTE_EXPIRED`, `QUOTED`가 아니면 `409 QUOTE_NOT_PURCHASABLE` | C | F1-06 |
| DELETE | `/cart/items/{quoteNo}` | 장바구니에서 빼기 (`removed_at` 기록) | C | F1-06 |

- **수량**: 1 ~ 10,000개(벗어나면 `400 VALIDATION_FAILED`)
- **레이어 두께** (회사 답변 A3): `layerHeightMm`를 생략하면 장비 기본값 0.1(그 재질이 지원하지 않으면 지원하는 값 중 가장 두꺼운 것). 보낸 값이 그 재질의 선택 가능한 두께(`GET /materials`의 `layerHeightsMm`)에 없으면 `400 VALIDATION_FAILED`
- **필수 후공정**: `required = true`인 후공정(기본 후처리, 서포트 제거)은 `finishCodes`에 없어도 서버가 항상 포함해 계산

**`finalize` 동작**

| 상황 | 결과 |
|---|---|
| 파일 `INVALID`(파싱 실패) 또는 원본 삭제 | `422 FILE_INVALID` / `410 FILE_DELETED` (검토 큐로 보내지 않음) |
| 계산 가능한 분석 결과가 없고 작업이 `QUEUED`·`RUNNING` | `409 QUOTE_NOT_READY` ("분석 중") |
| 계산 가능한 분석 결과 있음 + 옵션 완비 | 현재 정책으로 계산·DFM 판정·검토 조건 평가 → `QUOTED` 또는 `IN_REVIEW` |
| 계산 가능한 분석 결과 없음 + 작업 `FAILED`(`WORKER_ERROR`·`QUEUE_TIMEOUT`) 또는 수리 실패 | 계산 없이 검토 요청 → `IN_REVIEW`, 사유 `ANALYSIS_FAILED`(수리 실패면 `DFM_FAIL`도). 작업 실패면 고객이 먼저 `reanalyze`를 시도할 수도 있음 |
| `needs_review = true`이고 재질·수량 미확정 | 옵션 일부가 비어 있어도 검토 요청 → `IN_REVIEW`, 사유 `AI_UNRESOLVED` |
| `needs_review = true`이고 옵션은 모두 채워짐(실패 회차 뒤 고객이 직접 입력 등) | 견적은 계산하되 검토 요청 → `IN_REVIEW`, 사유 `AI_UNRESOLVED` |
| `requestedMaterialText`·`requestedFinishText`가 있음 (마스터에 없는 요청) | 계산 없이 검토 요청 → `IN_REVIEW`, 사유 `UNKNOWN_MATERIAL_OR_FINISH` |
| 그 외 옵션 누락 | `400 VALIDATION_FAILED` |
| 키워드 검사에 걸림(요청 글·되물음 답변·**현재 사양서에 대한** 해석 결과, 사양서가 붙었는데 현재 사양서에 대한 성공한 해석 결과가 없음 포함 — ERD 3.2 키워드 검사) | 견적은 계산하되 검토 요청 → `IN_REVIEW`, 사유 `KEYWORD`(금지 키워드면 `PROHIBITED_KEYWORD` → 운영자가 반려) |
| 비회원이고 결과가 검토 대상(`IN_REVIEW`) | 검토를 만들지 않고 `401 LOGIN_REQUIRED` (`details.reason: REVIEW_REQUIRED`). 로그인·가져오기 후 다시 요청 |

- 표는 위에서부터 차례로 평가하되, `IN_REVIEW`로 가는 경우 **해당하는 사유를 모두 모아** 검토 건에 기록하고, 키워드 검사는 계산 여부와 상관없이 항상 함(계산 없이 검토로 가는 경우에도 `PROHIBITED_KEYWORD`가 빠지지 않음)
- 견적 행을 잠그고 `DRAFT`인지 확인 후 처리. 동시에 두 번 호출되면 두 번째는 `409 QUOTE_NOT_EDITABLE` (같은 `Idempotency-Key`면 처음 응답 반환)
- 희망 납기를 함께 보내면 견적의 희망 납기를 갱신하고 그 값으로 평가 (미리보기와 같은 결과)
- AI DFM 설명은 이 트랜잭션 안에서 부르지 않음. 기본 문구로 저장하고 커밋 후 비동기로 채움. 임베딩도 분석 직후 비동기로 만들어 두고, 없으면 잠금 밖에서 5초 안에 한 번 시도 → 확정이 AI 지연·장애에 묶이지 않음
- 검토 사유 코드 목록은 [ERD 3.2](./erd.md#32-견적서-확정검토)

**옵션 변경 (`POST /revisions`, R2)**
1. 소유 확인(남의 것 404) → 멱등성 → 견적 행 잠금 → `QUOTED`·미만료인지(`409 QUOTE_NOT_EDITABLE` / `410 QUOTE_EXPIRED`) → 파일이 `INVALID`가 아니고 원본이 있는지(`422 FILE_INVALID` / `410 FILE_DELETED`) → `baseRevisionNo`가 최신인지(`409 QUOTE_REVISION_CHANGED`)
2. 현재 정책으로 재계산하고 옵션·가격에 따라 달라지는 검토 사유만 다시 평가(요청 글에 대한 `AI_UNRESOLVED`·`KEYWORD`·`PROHIBITED_KEYWORD`와 `needs_review`는 다시 보지 않음. 새 리비전은 `requestedMaterialText`·`requestedFinishText`를 복사하지 않음, ERD 3.2 옵션 변경). 현재 리비전이 `MANUAL` 단가면 항상 검토 대상(`MANUAL_PRICE_CHANGE`), 분석이 끝났는데 계산 가능한 결과가 없으면 항상 검토 대상(`ANALYSIS_FAILED`), 분석이 대기·처리 중이고 결과가 아직 없으면 저장하지 않고 `409 QUOTE_NOT_READY`
3. 결과가 `IN_REVIEW`이면
   - 비회원 → `401 LOGIN_REQUIRED` (이 판정이 먼저)
   - `acceptReview = true`가 없으면 → 저장하지 않고 `409 REVIEW_CONFIRMATION_REQUIRED`(`details.reviewNotice` 포함)
4. 새 리비전 저장, 이전 리비전 보존. `QUOTED`면 유효기간 새로 시작(견적이 `QUOTED`가 될 때마다 14일)
5. 희망 납기를 바꾸면 견적의 희망 납기를 갱신하고, 평가에 쓴 값은 리비전에 기록

- 검토가 반려되면 견적은 `REJECTED`로 끝나고 직전 리비전으로 되돌리지 않음. 원래 견적을 지키고 싶으면 같은 파일로 새 견적을 받음
- **분석이 대기·처리 중이고 계산 가능한 결과가 아직 없는 견적**: 미리보기·견적 받기·옵션 변경 모두 `409 QUOTE_NOT_READY`
- **분석이 끝났는데 계산 가능한 결과가 없는 견적**(작업 실패·기한 초과·수리 실패): 미리보기는 계산하지 않고 `calcStatus: NOT_COMPUTED`, `reviewRequired: true` + 안내 문구. 파일이 `INVALID`면 미리보기도 `422 FILE_INVALID`
- **만료 확인**: 미리보기·옵션 변경·장바구니 담기·구매는 상태와 별개로 `expires_at`을 직접 확인 → 상태가 `EXPIRED`이거나, `QUOTED`인데 기한이 지났으면 **다른 상태 검사보다 먼저** `410 QUOTE_EXPIRED`(만료 작업이 돌았는지와 상관없이 같은 코드). `IN_REVIEW`·`ACCEPTED` 등 다른 상태에서는 `expires_at`을 보지 않음
- `IN_REVIEW` 중에는 수정 불가(`QUOTE_NOT_EDITABLE`), 철회만 가능. 응답에는 내부 사유 코드 대신 안내 문구와 `expectedReplyAt`만 포함

### 2.5 견적 검토 큐

| 메서드 | 경로 | 설명 | 권한 |
|---|---|---|---|
| GET | `/admin/review-tasks` | 검토 대기 목록 (`status`, 분기 사유 코드 필터) | O A |
| GET | `/admin/review-tasks/{taskId}` | 대상 리비전 + 분기 사유 + DFM + RAG 근거 이력(불량 제외 표시) + AI 호출 기록 + 분석 오류 + 고객이 요청한 재질·후공정 원문 | O A |
| POST | `/admin/review-tasks/{taskId}/assign` | 담당자 지정 | O A |
| POST | `/admin/review-tasks/{taskId}/approve` | `{ note? }` 승인 → `QUOTED`. 가격이 있는 리비전만(없으면 `409 QUOTE_PRICE_REQUIRED`). 검토 중에 그 재질·후공정이 비활성화됐으면 승인 불가(`400 VALIDATION_FAILED`) → 활성 재질로 조정하거나 반려 | O A |
| POST | `/admin/review-tasks/{taskId}/adjust` | `{ options?, unitPrice?, leadTimeBusinessDays?, orientation?, reason, note? }` → 운영자 리비전 생성, `QUOTED`. 옵션은 활성 재질·후공정만, 레이어 두께는 그 재질이 지원하는 값만(아니면 `400 VALIDATION_FAILED`). `unitPrice`는 1 이상 `int` 범위(아니면 `400 VALIDATION_FAILED`) | O A |
| POST | `/admin/review-tasks/{taskId}/reject` | `{ reason, note? }` 반려 사유 필수 → `REJECTED` | O A |

- **조정 규칙**
  - 계산 가능한 분석 결과가 있으면: `options`로 엔진을 다시 실행해 계산·DFM 판정(`COMPUTED`). `unitPrice`를 주면 그 값으로 덮어써 `pricingSource = MANUAL`, 안 주면 `ENGINE`
  - 계산 가능한 분석 결과가 없으면: `options`, `unitPrice`, `leadTimeBusinessDays`, `orientation` 모두 필수 → `NOT_COMPUTED` + `MANUAL`. **파일 단위가 `INCH`인데 출력 파일을 정하는 결과(이 경우 그 파일의 가장 최근 `SUCCEEDED`, 수리 실패)가 없거나 mm 출력용 파일이 없으면 조정 불가 → `409 UNIT_CONVERSION_REQUIRED`**(재분석하거나 반려)
  - 모든 리비전에 출력 파일을 정하는 분석 결과를 기록: 계산 가능한 결과가 있으면 계산에 쓴 결과와 같은 것, 없을 때만 최근 `SUCCEEDED`(수리 실패) → 계산한 형상과 출력 형상이 같고, 계산은 못 했어도 MES에는 mm 파일이 나감
  - `MANUAL` 단가는 최종 개당 단가(수량 할인 1.0, `lineTotal = unitPrice × quantity + lineFixedCost(정책의 품목당 후공정비)`). 고객 응답에서는 원가·마진 내역만 빼고 `unitPrice`·`lineFixedCost`·`lineTotal`·`vat`·`totalWithVat`는 보여 줌
- 승인·조정은 파일이 `INVALID`이거나 원본이 삭제됐으면 불가(`422 FILE_INVALID` / `410 FILE_DELETED`) → 구매할 수 없는 확정 견적을 만들지 않음, 반려만 가능
- 처리 요청은 견적 행을 먼저 잠근 뒤(공통 잠금 순서) 검토 건이 `status = OPEN`일 때만 반영(조건부 갱신). 다른 운영자가 먼저 처리했거나 고객이 철회했으면 `409 REVIEW_ALREADY_RESOLVED`
- 승인·조정·반려되면 `quote_events` 알림과 이메일 발송(회원)

### 2.6 구매·주문

| 메서드 | 경로 | 설명 | 권한 | F-ID |
|---|---|---|---|---|
| POST | `/orders` | `{ items: [{ quoteNo, revisionNo }] }`(1~99개, 중복 불가) + `Idempotency-Key` → 주문 1건 생성. 바로 구매·장바구니 구매 공용 | C | F3-02 |
| GET | `/orders` | 고객: 내 주문 / 운영자: 전체 (`status`, `paymentStatus`, `from`, `to`, `q` 필터. **환불 대기 목록** = `paymentStatus=REFUND_REQUESTED`) / 외부 시스템: 2.7 | C O A S | F3-06 |
| GET | `/orders/{orderNo}` | 주문 상세 + 품목별 상태·제작 지시(재질·수량·레이어 두께·후공정·출력 방향·희망 납기·`productionAttemptNo`, 단위 mm) | C O A S | F3-03 |
| GET | `/orders/{orderNo}/status-events` | 상태 이력 타임라인 (반영 안 된 이벤트는 사유와 함께). 외부 시스템에는 제작 단계 이후 이벤트만, 사유 마스킹 | C O A S | F3-03 |
| POST | `/orders/{orderNo}/status-events` | **주문 단위** 전이 (검토 시작, 제작 투입, 출고, 취소, 반려) | C O A S | F3-04, F3-05 |
| POST | `/orders/{orderNo}/items/{itemNo}/status-events` | **품목 단위** 제작 전이 (출력 시작, 완료, 재제작). `productionAttemptNo` 필수 | O A S | F3-04, F4-03 |
| GET | `/orders/{orderNo}/items/{itemNo}/production-file` | 출력용 파일의 서명 GET URL (5분) + `unit: "MM"`. 품목에 기록된 분석 결과의 mm 출력용 파일이 있으면 그것, 없으면 불변 원본(파일 단위가 MM일 때만) | O A S | — |
| POST | `/orders/{orderNo}/review-approval` | 주문 검토 승인 기록 (`REVIEWING`에서만, 아니면 `409 INVALID_STATUS_TRANSITION`). `HIGH_AMOUNT` 주문은 이 승인 후에만 결제 확인 가능 | O A | R3 |
| POST | `/orders/{orderNo}/reorder` | `{ itemNos? }` 고른 품목마다 같은 파일로 새 `DRAFT` 견적 생성, 원래 옵션을 미리 채워(`draftOptions`) 응답에 돌려줌. 가격은 견적 받기 때 현재 정책으로 계산. `DRAFT` 상한 대신 하루 생성 한도만 적용 | C | F3-06 (P1) |
| GET | `/orders/{orderNo}/pdf` | 주문서 PDF | C O A | F3-07 (P1) |

**`POST /orders` 처리**
1. 소유 확인: 하나라도 남의 견적이거나 없으면 `404 NOT_FOUND`
2. 멱등성 키 확인: 같은 키 + 같은 메서드·경로·본문이면 처음 만든 주문을 그대로 반환
3. 요청 검증: 품목 1~99개, 같은 `quoteNo` 중복 없음 (`400 VALIDATION_FAILED`)
4. (업무 트랜잭션) 사용자 행 공유 잠금 + 계정 상태 재확인 → 견적 행을 id 순서로 잠금 → 모두 `QUOTED`·미만료, 파일이 `INVALID`가 아니고 원본이 있는지, INCH 파일이면 mm 출력용 파일이 있는지, 요청한 `revisionNo`가 현재 리비전인지 (`409 QUOTE_NOT_PURCHASABLE` / `410 QUOTE_EXPIRED` / `410 FILE_DELETED` / `422 FILE_INVALID` / `409 UNIT_CONVERSION_REQUIRED` / `409 QUOTE_REVISION_CHANGED`)
5. 합계 계산: 주문 합계(공급가) = 품목 합계의 합을 100원 단위로 1번 반올림, 부가세 = 원(주문 합계 × 10%), 청구 금액 = 주문 합계 + 부가세(회사 답변 A5) → 주문 합계(공급가)가 최소 주문 금액(2만 원) 미달이면 `MINIMUM_ORDER_NOT_MET`
6. `review_flags` 계산: 주문 합계(공급가) 300만 원 이상이면 `HIGH_AMOUNT`, 지금 기준 예상 납기가 희망 납기를 넘기면 `DUE_DATE_AT_RISK`
7. 주문·품목(제작 지시 값 복사)·첫 상태 이벤트·주문 접수 알림(`PENDING`) 저장, 견적을 `ACCEPTED`로, 장바구니 행에 `purchased_at`, 멱등성 응답 기록 → 커밋
8. `order_items.quote_id` unique라 같은 견적의 중복 구매는 DB에서도 막힘

- **결제**: 주문은 `paymentStatus = UNPAID`로 생성. 운영자가 결제를 확인하면 `PAID` (아래 2.7)
- **300만 원 이상 (R3)**: 운영자가 **주문 검토를 승인(`review-approval`)한 뒤에만 결제 확인** 가능. 일반 주문은 `QUEUED`로 넘길 때 승인이 자동 기록됨. 승인 전 반려는 결제 전이라 환불이 생기지 않고, 승인·결제 후 반려는 환불 대기(`REFUND_REQUESTED`)로 감
- **환불 (회사 답변 C3)**: 취소·반려 시점에 `PAID`면 같은 트랜잭션에서 `paymentStatus = REFUND_REQUESTED`(`UNPAID`면 그대로). 운영자가 외부로 돌려준 뒤 `POST /orders/{orderNo}/payments/refund-complete`로 기록 → `REFUNDED` + 환불 완료 알림. MVP는 전액 환불만
- 주문이 반려·취소돼도 견적은 되살리지 않음(팀 결정)

**상태 전이 규칙**

| 단위 | 호출자 | 허용 전이 |
|---|---|---|
| 주문 | 고객 | `RECEIVED/REVIEWING → CANCELLED` |
| 주문 | 운영자 | `RECEIVED → REVIEWING → QUEUED`(`PAID`일 때만 — `HIGH_AMOUNT`는 검토 승인도 필요 — 전 품목 `QUEUED`로 바꾸고 품목 이벤트도 기록), `RECEIVED/REVIEWING → REJECTED`(사유 필수), `→ CANCELLED`(출력을 한 번도 시작하지 않은 주문만, 즉 `printing_started_at` 없음), `COMPLETED → SHIPPED` |
| 주문 | 외부 서비스 | `COMPLETED → SHIPPED` |
| 주문 | 시스템 | 제작 단계 요약 상태 변경(`QUEUED`↔`PRINTING`↔`COMPLETED`)을 주문 이벤트로 기록 |
| 품목 | 운영자·외부 서비스 | `QUEUED → PRINTING → COMPLETED` |
| 품목 | 운영자 | 되돌림 `PRINTING/COMPLETED → QUEUED` (사유 필수, `remake_count` +1) |
| 끝난 상태 | — | `SHIPPED`, `CANCELLED`, `REJECTED` 이후 다른 상태로의 전이는 `409 INVALID_STATUS_TRANSITION`. 같은 상태를 다시 요청하면 `200`(`DUPLICATE`, 반영 안 함) |

- 모든 주문은 주문 검토(`REVIEWING`)를 거침(회사 답변 C1: 결제 확인·파일 최종 점검 단계). **P1** `ORDER.auto_queue_on_paid`가 켜져 있으면, `review_flags`가 없고 모든 품목 견적이 검토를 거치지 않은 자동 견적 주문은 결제 확인 때 시스템이 (`RECEIVED`면 `REVIEWING`을 거쳐) `QUEUED`로 자동 전이(`actorType: SYSTEM`, 운영자 `QUEUED`와 같은 부수 효과: 전 품목 `QUEUED`·품목 이벤트·`production_started_at`·승인 시각 기록)
- 품목 상태는 제작 전 `null`. 주문이 `QUEUED`가 될 때 전 품목이 `QUEUED`. 품목이 처음 `PRINTING`이 되면 주문에 `printing_started_at` 기록
- **품목 이벤트(되돌림 포함)와 출력 파일 요청은 주문이 제작 단계(`QUEUED`·`PRINTING`·`COMPLETED`)일 때만**. 취소·반려·출고된 주문이면 `409 ORDER_NOT_IN_PRODUCTION`(`details.orderStatus` 포함) → MES가 취소 사실을 알 수 있음
- 제작 단계의 주문 상태는 품목 상태 요약으로 자동 갱신: 모두 `QUEUED`면 `QUEUED`, 모두 `COMPLETED`면 `COMPLETED`(이때만 출고 가능), 섞여 있으면 `PRINTING`. 바뀌면 같은 트랜잭션에서 시스템 주문 이벤트 추가. 제작 단계 밖에서는 요약하지 않음
- 외부 시스템의 되돌림·규칙 밖 전이는 거부(품목 `QUEUED` 요청은 요청할 수 없는 목표 상태라 `403`, 현재보다 뒤로 가는 전이는 `409`). 중간 단계를 자동으로 끼워 넣지 않음
- 취소·반려된 주문은 결제 확인 불가(`409 INVALID_STATUS_TRANSITION`)

**상태 변경 요청 처리 순서** (공통 처리 순서를 따름)
1. **인증·허용 범위**: 외부 시스템의 `scopes`, 고객·운영자 역할, **`toStatus`가 호출자가 요청할 수 있는 목표 상태인지**(예: 고객은 `CANCELLED`만, 외부 시스템은 품목 `PRINTING`·`COMPLETED`와 주문 `SHIPPED`만 → 품목 `QUEUED` 요청은 `403`). 실패하면 기록 없이 `401`·`403`
2. **소유·관계**: 주문이 범위 밖이거나 품목이 그 주문에 속하지 않으면 `404`
3. **멱등성 키 확인** (외부 시스템은 필수) → 같은 키의 재전송은 그 사이 상태가 바뀌어도 처음 응답을 받음
4. 요청 검증 (`occurredAt` 미래 여부 등)
5. 주문 행 잠금 → 상태 검사: 현재 `REVIEWING`인 주문의 `QUEUED` 요청인데 `UNPAID`면 `409 PAYMENT_REQUIRED`(그 밖의 상태에서 온 `QUEUED`는 아래 전이 판정대로 `409 INVALID_STATUS_TRANSITION`), 외부 시스템의 뒤로 가는 전이(현재 `COMPLETED`인데 `PRINTING` 요청)는 시각과 상관없이 기록 없이 `409 INVALID_STATUS_TRANSITION`, 품목 이벤트면 주문이 제작 단계인지(`409 ORDER_NOT_IN_PRODUCTION`) → 권한 밖 요청이 `DUPLICATE`·`LATE` 이력으로 쌓이지 않음
6. 품목 제작 이벤트: `productionAttemptNo`가 현재 회차(`remakeCount + 1`)보다 작으면 → 이력에만 기록(`applied: false`, `STALE_ATTEMPT`), `200`. 크면 → `409 INVALID_PRODUCTION_ATTEMPT`
7. 현재 상태가 이미 `toStatus`와 같으면 → 이력에만 기록(`applied: false`, `DUPLICATE`), `200` (운영자·MES 이중 보고, 끝난 상태 재요청 포함)
8. 현재 상태에서 허용된 전이면 → 이벤트 추가 + 상태 갱신 + 주문 요약 상태 갱신(+ 시스템 이벤트), `201`
9. (외부 시스템만) 허용되지 않는 전이인데 같은 회차 안에서 `occurredAt`이 마지막 적용 이벤트 시각보다 이르면 → 이력에만 기록(`applied: false`, `LATE`), `200`
10. 그 외 → `409 INVALID_STATUS_TRANSITION`

- 외부 시스템 본문에 `source`가 있어도 무시(검증 오류로 보지 않음). 출처는 서버가 서비스 토큰으로 정함(`MES`) — 정의서 9.4 본문 형식과 호환
- 회차 비교로 "재제작 후 1차 제작의 늦은 완료가 2차 제작을 완료시키는" 문제를 막음
- 같은 회차 안에서는 허용된 전이를 시각만으로 버리지 않음 → 시계가 몇 초 어긋나도 정상 이벤트가 누락되지 않음. 미래 시각(서버 + 5분 초과)은 `400`
- 상태에 따라 달라지는 `409`는 멱등성 키에 저장하지 않으므로, MES가 앞 이벤트를 보낸 뒤 같은 키로 재시도하면 다시 판단됨
- **MES 계약**: 품목별 이벤트는 앞 이벤트가 성공 응답을 받은 뒤 순서대로 보냄. **`PRINTING` 이벤트가 `201`을 받거나 같은 회차의 `200 DUPLICATE`(이미 `PRINTING`)를 받은 뒤에만 실제 출력을 시작**(그 순간 이후 운영자 취소가 막힘). `STALE_ATTEMPT`·`LATE` 응답이면 출력하지 않음. 응답의 `applied`·`notAppliedReason`으로 판단. 재전송으로 받은 응답(`Idempotent-Replayed: true`)이면 `201`이든 `200 DUPLICATE`든 출력 전에 `GET /orders/{orderNo}`로 품목의 현재 회차·상태를 확인(그 사이 운영자가 되돌렸을 수 있음)
- **이메일 알림은 주문 단위의 고객 의미가 있는 전이만**: 주문 접수, 결제 확인, 제작 시작(첫 `PRINTING`), 제작 완료(처음 `COMPLETED`가 될 때만), 출고, 취소·반려, 환불 완료. 품목 이벤트로는 보내지 않음

```http
POST /api/v1/orders/ORD-261020-0003/items/ORD-261020-0003-01/status-events
Authorization: Bearer <serviceToken>
Idempotency-Key: 7b1c9e2a-...

{ "toStatus": "PRINTING", "productionAttemptNo": 1, "reason": "빌드 투입", "occurredAt": "2026-10-20T01:30:00Z" }
```

```json
201 Created
{ "seq": 5, "fromStatus": "QUEUED", "toStatus": "PRINTING", "productionAttemptNo": 1, "applied": true, "recordedAt": "2026-10-20T01:30:02Z" }
```

### 2.7 결제 기록·외부 연동·알림

| 메서드 | 경로 | 설명 | 권한 | 우선 |
|---|---|---|---|---|
| GET | `/orders?itemStatus=QUEUED` | MES가 제작 대기 품목이 있는 주문을 주기적으로 조회. 주문 상태 `QUEUED`·`PRINTING`만 | S | P0 |
| GET | `/orders/{orderNo}/payments` | 결제·환불 내역 | C O A | P0 |
| POST | `/orders/{orderNo}/payments/confirm` | 운영자 결제 확인 `{ amountKrw, method, paidAt, memo? }` → `PAID`. `UNPAID`이고 취소·반려되지 않은 주문만(이미 확인됐으면 `409 PAYMENT_ALREADY_CONFIRMED`). `amountKrw`는 청구 금액(주문 합계 + 부가세, 회사 답변 A5)과 같아야 함(다르면 `400 PAYMENT_AMOUNT_MISMATCH`). P1 `auto_queue_on_paid`가 켜진 자동 견적 주문은 이 트랜잭션에서 `QUEUED`까지 전이. `HIGH_AMOUNT` 주문은 검토 승인 후에만(`409 ORDER_REVIEW_REQUIRED`) | O A | P0 |
| POST | `/orders/{orderNo}/payments/refund-complete` | 운영자 환불 완료 기록 `{ amountKrw, method, refundedAt, memo? }` → `payments`에 `REFUND` 행 + `REFUNDED` + 환불 완료 알림(회사 답변 C3). `REFUND_REQUESTED`가 아니면 `409 REFUND_NOT_PENDING`, `amountKrw`가 결제 금액과 다르면 `400 PAYMENT_AMOUNT_MISMATCH`(MVP는 전액 환불만) | O A | P0 |
| POST | `/admin/service-clients` | 외부 시스템 토큰 발급 `{ name, scopes }` (토큰은 응답에서 1회만 노출) | A | P0 |
| GET | `/admin/service-clients` | 목록 (토큰 값 제외) | A | P0 |
| POST | `/admin/service-clients/{clientId}/revoke` | 토큰 폐기 | A | P0 |
| POST | `/webhooks/payments/{provider}` | 실제 PG 웹훅 | 서명 검증 | P2 |

- **외부 시스템(S) 조회 범위**: 서버가 쿼리와 무관하게 **한 번이라도 제작 대기가 된 주문(취소 포함)**으로 고정. `GET /orders`, `GET /orders/{orderNo}`, `status-events`, `production-file` 모두 같은 범위
  - 응답은 제작 지시 필드만, 고객 개인정보(이름·연락처·회사·이메일)·작업자 식별자는 제외
  - 상태 이력은 제작 단계 이후 이벤트만, 사유는 마스킹
  - 검색어(`q`)는 주문·품목 번호로만
- **허용 범위(`scopes`)**: `PRODUCTION_READ`(조회·출력 파일), `PRODUCTION_EVENT_WRITE`(품목 제작 이벤트), `SHIPMENT_WRITE`(출고). 범위 밖 요청은 `403`
- MES 수신 방식은 MES가 주기적으로 조회(pull)하는 것이 기본값 (멘토 확인 전)
- 알림은 이메일만. 알림 행은 업무 트랜잭션 안에서 만들고, 발송기가 점유해 동시 발송을 막음(알림당 최대 5번 시도. 보낸 직후 장애가 나면 드물게 중복 발송될 수 있음). 대상은 주문 단위의 고객 의미가 있는 전이와 견적 검토 결과

### 2.8 마스터·정책·통계·사용자

| 메서드 | 경로 | 설명 | 권한 | 우선 |
|---|---|---|---|---|
| GET | `/admin/policy` | 현재 정책 전체 (비활성 재질 포함) | O A | P0 |
| PATCH | `/admin/policy` | 재질·후공정·장비·설정을 한 번에 묶어 수정 → 새 정책 버전 1개 | A | P0 |
| PATCH | `/admin/materials` | 재질 일괄 수정·비활성화 → 새 버전 1개 | A | P0 |
| POST | `/admin/materials` | 재질 추가 (가능한 후공정 포함) → 새 버전 | A | P0 |
| PATCH·POST | `/admin/finishes` | 후공정 일괄 수정·추가 → 새 버전 | A | P0 |
| PATCH·POST | `/admin/machine-profiles[/{code}]` | 장비 수정·추가 → 새 버전 | A | P0 |
| PATCH | `/admin/settings/{key}` | `PRICING` / `RAG` / `DFM` / `REVIEW` / `CALENDAR` / `ORDER` 수정 → 새 버전 (키별 항목은 ERD 5장) | A | P0 / F4-06 P1 |
| GET | `/admin/pricing-policies[/{version}]` | 정책 버전 이력·스냅샷 | O A | P0 |
| GET | `/admin/stats/summary` | 상태별 건수, 기간 매출 | O A | P1 |
| GET | `/admin/stats/timeseries` | 일·주·월 건수·매출 | O A | P1 |
| GET | `/admin/users` | 사용자 목록 | A | P0 |
| POST | `/admin/users/invite` | 운영자 계정 초대 (초대 메일 발송, `INVITED`). 이미 있는 이메일이면 `409 EMAIL_ALREADY_EXISTS` | A | P0 |
| POST | `/admin/users/{userId}/reinvite` | 초대 재발송 (`INVITED`일 때만, 아니면 `409 INVALID_STATUS_TRANSITION`. 기존 초대 토큰 폐기 후 새로 발급, 커밋 후 바로 메일 발송) | A | P0 |
| PATCH | `/admin/users/{userId}` | 역할 변경·비활성화(`DISABLED`)·재활성화(`DISABLED → ACTIVE`, 비밀번호가 없는 초대 계정은 `INVITED`로 돌아가 재초대). 역할 변경은 `OPERATOR` ↔ `ADMIN` 사이만(고객↔직원 변경은 `409 ROLE_CHANGE_NOT_ALLOWED`). 바뀌면 `tokenVersion` +1, refresh 토큰과 쓰지 않은 초대·재설정 토큰 전부 폐기(수락 전 `INVITED` 계정의 역할만 바꿀 때는 초대 토큰 유지). 자기 자신이나 마지막 활성 관리자는 바꿀 수 없음(`409 LAST_ADMIN`). 확인 전에 활성 관리자 행 전체를 잠가 두 관리자의 동시 변경도 막음 | A | P0 |
| POST | `/admin/stats/ask` | 자연어 → SQL 통계 조회. 읽기 전용 DB 역할로 집계용 뷰만 조회 가능 | O A | P2 |

- 저장 요청 1번 = 정책 버전 1개. 모든 수정 요청에 `baseVersion` 필수 (다르면 `409 POLICY_VERSION_CONFLICT`)
- **저장 시 검증**: 모든 활성 재질의 허용 후공정에 필수 후공정이 들어 있는지, 필수 후공정이 활성인지(비활성화 불가), 활성 재질·활성 장비가 각각 1개 이상인지, `PRICING.default_machine_code`가 활성 장비이고 그 장비의 `defaultLayerHeightMm`이 `layerHeightsMm`에 있는지. 어기면 `400 VALIDATION_FAILED`
- 재질·후공정을 비활성화해도 이미 확정된 견적은 유효기간 동안 구매 가능. 새 미리보기·견적 받기·옵션 변경에서는 선택 불가(`400 VALIDATION_FAILED`)
- 매출(공급가) = 결제 확인된 주문의 `orders.total_krw` 합 − 환불 완료된 주문의 `orders.total_krw` 합, 결제일·환불일 기준(`payments.amount_krw`는 부가세 포함 청구 금액이라 집계에 직접 쓰지 않음)
- 삭제 API는 두지 않습니다. 재질·후공정·장비는 `active: false`로 비활성화만 합니다.

### 2.9 기타

| 메서드 | 경로 | 설명 | 권한 |
|---|---|---|---|
| GET | `/health` | 헬스체크 (DB, Object Storage, Pub/Sub 연결) | 공개 |

### 2.10 비회원 세션 (R4)

| 항목 | 규칙 |
|---|---|
| 발급 | 비로그인 상태에서 첫 업로드 전에 `POST /guest-session`으로 시작(유효한 세션이 있으면 그대로 돌려줌, 가져오기로 세션이 닫힌 뒤에도 같은 방법으로 새로 시작). 업로드 URL 발급은 세션을 만들지 않으므로 파일 여러 개를 동시에 올려도 세션이 하나. httpOnly·Secure·SameSite=Strict 쿠키, DB에는 토큰 해시만 저장 |
| 유효기간 | 마지막 활동 + 30일 (활동할 때마다 다시 계산, 생성 시점 기준 상한 없음 → 확정한 견적의 유효기간 14일보다 항상 김). 활동을 갱신할 때 쿠키도 다시 내려 `Max-Age`를 서버 만료와 맞춤 |
| 소유 확인 | 비회원 요청은 쿠키의 세션과 파일·견적의 `guest_session_id`가 같을 때만 허용. 다르면 `404`. 로그인한 요청(Authorization 있음)에서는 쿠키를 소유 판정에 쓰지 않음 |
| CSRF | 쿠키로 인증하는 요청은 SameSite=Strict + 사용자 지정 헤더(예: `X-Requested-With`) 필수 |
| 남용 방지 | 세션당 파일 20개(업로드 중 파일까지 셈 — 업로드 URL 발급 때 자리를 차지하고 1시간 정리·삭제 때 풀림, 크기·형식으로 거절된 파일은 바로 삭제 처리돼 빠짐, 넘으면 `429`(`GUEST_FILE_LIMIT`) + 로그인 안내)·진행 중 `DRAFT` 20개(`DISCARDED`는 제외), 하루 견적 생성 50건(버린 견적 포함), 세션·IP 기준 호출 제한 → `429 RATE_LIMITED` |
| 가져오기 | 로그인·가입해도 자동으로 옮기지 않음. 고객이 목록(`GET /guest-session/claimable`)에서 **파일**을 골라 `POST /guest-session/claim` → 그 파일과 그 파일을 쓰는 세션의 견적 전부(각 견적 전용 사양서 포함)를 함께 옮김. 만료되지 않은 세션을 `CUSTOMER` 계정으로만 |
| 로그인 전에 시작한 업로드 | 로그인 전에 받은 업로드 URL의 `complete`는 Authorization 없이 세션 쿠키로 보냄(Authorization이 있으면 회원으로 판단해 비회원 파일은 404). 끝난 뒤 가져오기 |
| 일부만 가져오기 | 고르지 않은 파일·견적은 세션에 남고 세션 토큰도 유지. 세션에 남은 것(3D 파일·견적·업로드 중인 파일, 업로드가 끝났는데 견적에 붙지 않은 사양서는 세지 않고 정리)이 없으면 세션을 닫고 토큰 무효. 가져오기와 상한을 검사하는 업로드 URL 발급·견적 생성은 세션 행을 배타 잠금, 그 밖의 비회원 쓰기 요청은 공유 잠금으로 잡아 둘이 동시에 진행되지 않고 닫힌 세션에 새 파일이 생기지 않음. 삭제된 것을 포함해 파일·견적 행이 없는 세션은 만료 후 삭제 |
| 로그인이 필요한 행위 | 검토 대상이 되는 견적 받기·옵션 변경, 장바구니, 구매, 주문 조회, 검토 철회 |
| 정리 | 세션 소유로 남은 파일 중 회원 견적·주문 품목이 참조하지 않는 것만, 세션 만료 후 30일이 지나면 원본 삭제(공유 출력용 파일은 제외), 정리 대상 파일과 이미 삭제된 세션 소유 파일의 파일 이름도 비움. 견적 행은 남기되 고객이 쓴 글(견적·리비전 원문, AI 호출 입력·출력)은 비우고 사양서 원본도 삭제. 원본이 삭제된 견적은 확정·구매 불가 |

## 3. 핵심 응답 예시

### 3.1 `GET /quotes/{quoteNo}` (확정된 견적서)

```json
{
  "quoteNo": "Q-261020-0007",
  "status": "QUOTED",
  "currency": "KRW",
  "file": { "fileId": "fil_8Kd2xQ", "name": "SHP-095_dfm_overhang.stl" },
  "analysis": { "status": "SUCCEEDED" },
  "requestText": "회색 레진으로 20개, 표면 매끄럽게, 다음 주 금요일까지",
  "customerNote": "",
  "requestedDueDate": "2026-10-30",
  "expiresAt": "2026-11-03T15:00:00Z",
  "revisionNo": 1,
  "calcStatus": "COMPUTED",
  "pricingSource": "ENGINE",
  "options": {
    "materialCode": "STD_GREY",
    "layerHeightMm": 0.1,
    "quantity": 20,
    "finishCodes": ["BASIC", "SUPPORT_REMOVAL", "SANDING"],
    "orientation": "ORIGINAL"
  },
  "price": {
    "materialCost": 5318,
    "machineCost": 1092,
    "finishCost": 3691,
    "ragTimeFactor": 1.2048,
    "ragMaterialFactor": 1.2836,
    "cost": 10101,
    "marginRate": 0.35,
    "margin": 3535,
    "unitPrice": 13636,
    "quantityDiscountRate": 0.95,
    "lineFixedCost": 2000,
    "lineTotal": 261084,
    "vat": 26108,
    "totalWithVat": 287192
  },
  "leadTimeBusinessDays": 6,
  "dfm": {
    "verdict": "WARN",
    "checks": [
      {
        "ruleCode": "OVERHANG",
        "verdict": "WARN",
        "measured": 0.411,
        "threshold": 0.3,
        "explanation": "아래로 기울어진 면이 많아(41%) 서포트 자국이 남거나 표면이 거칠 수 있어요."
      }
    ]
  },
  "review": null
}
```

- 금액은 [계산 공식 한 세트](./pricing-formula.md)의 샘플 P03 그대로. `lineTotal`은 공급가, `vat`·`totalWithVat`는 견적서 표시용(회사 답변 A5: 공급가 / 부가세 / 합계 구분). `lineFixedCost`는 품목당 1회 후공정비(B5)
- `cost`·`marginRate`·`margin`을 고객 응답에 보여 줄지는 기업 확인(D1). 운영자 응답에는 항상 포함
- `pricingSource = MANUAL`이면 고객 응답의 `price`에서 원가·마진 내역(`materialCost`·`machineCost`·`finishCost`·`cost`·`marginRate`·`margin`·RAG 계수)만 빠지고 `unitPrice`·`lineFixedCost`·`lineTotal`·`vat`·`totalWithVat`는 포함(A5 구분 표기)
- `calcStatus = NOT_COMPUTED`이고 가격이 없으면 `price`는 `null`. 판정된 DFM 항목(수리 실패 `MESH_ERROR = FAIL` 등)은 계산 여부와 관계없이 `dfm`에 보여 줌
- `review`는 `IN_REVIEW`일 때 `{ message, expectedReplyAt }`

### 3.2 `POST /quotes/{quoteNo}/estimate` (검토가 필요한 변경, 샘플 P05: 300만 원 이상)

```json
{
  "currency": "KRW",
  "calcStatus": "COMPUTED",
  "price": { "unitPrice": 154026, "lineFixedCost": 2000, "lineTotal": 3660118 },
  "leadTimeBusinessDays": 6,
  "dfm": { "verdict": "PASS", "checks": [] },
  "reviewRequired": true,
  "reviewNotice": "이 변경은 운영자 확인이 필요해요. 확인 중에는 구매할 수 없고, 거절되면 이 견적은 종료돼요."
}
```

- 고객에게는 내부 사유 코드 대신 안내 문구만 전달
- 이 응답을 보고 변경하려면 `POST /revisions`에 `acceptReview: true`를 함께 보냄

### 3.3 `GET /cart`

```json
{
  "currency": "KRW",
  "items": [
    { "quoteNo": "Q-261020-0007", "revisionNo": 1, "fileName": "SHP-095_dfm_overhang.stl", "lineTotal": 261084, "expiresAt": "2026-11-03T15:00:00Z", "purchasable": true },
    { "quoteNo": "Q-261020-0009", "revisionNo": 1, "fileName": "SHP-001_block.stl", "lineTotal": 12593, "expiresAt": "2026-11-03T16:10:00Z", "purchasable": true }
  ],
  "summary": {
    "itemsTotal": 273677,
    "minimumOrderMet": true,
    "total": 273700,
    "vat": 27370,
    "totalWithVat": 301070,
    "leadTimeBusinessDays": 6
  }
}
```

## 4. 에러 코드

| HTTP | code | 상황 |
|---|---|---|
| 400 | `VALIDATION_FAILED` | 요청 형식 오류 (`details`에 필드별 사유). 품목 수 초과·중복, 수량 범위, 비활성 재질 선택, 미래 `occurredAt`, 정책 저장 검증 실패 포함 |
| 400 | `UNSUPPORTED_FILE_FORMAT` | `MODEL`은 STL·OBJ, `SPEC_DOC`은 PDF·PNG·JPG 외 형식 |
| 400 | `MATERIAL_FINISH_INCOMPATIBLE` | 재질에서 허용하지 않는 후공정 |
| 400 | `IDEMPOTENCY_KEY_REQUIRED` | 필수인 요청에 키 누락 |
| 400 | `PAYMENT_AMOUNT_MISMATCH` | 결제 확인 금액이 청구 금액(공급가 + 부가세)과 다름, 또는 환불 완료 금액이 결제 금액과 다름 |
| 400 | `TOKEN_INVALID` | 초대·비밀번호 재설정 토큰이 무효·만료·사용됨, 또는 계정 상태가 맞지 않음 |
| 401 | `UNAUTHORIZED` | Authorization 헤더의 토큰이 만료·폐기·무효, 비활성 계정, `tokenVersion` 불일치(refresh 토큰의 발급 시점 버전 포함), refresh 토큰 탈취 감지 → 프론트는 갱신을 시도하고 실패하면 로그인 화면 |
| 401 | `REFRESH_TOKEN_ROTATED` | 다른 탭이 방금 refresh 토큰을 교체함 → 한 번 다시 시도 |
| 401 | `INVALID_CREDENTIALS` | 로그인 실패 (계정 존재 여부와 무관하게 같은 응답) |
| 401 | `LOGIN_REQUIRED` | Authorization 헤더 없이(비회원 포함) 회원 전용 API나 로그인이 필요한 행위를 요청 (예: 장바구니, 검토 대상 견적 받기·옵션 변경) → 프론트는 로그인 안내 |
| 401 | `GUEST_SESSION_REQUIRED` | 로그인하지 않았고 유효한 비회원 세션도 없이 비회원 가능 API(업로드 URL 발급 등)를 요청 → `POST /guest-session` 후 다시 요청 |
| 402 | `PAYMENT_FAILED` | 결제 실패 (실제 PG 연동 시, P2) |
| 403 | `FORBIDDEN` | 역할 권한 없음, 외부 시스템 허용 범위 밖 |
| 404 | `NOT_FOUND` | 리소스 없음 (남의 리소스·외부 시스템 조회 범위 밖도 항상 404) |
| 409 | `EMAIL_ALREADY_EXISTS` | 이미 가입된 이메일 |
| 409 | `GUEST_SESSION_NOT_CLAIMABLE` | 만료됐거나 닫힌 비회원 세션에서 가져오기 |
| 409 | `LAST_ADMIN` | 자기 자신 또는 마지막 활성 관리자의 역할·상태 변경 |
| 409 | `ROLE_CHANGE_NOT_ALLOWED` | 고객 계정을 직원 역할로, 또는 직원 계정을 고객으로 변경 |
| 409 | `FILE_NOT_READY` | 업로드 완료(`complete`) 전 파일로 견적 생성·사양서 지정·가져오기 |
| 409 | `UPLOAD_NOT_FOUND` | `complete`를 불렀는데 임시 객체가 없음(PUT이 안 끝남) → 서명 URL이 아직 유효하면 같은 URL로 다시 PUT, 지났으면 새로 업로드 |
| 409 | `ANALYSIS_IN_PROGRESS` | 분석이 진행 중인데 재분석 요청 |
| 409 | `ANALYSIS_NOT_RETRYABLE` | 재분석 대상이 아닌 상태 (고객: 이미 결과가 있거나 파싱 실패, 운영자: 업로드가 끝나지 않아 원본 키가 없음) |
| 409 | `INVALID_STATUS_TRANSITION` | 상태 전이 규칙 위반 (외부 시스템의 뒤로 가는 전이, 끝난 상태에서 다른 상태로, 취소·반려 주문의 결제 확인, `REVIEWING`이 아닌 주문의 검토 승인, 검토 중이 아닌 견적의 검토 철회 포함) |
| 409 | `ORDER_NOT_IN_PRODUCTION` | 제작 단계가 아닌 주문(취소·반려·출고 등)의 품목 이벤트·출력 파일 요청 |
| 409 | `INVALID_PRODUCTION_ATTEMPT` | 현재보다 이후 제작 회차의 이벤트 |
| 409 | `QUOTE_NOT_EDITABLE` | `IN_REVIEW`, `ACCEPTED` 등 수정 불가 상태, 또는 다른 요청이 먼저 확정함 |
| 409 | `QUOTE_NOT_READY` | 계산 가능한 분석 결과가 없고 분석이 대기·처리 중인데 미리보기·견적 받기·옵션 변경 |
| 409 | `QUOTE_REVISION_CHANGED` | 구매·옵션 변경 요청의 기준 리비전이 최신 리비전과 다름 (화면 새로고침 필요) |
| 409 | `REVIEW_CONFIRMATION_REQUIRED` | 옵션 변경 결과가 검토 대상인데 `acceptReview` 없음 |
| 409 | `QUOTE_PRICE_REQUIRED` | 가격이 없는 리비전을 그대로 승인하려 함 (조정 필요) |
| 409 | `UNIT_CONVERSION_REQUIRED` | 출력용 mm 파일이 없는 INCH 파일을 수동 단가로 조정하거나 구매하려 함 (재분석 필요) |
| 409 | `PAYMENT_REQUIRED` | `UNPAID` 주문을 제작 대기(`QUEUED`)로 바꾸려 함 |
| 409 | `PAYMENT_ALREADY_CONFIRMED` | 이미 결제 확인된 주문 |
| 409 | `REFUND_NOT_PENDING` | 환불 대기(`REFUND_REQUESTED`)가 아닌 주문에 환불 완료 기록 |
| 409 | `ORDER_REVIEW_REQUIRED` | 300만 원 이상 주문을 검토 승인 전에 결제 확인하려 함 |
| 409 | `MINIMUM_ORDER_NOT_MET` | 주문 합계가 최소 주문 금액(2만 원) 미만 |
| 409 | `QUOTE_NOT_PURCHASABLE` | 내 견적이지만 `QUOTED`가 아니거나 이미 구매됨 |
| 409 | `REVIEW_ALREADY_RESOLVED` | 운영자 처리 요청: 다른 운영자가 먼저 처리했거나 고객이 철회한 검토 건 / 고객 철회 요청: 운영자가 이미 승인·조정·반려한 검토 건 |
| 409 | `ACCOUNT_HAS_ACTIVE_ITEMS` | 끝나지 않은 주문 또는 환불 대기 주문이 있어 탈퇴 불가 |
| 409 | `IDEMPOTENCY_KEY_REUSED` | 같은 키인데 메서드·경로·본문 중 하나가 다름 |
| 409 | `IDEMPOTENCY_KEY_IN_PROGRESS` | 같은 키의 요청이 아직 처리 중 |
| 409 | `POLICY_VERSION_CONFLICT` | 정책 수정 중 다른 관리자가 먼저 저장함 |
| 410 | `QUOTE_EXPIRED` | 유효기간 지난 견적의 미리보기·옵션 변경·담기·구매 |
| 410 | `FILE_DELETED` | 원본 파일이 정리돼 없음 (파일 오류 중 가장 먼저 판단) |
| 413 | `FILE_TOO_LARGE` | 100MB 초과 |
| 422 | `FILE_INVALID` | STL/OBJ를 해석할 수 없는(`INVALID`) 파일로 견적 생성·미리보기·확정·옵션 변경·구매, 검토 승인·조정 |
| 429 | `RATE_LIMITED` | 호출 한도·하루 생성 한도·`DRAFT`·비회원 상한·재분석 횟수 초과, 로그인 실패가 많아 잠시 거부(그 IP, 또는 이메일 단위 한도 초과 시 신뢰 기기가 아닌 시도). `details.reason`으로 구분: `RATE_LIMIT`·`LOGIN_THROTTLED`(잠시 후 다시) / `GUEST_FILE_LIMIT`·`GUEST_DRAFT_LIMIT`(로그인 안내) / `DRAFT_LIMIT`·`DAILY_QUOTE_LIMIT`·`REANALYZE_LIMIT` |
| 503 | `STORAGE_UNAVAILABLE` | `complete`의 저장소 호출(HEAD 5초·복사 30초)이 시간 초과되거나 저장소 오류(5xx·연결 실패). 롤백했으므로 `Retry-After` 뒤 같은 `complete`를 다시 호출 |

## 5. 내부 계약

### 5.1 형상 분석: NestJS ↔ Pub/Sub ↔ Python 워커 (인프라 담당과 이름·권한 확정 필요)

**역할**: Python 워커는 **측정과 출력용 파일 생성만**, DFM 판정·단가 계산·임베딩은 NestJS(TypeScript)에서 처리합니다.

**분석 요청 메시지** (NestJS 발행기 → Pub/Sub)

```json
{
  "jobId": "0192f3a1-...",
  "fileId": "0192f39e-...",
  "storageKey": "files/7c1d4e2a9b3f41c8.stl",
  "unit": "MM",
  "analyzerVersion": "0.1.0",
  "settings": { "repair": true, "wallPercentile": 1, "overhangAngleDeg": 45 },
  "settingsHash": "a1b2c3"
}
```

**워커 처리 규칙** — DB가 작업 상태의 기준, 메시지는 깨우는 신호 ([ERD 3.1](./erd.md#31-형상-분석-비동기)에 SQL)
1. Pull로 메시지 수신
2. **작업 점유를 한 문장으로 시도**: 재시도 대기 시간이 지난 `QUEUED`이거나 점유가 만료된 `RUNNING`이고, 시도 한도·작업 전체 기한 안이면 `RUNNING` + 새 `attempt_id` + `attempt_started_at` + `attempt_deadline_at`(시작 + 15분, 전체 기한 이하) + `lease_until`(실제 시각 + 3분, 전체 기한 이하) + `attempts + 1`. 점유 결과로 `attempt_id`·`attempt_deadline_at`·`lease_until`·남은 시간을 받음
3. 점유 실패(이미 끝남·다른 실행이 유효하게 점유 중·재시도 대기 전·한도/기한 초과) → 처리하지 않고 ACK
4. 점유 문장이 **커밋된 뒤 ACK** (Pub/Sub ACK 기한 연장에 의존하지 않음). 분석은 DB 트랜잭션 밖의 별도 프로세스로 실행. 1분마다 `lease_until` 연장(점유가 아직 유효하고 시도 기한 안일 때만). 연장이 0행이거나 시도 기한(점유 결과로 받은 남은 시간을 워커의 단조 시계로 잼)이 되면 분석 프로세스를 강제 종료하고 아무것도 쓰지 않음
5. **불변 키**에서 파일을 읽으며 sha256 계산 → 같은 `analysis_key`의 성공 결과가 있으면 측정 없이 연결. 없으면 측정
6. 입력 단위가 `INCH`이거나 수리했으면 **mm 기준 출력용 파일**을 `analyses/{analysisKey}/{attemptId}/` 경로(시도마다 다른 경로)에 저장하고 결과 저장 때 그 키를 기록. DB 커밋에 실패한 시도의 객체는 고아 객체 정리 대상
7. **모든 쓰기는 `status = RUNNING AND attempt_id = 내 것 AND lease_until > 실제 시각 AND 실제 시각 < attempt_deadline_at` 조건**의 짧은 한 트랜잭션(실제 시각 = `clock_timestamp()`). 갱신 0행이면 트랜잭션 전체를 버림
   - 성공: `mesh_analyses` 저장 + `SUCCEEDED` + 파일이 `INVALID`였으면 `UPLOADED`로 복구 + `pg_notify('analysis_events', jobId)`
   - 일시 오류: `QUEUED` + `next_attempt_at` + `last_error`
   - 시도 한도 초과: `FAILED`(`WORKER_ERROR`) + `pg_notify`
   - 파일 결함: `FAILED`(`PARSE_ERROR`) + 그 파일에 성공 결과가 한 번도 없으면 파일 `INVALID` + `pg_notify`
8. 재발행·기한 초과 처리는 NestJS 감시기가 담당(재발행할 때 `last_published_at`을 같은 문장에서 갱신해 중복 발행 방지). 워커는 outbox에 쓰지 않음

**감시기 기한 처리** (상세는 ERD 3.1)
- 작업 전체 기한(기본 90분)이 지난 `QUEUED`·점유 만료 `RUNNING` → `FAILED`(시도한 적 없으면 `QUEUE_TIMEOUT`, 있으면 `WORKER_ERROR`). 워커가 점유한 채 죽고 VM이 계속 내려가 있어도 반드시 끝남
- 한 번도 시도하지 않은 `QUEUED`가 30분 지나면 `QUEUE_TIMEOUT`. 재시도 대기 중인 작업은 이 조건으로 끝내지 않음
- 점유 만료 `RUNNING`은 시도 한도가 남았으면 재발행, 다 썼으면 `WORKER_ERROR`

**완료 알림과 화면 갱신**
- 모든 API 인스턴스가 `LISTEN analysis_events`로 받지만, `post_process_started_at`을 조건부로 찍는 데 **이긴 한 인스턴스만** 후처리(임베딩 생성, 그 파일을 쓰는 견적마다 `pg_notify('quote_events', quoteNo)`). 다 끝나면 `post_process_completed_at` 기록
- 각 API 인스턴스는 `quote_events`를 받아 **자기에게 연결된 SSE에만** `QUOTE_UPDATED`
- `NOTIFY`는 커밋된 뒤에만 전달되지만 **저장되지 않는 신호**라, 그 순간 LISTEN 중인 인스턴스가 없으면 사라짐. 그래서 프론트는 분석 중 3초 간격으로 재조회하고, 후처리를 끝내지 못한 작업(`post_process_completed_at` 없음)은 감시기가 다시 처리(ERD 3.1 감시기 5)
- 별도 완료 토픽이 없으므로 인프라는 **환경별 분석 요청 토픽·구독 1개**

**측정 결과** (워커가 DB에 저장하는 값)

```json
{
  "analyzerVersion": "0.1.0",
  "measuredTarget": "ORIGINAL",
  "repairStatus": "NOT_NEEDED",
  "outputStorageKey": null,
  "bboxMm": { "x": 40.0, "y": 20.0, "z": 30.0 },
  "orientations": [
    { "code": "ORIGINAL", "bboxMm": { "x": 40.0, "y": 20.0, "z": 30.0 }, "overhangRatio": 0.12 },
    { "code": "ROT_X_90", "bboxMm": { "x": 40.0, "y": 30.0, "z": 20.0 }, "overhangRatio": 0.18 }
  ],
  "volumeMm3": 9062.0,
  "surfaceAreaMm2": 5120.0,
  "overhangRatio": 0.12,
  "isWatertight": true,
  "isManifold": true,
  "hasSelfIntersection": false,
  "triangleCount": 2048,
  "wallThicknessP01Mm": 0.52,
  "minFeatureMm": 0.8,
  "hasEnclosedCavity": false,
  "features": { "...": "RAG용 특징값 (AI 담당과 협의)" }
}
```

- `orientations`는 축 정렬 6방향 모두 포함 (위 예시는 일부). 리비전의 출력 방향으로 옮길 때: 원래 Z축이 위·아래(`ORIGINAL`·`ROT_X_180` 등) → `ORIGINAL`, 원래 Y축이 위(`ROT_X_90`·`ROT_X_270`) → `Y_UP`, 원래 X축이 위(`ROT_Y_90`·`ROT_Y_270`) → `X_UP`(바닥 평면 안 회전은 같은 방향으로 봄). 6방향은 **후보 방향**이며 모든 회전을 검사한 것이 아님. 모두 안 들어가도 "출력 불가"로 단정하지 않고 `BUILD_VOLUME = FAIL` → 검토 큐. 회전 방향으로 출력시간을 계산하는 것은 기업 승인 필요
- `overhangRatio`: 하향 45° 초과 면적 / 전체 표면적 (바닥면 제외). `wallThicknessP01Mm`: 벽 두께 분포 하위 1% 값(실제 최솟값 아님, DFM 판정에 쓰는 것은 팀 결정)
- 수리에 실패하면 `repairStatus: FAILED`, `volumeMm3: null` → 계산하지 않고 검토(`MESH_ERROR = FAIL`)
- Python 워커는 별도 VM에서 실행하며 외부로 열린 HTTP 주소가 없음 (Pull만 사용)

### 5.2 AI 모듈 (AI 담당) — 제안, 합의 필요

기업 프로젝트 명세서의 필수 스택("Frontend / Backend: TypeScript(필수)", "3D 메시 연산 모듈에 한해 Python(trimesh) 마이크로서비스 허용")에 따라, AI 기능은 백엔드 저장소 안의 NestJS 모듈(TypeScript)로 두고 AI 담당이 소유하는 방식을 제안합니다.

- 모델: 오리누 GPU 서버의 Qwen 계열 LLM·VLM(OpenAI 호환 API), SSAFY GMS 등 외부 API는 비교 기준선·백업 용도(정의서 10장). 백업으로 쓸 때는 **마스킹한 글만** 보내고, 사양서 파일(PDF·이미지)과 그 서명 URL은 외부로 보내지 않음 → 내부 서버 장애 중에는 글만 외부로 해석하고 사양서는 미확인으로 남김(로그의 `input_file_id`는 null → 견적 받기 때 "사양서 미확인"으로 검토). 백업이 글 해석에 성공하면 정상 회차, 백업도 실패하면 실패 회차로 셈. 고객에게는 "사양서는 지금 확인할 수 없어 운영자가 검토합니다. 요청을 글로 적거나 옵션을 직접 입력할 수 있어요" 안내. 평가: 요청문 테스트셋 30건 이상으로 필드 단위 정확도 90% 이상(정의서 10장) — 테스트셋·방법·결과는 AI 담당 문서에 둠

```ts
interface AiService {
  // F1-03, F1-04: 요청문·사양서 → 주문 폼 제안
  parseOrderRequest(input: {
    text?: string;
    specFileUrl?: string; // 내부 AI 서버에만 넘기는 짧은 서명 URL (외부 API로는 보내지 않음)
    materials: { code: string; name: string }[];
    finishes: { code: string; name: string }[];
    keywords: { caution: string[]; prohibited: string[] }; // 정책 설정의 키워드 목록 → flaggedKeywords는 이 목록에서만
  }): Promise<{
    fields: { quantity?: number; materialCode?: string; finishCodes?: string[]; requestedDueDate?: string; dimensionsMm?: { x: number; y: number; z: number } };
    // dimensionsMm: 사양서에 적힌 치수(F1-04, 안내용). 바운딩박스가 있으면 세 치수를 크기순으로 정렬해 비교하고,
    // 하나라도 허용 비율(REVIEW.dimension_tolerance, 기본 ±10%) 밖이면 conflicts에 "치수·단위 확인" 안내(약 25.4배 차이면 인치 의심).
    // 바운딩박스가 아직 없으면 건너뛰고 분석 뒤 다음 해석 때 비교. 검토 사유는 아니며, 단위가 틀렸으면 올바른 단위로 다시 올려 새 견적(단위 변경 API 없음)
    evidence: Record<string, string>;
    missing: ('quantity' | 'materialCode')[];
    conflicts: { field: string; message: string; options: string[] }[];
    questions: string[];
    flaggedKeywords: string[];
    rawOutput: string; // 로그 저장용 원출력
  }>;

  // F2-04: DFM 결과 → 고객 언어 설명 (확정 후 비동기 호출, 시간 제한)
  explainDfm(input: {
    checks: { ruleCode: string; verdict: string; measured?: number; threshold?: number }[];
    materialCode: string;
  }): Promise<{ ruleCode: string; explanation: string }[]>;

  // F2-05: 특징값 → 임베딩 벡터 (분석 성공 후처리·미리보기·견적 때 호출)
  // embeddingVersion = 이 배포의 활성 버전(코드 상수). 같은 인스턴스의 생성·검색은 이 버전만 씀
  readonly embeddingVersion: string; // 이 배포의 활성 버전 (호출 전에 행 존재 확인용)
  embedShape(features: Record<string, number>): Promise<{ vector: number[]; embeddingVersion: string }>; // 반환 버전이 위 값과 다르면 저장하지 않고 실패
}
```

- 스키마 검증 실패 시 1회 재시도 후 수동 입력 유도 (10장)
- **모든 AI 호출은 `ai_call_logs`에 기록**: 종류(`INTERPRET`·`DFM_EXPLAIN`·`EMBED`), 대상(견적 또는 분석 결과), 회차·시도 순번, 모델·프롬프트 버전, 지연시간, 입력·원출력. 입력과 원출력은 **둘 다 개인정보 마스킹 후 저장** (정의서 10장)
- RAG 검색(pgvector top-k)은 백엔드 리포지토리 계층, 보정계수 계산은 단가 엔진. 대상 메시와 이력 모두 **활성 임베딩 버전 행끼리만** 비교. 이력이 적은 동안은 인덱스 없이 정확 검색. 버전을 바꿀 때는 이력 백필 스크립트를 먼저 돌린 뒤 배포(ERD 3.1 임베딩). 대상 메시의 활성 버전 임베딩이 없으면 5초 안에 한 번 더 만들어 보고, 그래도 없거나 같은 재질 이력이 있는데 활성 버전 후보가 0건이면 보정계수 1.0 + 검토 사유 `RAG_UNAVAILABLE`

### 5.3 단가 엔진 (백엔드)

외부 의존 없는 순수 함수로 작성해 단위 테스트를 쉽게 합니다.

```ts
calculateQuote(policy: PricingPolicySnapshot, input: QuoteInput): QuoteCalculation
evaluateDfm(policy, material, machine, measurement): DfmCheck[]
evaluateReviewRules(policy, quote, context): ReviewReason[]
```

- **구현 전 "계산 공식 한 세트"를 먼저 확정**: [pricing-formula.md](./pricing-formula.md)(v1.0, 팀 가정 5개 확인 중) + 기대 결과 [pricing-fixtures.json](./pricing-fixtures.json). 개발자마다 다르게 구현하지 않도록 이 세트를 단위 테스트 기준으로 사용. 금액은 Decimal로 계산(JS `number` 금지)
- **금액 정수화**: 단계마다 원 단위 반올림(0.5 이상 올림), 다음 단계는 저장된 정수로 계산. 재료비·장비비는 보정 후 값, 100원 단위 반올림은 주문 합계에서 1번 ([ERD 3.2](./erd.md)). 예(샘플 P03): 재료비 10.294 × 1.15 × 350 × 1.2836 → 5,318, 장비비 4판 × 1,360초 × 12,000 ÷ 3,600 ÷ 20 × 1.2048 → 1,092, 개당 후공정 3,691 → 개당 원가 10,101 → 마진 3,535(×0.35) → 단가 13,636 → 20개 × 0.95 → 259,084 + 품목당 기본 후처리 2,000(B5) → 261,084(공급가), 부가세 26,108
- 필수 후공정은 입력에 없어도 엔진이 포함. 서포트 제거비 = 15 × 표면적(cm²) × (1 + 오버행 비율 × (2.0 − 1))(회사 답변 B4), 기본 후처리는 품목당 1회(B5)
- RAG 재료 보정계수는 `print_history`의 실제/예측 재료량(mm³)으로, 시간 계수는 실제/예측 출력시간(초)으로 산출. 불량 이력은 계수에서 제외
- `shapes_metadata.csv`의 `expected_dfm` 100건을 `evaluateDfm` 회귀 테스트로 사용
- 계산에 쓴 정책 버전·장비 코드·임베딩 버전은 리비전에 기록

### 5.4 구현 검증 시나리오 (통합 테스트)

**단위 테스트**(정의서 11장 필수): 견적 계산은 [pricing-fixtures.json](./pricing-fixtures.json), DFM은 더미 형상 100종의 `expected_dfm`, 상태 전이는 전이표 기반 순수 함수(허용 여부·`DUPLICATE`·`STALE_ATTEMPT`·`LATE`·`403`/`409` 판정)를 기준으로 함. 아래는 DB·동시성까지 포함한 **통합 테스트**입니다.

문서의 동시성·복구 규칙이 실제로 작동하는지 P0 구현과 함께 확인합니다. 실제 PostgreSQL(테스트 컨테이너)로 돌립니다.

| # | 시나리오 | 기대 결과 |
|---|---|---|
| 1 | 작업을 점유한 워커 프로세스를 강제 종료 | 점유 만료 뒤 감시기가 재발행 → 다른 워커가 처리. 시도 한도를 넘으면 `FAILED` |
| 2 | 시도 기한(15분)을 넘긴 워커가 결과 저장 시도 / 다른 워커가 다시 점유한 뒤 이전 워커가 저장 시도 | 둘 다 갱신 0행 → 저장되지 않음. 새 시도의 결과만 남음 |
| 3 | 같은 견적으로 `POST /orders`를 동시에 2번(같은 키·다른 키) | 주문 1건만 생성. 같은 키: 처리 중이면 `409 IDEMPOTENCY_KEY_IN_PROGRESS`, 끝난 뒤 다시 보내면 처음 응답(`201` + `Idempotent-Replayed: true`). 다른 키: `409 QUOTE_NOT_PURCHASABLE` |
| 4 | 오래된 `baseRevisionNo`로 옵션 변경 | `409 QUOTE_REVISION_CHANGED`, 리비전 추가 없음 |
| 5 | 재제작(회차 2) 뒤 회차 1의 `COMPLETED` 이벤트 도착 | `200`, `applied: false`, `STALE_ATTEMPT`, 품목 상태 그대로 |
| 6 | LISTEN 중인 인스턴스가 없을 때 분석 완료 / 후처리 도중 인스턴스 종료 | 프론트 재조회로 화면 갱신, 감시기 5가 후처리를 다시 해 `post_process_completed_at` 기록 |
| 7 | 발송기 A가 멈춘 사이 B가 같은 알림을 다시 집고, A가 뒤늦게 결과 기록 | A의 갱신 0행, B의 결과만 반영 |
| 8 | 빈 비회원 세션에서 업로드 URL을 동시에 30번 요청(호출 제한 한도는 30 이상으로 설정) | 20개까지만 발급, 나머지 `429`(`details.reason: GUEST_FILE_LIMIT`) |
| 9 | MES 스텁 시연(정의서 9.4) 순서: ① 운영자가 결제 확인·주문 `QUEUED` ② 스텁이 제작 대기 품목 조회 ③ 품목 `PRINTING` → `COMPLETED` ④ 같은 키로 `COMPLETED` 재전송 ⑤ 운영자가 품목 되돌림(재제작, 회차 2) ⑥ 스텁이 새 키로 회차 1 `COMPLETED` 전송 ⑦ 회차 2 `PRINTING` → `COMPLETED` ⑧ 주문 `SHIPPED` | ② `200`, ③·⑦·⑧ `201`, ④ 처음 응답(`Idempotent-Replayed: true`), ⑥ `200`·`applied: false`·`STALE_ATTEMPT` |
| 10 | `PAID` 주문을 고객이 `REVIEWING`에서 취소 → 운영자가 `refund-complete` | 취소 트랜잭션에서 `paymentStatus: REFUND_REQUESTED`, 환불 대기 목록에 표시, 완료 뒤 `REFUNDED` + `payments`에 `REFUND` 행 + 환불 완료 알림. 금액이 다르면 `400` |

## 6. 미결 사항

| # | 내용 | 영향 |
|---|---|---|
| 1 | 계산 공식 한 세트 확인 ([pricing-formula.md](./pricing-formula.md) v1.0 팀 가정 5개 + B5 해석) | 5.3 |
| 2 | Pub/Sub 토픽·구독 이름(환경별 1개), 워커의 DB 접근 범위(작업·결과 테이블 쓰기, `pg_notify`), Object Storage 경로(`uploads/`·`files/`·`analyses/`)와 수명주기 규칙 | 5.1 |
| 3 | 서버 측 객체 복사, 서명 PUT URL 크기 고정 지원 여부 | 2.2 |
| 4 | 배송지·배송비 포함 여부 | `POST /orders` 요청 본문 |
| 5 | AI 모듈을 NestJS 내부 모듈로 둘지 | 5.2 |
| 6 | 고객 견적서에 마진 노출 여부(D1), "기업 승인 필요" 표의 항목 승인(D2) | 3.1, 2.6 |
| 7 | 로컬 docker-compose 1회 구동 구성(PostgreSQL+pgvector, MinIO, Pub/Sub 에뮬레이터, 워커, API·스케줄러, 메일 캐처) | 전체 (ERD 6장 팀 확인 11) |
