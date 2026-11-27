# API 설계서

- 버전: **v1.0** (개발 기준선). 이후 변경은 v1.x, 구조 변경은 v2.0
- 범위: 엔드포인트 목록, 권한, 핵심 요청·응답, 내부 계약
- 필드 단위 상세(OpenAPI): **구현된 API는 코드에서 자동 생성**된다. 서버를 띄우고 `/api/docs`(화면) · `/api/docs-json`(원본), 파일은 [docs/openapi.json](./openapi.json)(저장소에 커밋한 사본, API를 바꾸면 `pnpm --filter backend openapi:export`로 다시 만들어 같이 커밋한다). 요청 검증용 zod 스키마가 그대로 문서에 들어간다
- 관련 문서: [ERD 설계서](./erd.md), [계산 공식](./pricing-formula.md)

권한 표기: **C** 고객(본인 것만) · **O** 운영자 · **A** 관리자 · **S** 외부 시스템(서비스 토큰, 허용 범위 안에서) · **G** 비회원(본인 세션 것만) · **공개** 로그인 불필요

## 목차

- [0. 공통 규칙](#0-공통-규칙)
- [1. 핵심 흐름](#1-핵심-흐름)
- [2. 인증·회원·비회원 세션](#2-인증회원비회원-세션)
- [3. 파일·형상 분석](#3-파일형상-분석)
- [4. 재질·후공정 조회](#4-재질후공정-조회)
- [5. 견적·품목](#5-견적품목)
- [6. 견적 검토 큐](#6-견적-검토-큐)
- [7. 주문](#7-주문)
- [8. 결제·외부 연동·알림](#8-결제외부-연동알림)
- [9. 마스터·정책·통계·사용자](#9-마스터정책통계사용자)
- [10. 기타](#10-기타)
- [11. 에러 코드](#11-에러-코드)
- [12. 내부 계약](#12-내부-계약)
- [13. 구현 검증 시나리오](#13-구현-검증-시나리오)
- [14. 자연어 3D 작업](#14-자연어-3d-작업)
- [15. 작품 안내·주문](#15-작품-안내주문)

## 0. 공통 규칙

### 경로·형식

기본 경로 `/api/v1`. JSON, 필드는 camelCase, enum은 UPPER_SNAKE_CASE. 생성·수정은 리소스 경로, 상태 전이·행위는 하위 동사 경로(`/finalize`, `/approve`).

### 인증

- 사용자: `Authorization: Bearer <accessToken>`. accessToken은 JWT 15분(`sub`는 사용자 `publicId`, `tokenVersion` 포함). refresh 토큰은 httpOnly·Secure·SameSite=Strict 쿠키, `/api/v1/auth` 경로 한정, 교체형. 로그인 유지(`rememberMe: true`)면 14일 영속 쿠키, 아니면 세션 쿠키(브라우저를 닫으면 삭제)·서버 만료는 로그인 시각 + 1일(갱신해도 늘지 않음). 신뢰 기기 쿠키는 같은 속성, 90일, 로그인 실패 제한에 쓴다
- 외부 시스템: `Authorization: Bearer <serviceToken>` + 허용 범위(`scopes`). 서비스 토큰은 `svc_`로 시작하고 DB에는 해시만 저장. 헤더가 없거나 폐기된 토큰·모르는 토큰은 `401 UNAUTHORIZED`, 허용 범위 밖은 `403 FORBIDDEN`
- 역할 검사: 표의 권한(C 고객 · O 운영자 · A 관리자) 밖이면 `403 FORBIDDEN`. 역할은 토큰이 아니라 요청마다 DB에서 읽는다 → 강등이 바로 반영
- 인증 가드는 요청마다 사용자의 `status`(=`ACTIVE`)·`deleted_at`·`tokenVersion`을 확인한다(캐시 없이 요청마다 DB 조회) → 비활성·강등·탈퇴가 즉시 반영. 쓰기 요청은 업무 트랜잭션 안에서 한 번 더 확인한다 ([동시성](#동시성))
- CSRF: 쿠키를 받거나 쓰는 요청은 SameSite=Strict 쿠키에 더해 `X-Requested-With` 헤더 필수(비어 있지 않은 값, 프론트는 `XMLHttpRequest`). 없으면 `403 FORBIDDEN`. 대상은 가입·로그인·`/auth/refresh`·`/auth/logout`·`/auth/password-reset`, 그리고 Authorization 없이 비회원 쿠키로 보내는 요청(회원·비회원 겸용 API는 Authorization이 없을 때만 검사). 탈퇴(`DELETE /me`)는 Authorization으로 인증하고 refresh 쿠키를 지우기만 해 대상이 아니다(쿠키를 읽어 쓰지 않으므로 위조 요청이 할 수 있는 것이 없다)

### 요청 주체·로그인

- `Authorization` 헤더가 있으면 **회원으로만** 판단하고 비회원 쿠키는 무시한다. 비회원 쿠키는 로그인하지 않은 요청과 가져오기(`/guest-session/*`)에서만 쓴다
- 비회원은 파일 업로드·품목 담기·견적 확정까지 할 수 있다(임시 세션 쿠키). 검토 큐로 가는 시점과 구매·주문은 로그인 필요 ([비회원 세션](#비회원-세션))

### 식별자

- 내부 UUID는 노출하지 않는다. 업무 번호가 없는 리소스(파일, 사용자, 검토 건, 서비스 클라이언트)는 `publicId` (예: `fil_8Kd2xQ`)
- 견적·주문: `quoteNo`, `orderNo`. 번호는 최소 4자리, 하루 9,999를 넘으면 자릿수를 늘린다
- 품목 `itemNo`: 견적은 견적 안 순번 정수(1~99). 주문은 요청·응답·경로 변수·`itemNos` 배열 모두 **전체 번호 문자열** (`ORD-261020-0003-01`)
- 업무 번호는 순번이라 추측할 수 있다 → **모든 요청에서 소유·권한을 먼저 확인하고 남의 것은 항상 `404`**. 존재 여부를 `409` 등으로 드러내지 않는다

### 금액·단위·일시

- 금액: 정수(원) + 상위 객체에 `currency`, 합계는 64비트 정수 범위. 견적서 `summary.totalWithVat`와 주문 `chargeAmount`는 같은 값 (공급가 + 부가세 = 청구 금액)
- 단위: 길이 mm, 부피 mm³, 면적 mm², 시간 초. 화면 변환은 프론트가 한다
- 일시: ISO 8601 UTC (`2026-10-20T01:30:00Z`). `occurredAt`은 외부 시스템만 직접 보내고, 서버 시각 + 5분보다 미래면 `400`. 그 외 요청은 서버 시각

### 목록

```text
GET /api/v1/quotes?page=1&size=20
→ { "items": [ ... ], "page": 1, "size": 20, "total": <전체 건수> }
```

### 에러 형식

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "...", "details": { } } }
```

- `400 VALIDATION_FAILED`의 필드별 사유: `details.fields: [{ "path": "items.0.quantity", "reason": "..." }]`
- 서버 내부 오류는 내용을 숨기고 `500 INTERNAL_ERROR`

코드 목록은 [11. 에러 코드](#11-에러-코드).

### 처리 순서

원칙은 이 순서이고, 엔드포인트마다 적은 판정 순서가 있으면 그것을 따른다. 예: `POST /orders`는 `quoteNo` 형식 `400`을, `POST /model-jobs/interpret`는 본문 `400`을 `404`보다 먼저 보고, 상태 이벤트의 남의 `itemNos`는 멱등성 확인 전에 `400`이다. 품목 옵션 수정·`PATCH /quotes/{quoteNo}`는 `DRAFT` 검사(`409 QUOTE_NOT_EDITABLE`)를 본문 검증(`400`)보다 먼저 하고, `GET /files/{fileId}/download-url`은 `purpose` 검증(`400`)을 소유 확인(`404`)보다 먼저 한다.

1. 인증·허용 범위
2. 소유 확인 (남의 것은 `404`)
3. 멱등성 키 조회
4. 요청 검증
5. 상태 검사·업무 처리

소유는 대상 행을 잠그거나 조건부로 갱신할 때 한 번 더 확인한다(그 사이 가져오기로 소유자가 바뀌었으면 `404`). 잠금 순서는 [ERD 설계서](./erd.md) 1장 공통 규칙.

### 멱등성

- 헤더 `Idempotency-Key`. 키는 요청 주체(회원·비회원 세션·외부 시스템)별로 구분한다
- **필수**: `POST /orders`, 외부 시스템의 모든 상태 변경 (없으면 `400 IDEMPOTENCY_KEY_REQUIRED`). **권장**: `POST /quotes/{quoteNo}/finalize`, `POST /quotes/{quoteNo}/revisions`
- 응답 기록은 업무 트랜잭션 안에서 저장한다(원자적). 같은 키 + 같은 메서드·경로·본문 → 처음 응답 + `Idempotent-Replayed: true` 헤더. 하나라도 다르면 `409 IDEMPOTENCY_KEY_REUSED`, 처리 중이면 `409 IDEMPOTENCY_KEY_IN_PROGRESS`
- **저장하는 응답은 2xx와, 본문만으로 결정되는 형식 오류(400)뿐**. 상태·시점에 따라 달라지는 응답(401·404·409·410·422, 비활성 재질·미래 시각 같은 400)은 저장하지 않고, 재시도하면 다시 판단한다
- 자세한 규칙: [ERD 설계서](./erd.md) 7장 결제·외부 연동·알림·발번

### 동시성

- 상태를 바꾸는 요청은 대상 행을 잠그거나, 현재 상태를 조건으로 거는 한 문장으로 바꾼다. 이미 다른 요청이 처리했으면 `409`
- **회원·운영자·관리자의 모든 쓰기 요청**은 요청자 행을 공유 잠금으로 잡고 계정 상태·역할·`tokenVersion`을 다시 확인한다(탈퇴·비활성화·강등과 동시에 진행되지 않게). 어긋나면 `401 UNAUTHORIZED`. 사용자 관리 요청은 활성 관리자 행 전체 잠금으로 대신한다

### 호출 제한

- 대상: 공개 인증 API(가입·로그인·재설정·초대 수락), 비회원 세션 시작, 업로드 URL 발급, 견적 생성, 미리보기(`estimate`), AI 해석. IP·계정·비회원 세션 기준으로 세고, 넘으면 `429 RATE_LIMITED`
- 로그인 실패: IP·(이메일, IP)·이메일·기기 단위, 이메일 단위는 신뢰 기기 제외. 비회원 세션 시작: 새 세션 IP 1시간 60번. 업로드 URL 발급: 회원·비회원 세션 1분 60번, IP 1분 120번. 작품 목록·번호 조회: IP 1분 600번(전시장 와이파이를 함께 쓰는 관람객 기준). 견적 생성: 하루 회원 100건, 비회원 세션·IP 50건 (만들어진 견적만 센다. 버린 견적·[다시 견적](#post-ordersordernoreorder--다시-견적-p1) 포함, 넘으면 `reason: DAILY_QUOTE_LIMIT`)
- 카운터는 API 인스턴스가 함께 보는 DB(`rate_limit_counters`)에서 센다. IP·이메일은 서버 비밀 키 HMAC으로 해시한다

### 파일 저장소

운영 KakaoCloud Object Storage / 로컬 MinIO (S3 호환). 경로: `uploads/` 서명 PUT 임시(1일 뒤 자동 삭제) · `files/` 불변 원본 · `analyses/` 공유 출력용 파일.

### SSE

브라우저 기본 `EventSource`는 Authorization 헤더를 못 붙이므로 fetch 기반 클라이언트를 쓴다. 회원은 Authorization 헤더, 비회원은 세션 쿠키. 서버 간 전달은 `pg_notify('quote_events')` 한 채널이라 API가 여러 대여도 전달된다.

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
    and 견적 작성 (장바구니 = DRAFT 견적의 품목)
        FE->>API: POST /quotes (품목 = 파일 + 옵션 여러 개, 사양서) → DRAFT
        FE->>API: POST /quotes/{quoteNo}/items (파일 추가)
        FE->>API: POST /quotes/{quoteNo}/interpret → 품목별 옵션 제안
        loop 분석이 QUEUED·RUNNING인 동안 3초마다
            FE->>API: GET /quotes/{quoteNo} (알림 유실 대비)
        end
    end
    FE->>API: POST /quotes/{quoteNo}/estimate → 품목별 가격 + 합계 미리보기 (저장 안 함)
    FE->>API: POST /quotes/{quoteNo}/finalize → QUOTED 또는 IN_REVIEW (품목 하나만 걸려도 전체)
    FE->>API: POST /orders { quoteNo, revisionNo } (Idempotency-Key)
    API-->>FE: orderNo (RECEIVED, UNPAID)
    Note over API: 운영자: 검토 시작(REVIEWING) → 결제 확인(PAID) → 제작 투입(QUEUED)
    MES->>API: GET /orders?status=QUEUED
    MES->>API: GET .../items/{itemNo}/production-file → 출력 파일(mm)
    MES->>API: POST /orders/{orderNo}/status-events (PRINTING) → 201 받은 뒤 출력 시작
    MES->>API: POST /orders/{orderNo}/status-events (COMPLETED)
    MES->>API: POST /orders/{orderNo}/status-events (SHIPPED)
```

- **견적서 1장 = 품목 여러 개** (파일별 재질·수량·후공정). 장바구니 = `DRAFT` 견적의 품목 목록. 구매는 견적서 단위, 주문 1건 = 견적서 1장
- 옵션을 고르는 동안은 저장하지 않는 미리보기(`estimate`)로 실시간 계산한다
- 결제: 주문 생성 시 `UNPAID` → 운영자가 결제 확인 → `PAID`. `REVIEWING → QUEUED`는 `PAID`일 때만

## 2. 인증·회원·비회원 세션

| 메서드 | 경로 | 하는 일 | 권한 |
|---|---|---|---|
| POST | `/auth/signup` | 가입 | 공개 |
| POST | `/auth/login` | 로그인 | 공개 |
| POST | `/auth/refresh` | accessToken 재발급 | 공개 |
| POST | `/auth/logout` | 로그아웃 | 공개 (refresh 쿠키) |
| POST | `/auth/accept-invite` | 운영자 초대 수락 | 공개 |
| POST | `/auth/password-reset` | 비밀번호 재설정 (P1) | 공개 |
| GET | `/me` | 내 정보 | C O A |
| PATCH | `/me` | 내 정보 수정 (P1) | C O A |
| DELETE | `/me` | 탈퇴 (P1) | C |
| GET | `/me/addresses` | 내 배송지 목록 | C |
| POST | `/me/addresses` | 배송지 추가 | C |
| PATCH | `/me/addresses/{addressId}` | 배송지 수정·기본 지정 | C |
| DELETE | `/me/addresses/{addressId}` | 배송지 삭제 | C |
| POST | `/guest-session` | 비회원 세션 시작 | 공개 |
| POST | `/guest-session/claim` | 비회원 견적 가져오기 (로그인 직후) | C |

### `POST /auth/signup` — 가입

이메일·비밀번호로 가입한다. 역할은 `CUSTOMER` 고정. 이메일은 공백을 지우고 소문자로 정규화한다. 가입하면 바로 로그인 상태가 되고 응답 본문·쿠키는 로그인과 같다(상태는 `201`, 로그인은 `200`).

| 요청 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `email` | string | O | 255자 이하. 탈퇴 계정용 `@withdrawn.invalid` 주소는 `400` |
| `password` | string | O | 8~128자 |
| `name` | string | O | 1~100자(앞뒤 공백 제거). 2026-11-14 2차 QA 24부터 필수 |
| `phone` | string | O | 주문 받는 분 연락처(7장 `shipping.phone`)와 같은 형식: 휴대폰(010·011·016~019)·02·지역번호(0[3-6][1-5])·070, 하이픈 허용. 적은 그대로 저장. 2차 QA 24부터 필수 |
| `agreements` | object | O | 필수 약관 동의 `{ termsOfService: true, privacyPolicy: true }`. 둘 다 `true`가 아니면 `400 VALIDATION_FAILED`(`details.fields[].path`가 `agreements` 또는 `agreements.privacyPolicy`처럼 어느 칸인지 가리킨다) |

- 호출 제한: IP당 1시간 10회
- 약관 동의는 종류별로 동의 시각과 **서버가 정한 현재 약관 버전**을 저장한다(요청으로 버전을 받지 않는다. 약관 본문을 받기 전까지 임시 버전 `2026-11-draft`, [ERD 5.13](./erd.md#513-약관-동의)). 응답에는 넣지 않는다. 운영자 초대 수락은 직원 계정이라 동의를 받지 않는다

**에러**: `400 VALIDATION_FAILED` · `403 FORBIDDEN` (`X-Requested-With` 헤더 없음, [CSRF](#인증)) · `409 EMAIL_ALREADY_EXISTS` · `429 RATE_LIMITED`

### `POST /auth/login` — 로그인

`ACTIVE` 계정만 로그인된다. 성공하면 accessToken + refresh 쿠키 + 신뢰 기기 쿠키를 준다. 요청 `{ email, password, rememberMe? }` (`rememberMe`: 로그인 유지 체크박스, 생략 = false).

```json
200 OK
{ "accessToken": "eyJ…", "expiresIn": 900, "user": { "publicId": "usr_8Kd2xQ0aZp", "email": "kim@example.com", "role": "CUSTOMER", "name": "김오리" } }
```

- 쿠키: refresh 쿠키(`Path=/api/v1/auth`), `trusted_device_{이메일 해시}`(90일, 같은 경로). 둘 다 httpOnly·Secure·SameSite=Strict
- **고객 · 관리자 로그인 분리**: refresh 쿠키 이름은 계정 역할로 정한다. 고객은 `refresh_token`, 운영자 · 관리자는 `refresh_token_staff`. 한 브라우저에서 관리자 창(`/backoffice/…`)과 고객 창이 각자 로그인을 유지하고, 한쪽 로그인 · 로그아웃이 다른 쪽을 덮어쓰거나 끊지 않는다. 프론트는 모든 요청에 탭의 쪽을 `X-Auth-Audience: customer | backoffice`로 싣는다
- **로그인 창 검사**: `X-Auth-Audience`를 주면 그쪽 계정만 받는다. 비밀번호가 맞아도 다른 쪽 계정(고객 창에 운영자 · 관리자, 관리자 창에 고객)이면 로그인 묶음과 쿠키를 만들기 전에 `403 WRONG_LOGIN_AUDIENCE`(`details.role`: 그 계정의 역할). 비밀번호는 맞았으므로 실패로 세지 않는다. 헤더가 없으면 검사하지 않는다
- **로그인 유지**(`rememberMe`): true면 `refresh_token`에 `Max-Age` 14일(브라우저를 닫아도 유지), 서버 refresh 만료도 14일. false·생략이면 `Max-Age` 없는 세션 쿠키(브라우저를 닫으면 삭제)이고 서버 refresh 만료는 로그인 시각 + 1일로 고정(갱신해도 늘지 않음) → 탭을 열어 둬도 하루 뒤엔 다시 로그인. 선택은 로그인 묶음(`refresh_families.remember_me`)에 남아 `/auth/refresh`가 같은 종류로 다시 준다. 브라우저의 "이전 세션 복원" 기능은 세션 쿠키를 되살릴 수 있어 완전한 로그아웃을 보장하진 않는다. 가입 직후 세션은 로그인 유지와 같다(가입 화면엔 체크박스가 없어 예전처럼 14일). 이 칸이 생기기 전 로그인 묶음은 마이그레이션 0024에서 로그인 유지로 둔다

**실패 제한** (계정은 잠그지 않음)
- 한도(15분 창): IP 30회 · (이메일, IP) 5회 · 이메일 10회 · 신뢰 기기 10회. 한도에 닿는 시도부터 다음 시도를 30초 거부하고, 거부가 끝난 뒤 첫 시도는 다시 확인한다. 또 실패하면 거부 시간을 두 배씩(최대 5분)
- IP·(이메일, IP) 단위 한도를 넘으면 최대 5분 동안 `429 RATE_LIMITED`. 이메일 단위 한도를 넘으면 **신뢰 기기 쿠키**가 없는 시도만 `429` (신뢰 기기 = 전에 이 계정으로 로그인에 성공한 브라우저. 계정 `publicId`·`tokenVersion`에 묶인다)
- 실패 수는 비밀번호 확인 전에 먼저 올린다 → 동시 요청으로 한도를 넘기지 못한다

**에러**: `401 INVALID_CREDENTIALS` (비밀번호가 틀림, 계정이 `ACTIVE`가 아님. 계정이 있든 없든 같은 응답이고 실패로 센다) · `403 FORBIDDEN` (`X-Requested-With` 헤더 없음, [CSRF](#인증)) · `403 WRONG_LOGIN_AUDIENCE` (다른 쪽 로그인 창) · `429 RATE_LIMITED` (`details.reason: LOGIN_THROTTLED`)

### `POST /auth/refresh` — accessToken 재발급

accessToken을 다시 발급하고 refresh 토큰을 교체한다. 본문 없이 refresh 쿠키로 보낸다. `X-Auth-Audience: backoffice`면 `refresh_token_staff`, 없거나 `customer`면 `refresh_token`을 읽고, 응답 `{ accessToken, expiresIn }`과 함께 같은 이름의 새 쿠키를 준다. 쿠키 종류(영속 14일 / 세션)와 서버 만료(갱신 + 14일 / 로그인 + 1일 고정)는 로그인 때 고른 로그인 유지를 따른다.

- 로그인 묶음 행을 잠근다. 묶음이 폐기됐으면 `401 UNAUTHORIZED`. 토큰의 발급 시점 `tokenVersion`이 현재 값과 다르면(비밀번호 재설정·역할 변경 등과 동시에 발급된 토큰 포함) 그 묶음을 폐기하고 `401 UNAUTHORIZED`
- 이미 교체에 쓴 토큰이 30초 안에 다시 오면(탭 동시 갱신) 폐기하지 않고 `401 REFRESH_TOKEN_ROTATED` → 프론트가 한 번 다시 시도. 이 유예는 **토큰당 1번**. 또 오거나 30초가 지나 다시 오면 탈취로 보고 그 로그인 묶음 전체를 폐기 → `401 UNAUTHORIZED`
- 유예 안에서도 새 토큰은 주지 않는다. 첫 응답이 유실돼 쿠키가 바뀌지 않았다면 다시 로그인해야 한다(보안 우선)
- 토큰 주인의 역할이 요청한 쪽이 아니면(관리자 쿠키가 생기기 전에 받은 운영자의 `refresh_token` 등) 그 묶음을 폐기하고 `401 UNAUTHORIZED` → 그쪽 로그인 창에서 다시 로그인한다

**에러**: `401 UNAUTHORIZED` · `401 REFRESH_TOKEN_ROTATED` · `403 FORBIDDEN` (`X-Requested-With` 헤더 없음, [CSRF](#인증))

### `POST /auth/logout` — 로그아웃

현재 refresh 토큰의 로그인 묶음(`family_id`) 전체를 폐기한다. 묶음 행을 잠가 동시 교체로 새로 생긴 토큰까지 막는다. 이미 교체에 쓴 토큰으로 와도 같은 묶음을 끊으므로, 탈취한 쪽이 먼저 교체했어도 함께 끊긴다.

- 응답 `204`, `X-Auth-Audience` 쪽 쿠키(`backoffice`면 `refresh_token_staff`, 아니면 `refresh_token`)만 지운다. 다른 쪽 로그인은 그대로다. 쿠키가 없거나 모르는 토큰이어도 `204`
- `X-Requested-With` 헤더가 없으면 `403 FORBIDDEN` ([CSRF](#인증))

### `POST /auth/accept-invite` — 초대 수락

초대 토큰 + 비밀번호 → `INVITED` 계정만 `ACTIVE`가 된다. 토큰이 무효·만료·사용됨이거나 계정이 `INVITED`가 아니면 `400 TOKEN_INVALID`.

- 요청 `{ token, password }` (비밀번호 8~128자). 응답 `204`. 로그인은 따로 한다(쿠키를 쓰지 않아 CSRF 헤더 불필요)
- 호출 제한: IP당 1시간 10회

### `POST /auth/password-reset` — 비밀번호 재설정 (P1)

한 경로가 본문 모양으로 두 동작을 나눈다. 두 모양을 섞거나 다른 필드가 있으면 `400 VALIDATION_FAILED`.

- **재설정 메일 요청** `{ email }`: 이메일이 있든 없든 같은 `202`(본문 없음). 실제 발송은 `ACTIVE` 계정에만, 이메일당 시간당 3번까지. 탈퇴 계정용 `@withdrawn.invalid` 주소는 가입과 같이 `400 VALIDATION_FAILED`
  - 메일 링크는 고객 계정이면 `/password-reset?token=…`, 운영자 · 관리자 계정이면 관리자 쪽 `/backoffice/password-reset?token=…`이다(프론트의 로그인 창이 고객 · 관리자로 나뉘어, 바꾼 뒤 그 계정이 로그인할 창으로 이어지게 한다). 1시간 동안 한 번만 쓸 수 있다. 새로 요청하면 그 전 링크는 폐기된다(마지막 링크만 유효)
  - 메일 발송은 응답을 기다리게 하지 않는다(발송 시간만큼 계정이 있을 때만 늦어지지 않게). 발송이 실패하면 다시 요청한다. 실패한 발송도 시간당 3번에 센다
- **토큰으로 변경** `{ token, password }` (비밀번호 8~128자): 응답 `204`. 토큰이 무효·만료·사용됨이거나 계정이 `ACTIVE`가 아니면 `400 TOKEN_INVALID`
  - 변경되면 `tokenVersion` +1, 모든 refresh 토큰과 쓰지 않은 초대·재설정 링크를 폐기한다. 로그인은 따로 한다
  - 재설정을 끝낸 브라우저에 신뢰 기기 쿠키를 새로 발급한다 → 로그인 실패 제한이 걸려 있어도 그 브라우저로 로그인된다
- 쿠키를 쓰므로 `X-Requested-With` 헤더가 필요하다(두 동작 모두, [CSRF](#인증))
- 호출 제한: 요청·변경을 합쳐 IP당 1시간 10회(그 IP의 첫 호출부터 1시간). 넘으면 `429 RATE_LIMITED`
  - 요청과 변경이 한도를 같이 쓰므로, 같은 IP에서 메일 요청이 많았으면 **유효한 링크로 변경해도 `429`**가 난다. 화면은 "잠시 후(최대 1시간) 다시 시도"를 안내한다
  - 기다리는 동안 링크의 1시간이 지나면 다시 시도할 때 `400 TOKEN_INVALID`가 난다. 화면은 다른 무효 링크처럼 재설정 메일을 다시 요청하게 안내한다

**에러**: `400 VALIDATION_FAILED` · `400 TOKEN_INVALID` · `403 FORBIDDEN` (`X-Requested-With` 헤더 없음) · `429 RATE_LIMITED`

### `GET /me` · `PATCH /me` — 내 정보

`PATCH`(P1)는 이름·연락처만 수정한다.

- `GET /me` 응답: `{ publicId, email, role, name, phone }`
- `PATCH /me` 요청 `{ name?, phone? }`: 보낸 항목만 바꾼다. 이름 · 연락처는 필수라 비울 수 없다(`null`·빈 칸은 `400`, 2026-11-14 2차 QA 24). 이름 1~100자, 연락처는 가입과 같은 형식(앞뒤 공백 제거). 빈 본문이나 다른 필드(이메일·역할 등)는 `400 VALIDATION_FAILED`. 응답 `200`은 `GET /me`와 같은 형식
- `PATCH /me`는 계정 상태를 조건으로 건 한 문장으로 바꾼다 → 탈퇴·비활성화·강등이 먼저 끝나면 `401 UNAUTHORIZED`
- Authorization 헤더가 없으면 `401 LOGIN_REQUIRED`, 토큰이 만료·무효이거나 `tokenVersion`이 다르면 `401 UNAUTHORIZED`

### `DELETE /me` — 탈퇴 (P1)

요청 `{ password }`로 현재 비밀번호를 재확인한다. 고객만(운영자·관리자 `403`). 성공은 `204`(본문 없음) + refresh 쿠키 삭제. 구현: S15P31D110-191.

- 사용자 행을 배타 잠금한 뒤 비밀번호를 확인한다(로그인 실패와 같은 단위로 셈). 틀리면 아래 409보다 먼저 `401` → 비밀번호 없이 주문·검토 여부가 드러나지 않는다
- 개인정보 익명화: 이메일 → `deleted+{publicId}@withdrawn.invalid`(형식이 맞는 고유 주소, 같은 이메일로 다시 가입 가능. 이 도메인은 가입·초대에 쓸 수 없다. 막기 전에 같은 주소로 가입한 계정이 있으면 `deleted+{publicId}.{무작위 hex 12자}@withdrawn.invalid`), 이름·전화·비밀번호 → 비움, `deletedAt` 기록. 알림의 받는 주소도 같은 익명 주소로
- 주문의 받는 분·배송지를 비우고, 저장해 둔 배송지([`/me/addresses`](#meaddresses--내-배송지-목록))를 모두 지운다
- 주문 품목이 참조하지 않는 견적의 고객 원문을 비운다 (리비전 원문·AI 호출 기록 포함). 주문 품목도, 주문된 견적의 현재 사양서도 아닌 회원 파일은 종류와 상관없이 원본을 삭제한다(파일 이름도 비움)
- 보내지 않은 알림(`PENDING`·`SENDING`)을 취소하고 메일에 붙인 PDF 저장본을 지우며(발송기의 보내기 직전 확인보다 먼저 취소된 것만 안 보낸다. 그 확인을 지나 보내는 중이던 메일은 탈퇴 뒤에 도착할 수 있고, 메일 서버가 받은 메일은 회수하지 않는다) `tokenVersion` +1, 모든 로그인 묶음·refresh·초대/재설정 토큰 폐기, 그 회원의 멱등성 키 삭제. 주문 기록과 가입 때의 약관 동의 기록(개인정보 없음, [ERD 5.13](./erd.md#513-약관-동의))은 유지한다
- 탈퇴 뒤에는 같은 access·refresh 토큰과 로그인이 모두 `401`. 다시 보내도 `401`이다

**에러**: `400 VALIDATION_FAILED` · `401 INVALID_CREDENTIALS` (로그인 실패로 센다) · `403 FORBIDDEN` · `409 ACCOUNT_HAS_ACTIVE_ITEMS` (`details.reason`: 끝나지 않은 주문 `ORDER_IN_PROGRESS`(출고·취소·반려 전) → 환불 대기 주문 `REFUND_PENDING` → 검토 중 견적 `QUOTE_IN_REVIEW`. 여러 개면 이 순서로 첫 번째) · `429 RATE_LIMITED` (로그인 실패 제한)

### `/me/addresses` — 내 배송지 목록

회원이 배송지를 미리 저장해 두고 주문할 때(05-3) 골라 쓴다. 고객만(운영자·관리자 `403`), 본인 것만 다룬다. 없거나 남의 `addressId`는 `404 NOT_FOUND`. 저장 한도는 회원당 10개.

- 주문은 고른 배송지의 값을 `POST /orders`의 `shipping`으로 **복사해** 보낸다. 주문과 배송지는 연결되지 않으므로 배송지를 고치거나 지워도 이미 한 주문의 받는 분·배송지는 바뀌지 않는다
- 배송지 한 건: `{ addressId, label, recipientName, phone, postalCode, address1, address2, note, isDefault }`. `label`(배송지 이름)·`note`(배송 요청)는 없으면 `null`. `phone`은 숫자만
- `GET /me/addresses` → `{ items: [배송지], limit: 10 }`. 기본 배송지가 맨 앞, 그다음은 최근에 추가한 순
- `POST /me/addresses` 요청 `{ recipientName, phone, postalCode, address1, address2, note?, label?, isDefault? }` → `201` 배송지 한 건. 받는 분·연락처·주소 규칙은 [`POST /orders`의 `shipping`](#post-orders--주문하기)과 같다(같은 검증 스키마). `label`은 0~30자, 빈 칸(`""`·공백)은 없음. **첫 배송지는 `isDefault`와 상관없이 기본 배송지**가 되고, 그 뒤로는 `isDefault: true`일 때만 기본 배송지를 옮긴다. 이미 10개면 `409 ADDRESS_LIMIT_REACHED`(`details.limit`)
- `PATCH /me/addresses/{addressId}` 요청은 위 항목 중 바꿀 것만 → `200` 배송지 한 건. `label`·`note`는 `null`·빈 칸이면 지운다. 그 밖의 항목은 비울 수 없다(`400`). `isDefault`는 `true`만 받는다: 기본 배송지는 다른 배송지를 기본으로 지정해서만 바뀐다(`false`는 `400`). 빈 본문·모르는 필드도 `400 VALIDATION_FAILED`
- `DELETE /me/addresses/{addressId}` → `204`. 기본 배송지를 지우면 가장 최근에 추가한 배송지가 기본이 된다 → 배송지가 하나라도 있으면 기본 배송지가 있다
- 쓰기(추가·수정·삭제)는 요청자 행을 **배타 잠금**으로 잡고 계정 상태를 다시 확인한 뒤 한다([동시성](#동시성), [ERD 5.14](./erd.md)) → 동시에 추가해도 10개를 넘지 않고 기본 배송지는 하나다. 탈퇴가 먼저 끝나면 `401 UNAUTHORIZED`
- 탈퇴(`DELETE /me`)하면 저장한 배송지를 모두 지운다

**에러**: `400 VALIDATION_FAILED` (`details.fields[].path`는 `phone`·`postalCode`처럼 항목 이름) · `401 LOGIN_REQUIRED`·`UNAUTHORIZED` · `403 FORBIDDEN` (고객 아님) · `404 NOT_FOUND` · `409 ADDRESS_LIMIT_REACHED`

### `POST /guest-session` — 비회원 세션 시작

유효한 세션 쿠키가 있으면 그대로 쓰고, 없으면(만료·닫힘·모르는 토큰 포함) 새로 만들어 쿠키를 발급한다. 응답은 언제나 `204`(본문 없음, 쿠키만). Authorization이 있으면 아무것도 하지 않는다. 프론트는 첫 업로드 전에 한 번만 부른다. 여러 파일을 동시에 올리기 전에, 탭 사이에서도 Web Locks로 하나만 부른다.

**에러**: `403 FORBIDDEN` (Authorization도 `X-Requested-With`도 없음) · `429 RATE_LIMITED` (새 세션 IP당 1시간 60번. 이미 있는 세션을 돌려줄 때는 세지 않음)

### `POST /guest-session/claim` — 비회원 견적 가져오기

로그인·가입 직후 프론트가 부른다. 비회원 세션의 그 견적과 연결된 묶음을 내 계정으로 옮긴다. 요청 `{ quoteNo }`(Authorization + 비회원 쿠키). 응답 `200 { "quoteNos": [ ... ] }` = 옮긴 견적 번호(버린 견적은 빼고 번호순).

- 견적·파일 행의 주인만 바꾼다 → 견적 번호·파일 id·분석 결과·AI 해석 회차·리비전이 그대로다. 회원 진행 중 `DRAFT` 상한은 적용하지 않는다
- 묶음: 그 견적이 쓰는 파일(품목·뺀 품목·리비전 품목·사양서) → 그 파일들을 쓰는 세션의 다른 견적(버린 견적 포함) → 그 견적들의 파일… 을 끝까지 따라간 것. 한 파일의 주인이 둘로 갈리지 않게 함께 옮긴다
- 이미 내 견적이면(같은 요청 재시도) 세션 상태와 관계없이 `200 { "quoteNos": [quoteNo] }`
- 세션에 남은 것(삭제되지 않은 3D 파일·업로드 중인 파일·버리지 않은 견적)이 없으면 세션을 닫고 쿠키를 지운다. 견적에 붙지 않은 사양서는 세지 않는다
- 옮긴 견적의 AI 해석이 모델 응답을 기다리던 중이면 그 해석은 포기로 닫는다. 늦게 끝난 비회원 해석 요청은 결과를 저장하지 않고 `401 GUEST_SESSION_REQUIRED`(세션이 닫힘) 또는 `404`(세션 유지)로 끝나며, 회원은 바로 다시 해석할 수 있다(포기한 회차도 1회로 센다)

**에러**: `400 VALIDATION_FAILED` · `401 LOGIN_REQUIRED` (Authorization 없음) · `401 UNAUTHORIZED` (토큰 만료·무효) · `403 FORBIDDEN` (운영자·관리자 계정) · `404 NOT_FOUND` (세션에 없는 견적: 다른 세션·다른 회원·없는 번호·버린 견적) · `409 GUEST_SESSION_NOT_CLAIMABLE` (세션이 만료됐거나 닫힘. 쿠키가 없거나 모르는 토큰이어도 같음)

### 비회원 세션

**발급**: 비로그인 상태에서 첫 업로드 전에 `POST /guest-session`으로 시작한다. 가져오기로 세션이 닫힌 뒤에도 같은 방법으로 새로 시작한다. 업로드 URL 발급은 세션을 만들지 않으므로 파일 여러 개를 동시에 올려도 세션은 하나. 쿠키는 httpOnly·Secure·SameSite=Strict, DB에는 토큰 해시만 저장한다.

**유효기간**: 마지막 활동 + 30일. 활동하면 다시 계산하고(1분에 한 번만 갱신, ERD 5장 활동 시각 갱신) 생성 시점 기준 상한은 없다 → 확정한 견적의 유효기간(14일)보다 항상 길다. 활동을 갱신할 때만 쿠키도 다시 내려 `Max-Age`를 서버 만료와 맞춘다. 1분 안의 다음 요청에는 쿠키를 내리지 않는다.

**소유 확인**: 비회원 요청은 쿠키의 세션과 파일·견적의 `guest_session_id`가 같을 때만 허용한다(다르면 `404`). 로그인한 요청(Authorization 있음)에서는 쿠키를 소유 판정에 쓰지 않는다.

**CSRF**: [인증](#인증)의 CSRF 규칙을 따른다 (Authorization 없이 보내는 비회원 요청은 `X-Requested-With` 필수).

**남용 방지**
- 세션당 파일 20개(업로드 중 파일 포함). 업로드 URL 발급 때 자리를 차지하고 1시간 정리·삭제 때 풀린다. 크기·형식으로 거절된 파일은 바로 삭제 처리돼 빠진다. 넘으면 `429`(`GUEST_FILE_LIMIT`) + 로그인 안내
- 진행 중 `DRAFT` 20개(버린 것 제외), 하루 견적 생성 50건(버린 견적 포함), 세션·IP 기준 호출 제한 → `429 RATE_LIMITED`

**가져오기**: 로그인·가입 API는 아무것도 옮기지 않는다. 로그인을 받은 그 견적을 프론트가 `POST /guest-session/claim`으로 옮긴다 (범위는 위 카드, [ERD 설계서](./erd.md) 5장 회원·인증). 공용 PC에서 앞사람이 남긴 다른 견적까지 내 계정으로 들어오지 않게 그 견적의 묶음만 옮긴다. 만료되지 않은 세션을 `CUSTOMER` 계정으로만.

**로그인 전에 시작한 업로드**: 로그인 전에 받은 업로드 URL의 `complete`는 Authorization 없이 세션 쿠키로 보낸다. Authorization이 있으면 회원으로 판단해 비회원 파일은 `404` → 업로드를 마친 뒤 그 파일을 쓰는 견적을 가져오면 함께 옮겨진다. 견적에 붙지 않은 파일은 세션에 남는다.

**가져온 뒤**
- 묶음에 들지 않은 파일·견적은 세션에 남고 세션 토큰도 유지된다. 세션에 남은 것(3D 파일·견적·업로드 중인 파일)이 없으면 세션을 닫고 토큰을 무효로 한다. 업로드가 끝났는데 견적에 붙지 않은 사양서는 세지 않고 정리한다
- 잠금: 가져오기, 그리고 상한을 검사하는 업로드 URL 발급·견적 생성은 세션 행을 배타 잠금, 그 밖의 비회원 쓰기 요청(품목 추가·수정 포함)은 공유 잠금 → 둘이 동시에 진행되지 않고, 닫힌 세션에 새 파일이 생기지 않는다
- 삭제된 것을 포함해 파일·견적 행이 없는 세션은 만료 후 삭제한다

**로그인이 필요한 행위**: 검토 대상이 되는 견적 받기·옵션 변경, 구매, 주문 조회.

**정리**
- 세션 만료 후 30일이 지나면, 세션 소유로 남은 파일 중 회원 견적·주문 품목이 참조하지 않는 것만 원본을 삭제한다(공유 출력용 파일은 제외). 정리 대상 파일과, 이미 삭제된 세션 소유 파일의 파일 이름도 비운다
- 견적 행은 남긴다. 고객이 쓴 글(견적·품목·리비전 원문, AI 호출 입력·출력)은 비우고 사양서 원본도 삭제한다. 원본이 삭제된 파일이 품목에 있는 견적은 확정·구매할 수 없다
- 세션의 멱등성 키도 삭제한다 → 저장된 응답에 고객 원문 사본이 남지 않는다
- 하루 한 번 돌고, 마친 세션은 다시 정리하지 않는다 (ERD 5.12 `purged_at`)

## 3. 파일·형상 분석

| 메서드 | 경로 | 하는 일 | 권한 |
|---|---|---|---|
| POST | `/files/upload-url` | 업로드 URL 받기 | G C |
| POST | `/files/{fileId}/complete` | 업로드 완료 알리기 | G C |
| GET | `/files/{fileId}` | 파일 상태 | G C O A |
| PATCH | `/files/{fileId}` | 모델 파일 이름 바꾸기 | G C |
| GET | `/files/{fileId}/analysis` | 분석 상태·결과 | G C O A |
| GET | `/files/{fileId}/download-url` | 뷰어·확인용 다운로드 URL | G C O A |
| POST | `/files/{fileId}/reanalyze` | 다시 분석 (고객) | G C |
| POST | `/admin/files/{fileId}/reanalyze` | 다시 분석 (운영자) | O A |

### `POST /files/upload-url` — 업로드 URL 받기

| 요청 필드 | 타입 | 설명 |
|---|---|---|
| `fileName` | string | 파일 이름 (앞뒤 공백 제거 후 1~255자, 제어문자 불가). 형식은 확장자로 정한다(대소문자 무시, `.jpeg`도 JPG) |
| `sizeBytes` | int | 크기 (1 이상) |
| `kind` | enum | `MODEL`(STL·OBJ) · `SPEC_DOC`(PDF·PNG·JPG) |
| `unit` | enum | 파일 단위 `MM` · `INCH` (필수, 업로드 뒤 바꿀 수 없음) |

임시 키에 대한 서명 PUT URL(5분)을 준다. 크기와 `Content-Type`(형식별 값)을 서명에 고정하므로 **PUT 요청의 `Content-Type` 헤더는 응답의 `contentType` 값**이어야 한다(브라우저의 `File.type`은 .stl·.obj에서 비어 있을 수 있음). 비로그인이면 유효한 비회원 세션 쿠키가 있어야 한다(여기서 세션을 만들지 않음).

```json
201 Created
{ "fileId": "fil_8Kd2xQ0aZp", "uploadUrl": "https://…/uploads/7c1d….stl?X-Amz-…", "contentType": "model/stl", "expiresAt": "2026-10-26T06:05:00Z" }
```

**에러**: `400 UNSUPPORTED_FILE_FORMAT` (`MODEL`이 STL·OBJ가 아님, `SPEC_DOC`이 PDF·PNG·JPG가 아님) · `400 VALIDATION_FAILED` · `413 FILE_TOO_LARGE` (100MB 초과) · `401 GUEST_SESSION_REQUIRED` (→ `POST /guest-session` 후 다시 요청) · `403 FORBIDDEN` (운영자·관리자 계정) · `429 RATE_LIMITED` (비회원 파일 20개 초과면 `details.reason: GUEST_FILE_LIMIT`, 호출 한도 초과면 `RATE_LIMIT`) · `503 STORAGE_UNAVAILABLE` (저장소 설정 없음)

### `POST /files/{fileId}/complete` — 업로드 완료 알리기

임시 객체를 불변 키로 옮기고, `MODEL`이면 분석 작업을 만든다.

**처리 순서**
1. 주체 행(사용자·비회원 세션) 공유 잠금 → `UPLOADING → UPLOADED` 조건부 갱신(`deleted_at IS NULL`)으로 파일 행을 선점하고 바로 커밋한다(잠금·DB 연결을 저장소 작업 동안 쥐지 않음). 이긴 요청만 진행하고, 진 요청·재호출은 상태로 판단 (아래 "다시 호출하면")
2. 임시 객체 크기를 HEAD로 먼저 확인한다. 100MB 초과면 복사하지 않는다
3. 통과하면 **매번 새로 만든 불변 키**(`files/{임의 값}`, 경로에 내부 id 없음)로 서버 측 복사하고, 복사본의 크기를 다시 확인한다
4. 두 번째 트랜잭션에서 `storage_key`·`size_bytes`를 기록하고, `MODEL`이면 분석 작업·outbox를 만든다 → 커밋 → 임시 키 삭제. 복사 중(`UPLOADED`인데 `storage_key` 없음)에 파일을 쓰는 다른 요청은 `409 FILE_NOT_READY`

**실패할 때**
- 저장소 시간 제한은 HEAD 5초, 복사 30초. 넘거나 저장소 오류(5xx·연결 실패)면 `UPLOADING`으로 되돌리고 `503 STORAGE_UNAVAILABLE`·`Retry-After` → 그 뒤 같은 `complete`를 다시 호출
- 임시 객체가 없으면(PUT이 안 끝남) `UPLOADING`으로 되돌리고 `409 UPLOAD_NOT_FOUND`. 서명 URL이 아직 유효하면 같은 URL로 다시 PUT, 지났으면 새로 업로드
- 임시 객체의 크기(100MB 초과)·`Content-Type`(형식별 값과 다름)이 어긋나면 복사하지 않고, 파일을 `INVALID` + `rejectReason` + `deleted_at`으로 기록한다(`storage_key` 없음). 임시 키는 즉시 삭제 → `413 FILE_TOO_LARGE` / `400 UNSUPPORTED_FILE_FORMAT`
- 복사 직전에 임시 객체가 사라졌으면 `409 UPLOAD_NOT_FOUND`. 복사본이 없거나 크기가 원본과 다르면 저장소 문제로 보고 되돌린 뒤 `503 STORAGE_UNAVAILABLE`(남은 복사본은 고아 정리)
- 기록 전에 실패하면 `UPLOADING`으로 되돌린다. 파일은 다시 호출할 수 있다

**응답**: `200` + 파일 상태(`GET /files/{fileId}`와 같은 형식). `MODEL`이면 `analysis.status: QUEUED`.

**다시 호출하면**: 저장소를 건드리지 않고 파일 상태와, 있으면 분석 작업을 돌려준다(사양서는 작업 없음). 크기·형식으로 거절된 파일이면 처음과 같은 `413`/`400`, 그 밖에 삭제된 파일(1시간 정리, 견적에 붙지 않은 사양서의 24시간 정리 포함)이면 `410 FILE_DELETED`. 다른 요청이 아직 복사 중(또는 실패해 되돌린 뒤)이면 `409 FILE_NOT_READY` → 잠시 뒤 다시 호출.

이후 모든 읽기는 불변 키만 쓴다. 같은 서명 URL로 다시 올려도 원본은 바뀌지 않는다.

**에러**: `400 UNSUPPORTED_FILE_FORMAT` · `413 FILE_TOO_LARGE` · `409 UPLOAD_NOT_FOUND` · `409 FILE_NOT_READY` (먼저 간 같은 요청이 복사 중, 잠시 뒤 같은 요청을 다시. 프론트는 503·연결 끊김과 같이 자동으로 다시 부른다) · `410 FILE_DELETED` (1시간 안에 `complete`되지 않아 정리됨) · `503 STORAGE_UNAVAILABLE`

### `GET /files/{fileId}` — 파일 상태

고객은 자기 파일만, 운영자·관리자는 모든 파일을 본다. 거절·삭제된 파일도 오류 대신 상태로 준다(`rejectReason`·`deletedAt`).

```json
200 OK
{
  "fileId": "fil_8Kd2xQ0aZp", "kind": "MODEL", "format": "STL", "fileName": "bracket.stl", "sizeBytes": 1234567, "unit": "MM",
  "status": "UPLOADED", "rejectReason": null, "deletedAt": null, "createdAt": "2026-10-26T06:00:00Z",
  "analysis": { "status": "QUEUED", "failureReason": null }
}
```

- `status`: `UPLOADING` · `UPLOADED` · `INVALID`. `sizeBytes`는 `complete` 전에는 `null`
- `analysis`: 가장 최근 분석 작업의 상태(사양서·업로드 전은 `null`). 측정값은 `GET /files/{fileId}/analysis`

### `PATCH /files/{fileId}` — 모델 파일 이름 바꾸기

자기 `MODEL` 파일(올린 파일·말로 만들기로 등록한 결과)의 이름을 바꾼다(QA 8번). 견적(작성 중·견적서 받음)·주문 상태와 상관없이 바꿀 수 있고, 견적·주문 화면은 `fileId`로 이름을 다시 읽으므로 바로 새 이름이 보인다.

| 요청 필드 | 타입 | 설명 |
|---|---|---|
| `name` | string | 확장자를 뺀 새 이름. 앞뒤 공백 제거 후 끝의 `.stl`·`.obj`(대소문자 무시)는 한 번 떼고 받는다. 남은 이름 1~100자(UTF-16 길이), `\ / : * ? " < > \|`·제어문자 불가 |

서버가 업로드 때 정한 `format`의 확장자(`STL` → `.stl`, `OBJ` → `.obj`)를 붙여 저장한다. 보낸 확장자와 형식이 달라도 형식을 따른다(`OBJ` 파일에 `a.stl`이면 `a.obj`). 이 이름이 다운로드 `Content-Disposition` 이름이 된다.

```json
PATCH /files/fil_8Kd2xQ0aZp
{ "name": "고양이 피규어" }

200 OK
{ "fileId": "fil_8Kd2xQ0aZp", "kind": "MODEL", "format": "STL", "fileName": "고양이 피규어.stl", … }
```

**응답**: `200` + 파일 상태(`GET /files/{fileId}`와 같은 형식, 바뀐 `fileName`)

판정 순서: 남의 파일·사양서 `404` → 본문 `400` → 삭제 `410`. 소유는 주체 → 파일 행을 잠근 뒤 확인한다.

**에러**: `400 VALIDATION_FAILED` (이름이 비었거나 확장자뿐, 100자 초과, 쓸 수 없는 글자, 모르는 필드) · `401 GUEST_SESSION_REQUIRED` · `403 FORBIDDEN` (운영자·관리자 계정) · `404 NOT_FOUND` (없거나 남의 파일, 사양서 `SPEC_DOC`) · `410 FILE_DELETED` (삭제·정리된 파일)

### `GET /files/{fileId}/analysis` — 분석 상태·결과

분석 작업 상태 + 가장 최근 **계산 가능한 결과**(= 현재 분석기 버전으로 `SUCCEEDED`이면서 수리에 실패하지 않은 결과). 이 `computable`은 측정값을 보여 줄 수 있다는 뜻이고 견적 DFM의 `canCalculate`와는 다르다. 예를 들어 국소 벽 두께(v2) `NOT_RUN`·`FAILED`, 미세 피처 `FAILED`이면 여기서는 `true`이지만 견적은 `ANALYSIS_FAILED`로 검토에 간다(미세 피처 `NOT_RUN`은 경고로 계산한다, 12.1). 다시 분석해도 같은 결과라 재분석 대상이 아니다. 계산 가능한 결과가 없으면 가장 최근 성공 결과의 측정값(바운딩박스 등)을 `computable: false`로 함께 준다 → 수리에 실패한 메시도 3D 미리보기에 치수를 보여 준다. 사양서(`SPEC_DOC`)는 `404`.

```json
200 OK
{
  "status": "SUCCEEDED", "attempts": 1, "failureReason": null, "measuredTarget": "ORIGINAL", "repairStatus": "NOT_NEEDED",
  "bboxMm": { "x": 40.0, "y": 20.0, "z": 30.0 }, "volumeMm3": 9062.0, "surfaceAreaMm2": 5400.0, "overhangRatio": 0.412,
  "isWatertight": true, "isManifold": true, "hasSelfIntersection": false, "computable": true,
  "notice": null, "canRetry": false
}
```

- `status`·`attempts`·`failureReason`는 가장 최근 작업, 측정값은 가장 최근 계산 가능한 결과(없으면 가장 최근 성공 결과). "최근"은 작업 완료 시각 기준 ([ERD 설계서](./erd.md) 3.6). 측정값은 mm, 아직 없으면 `null`
- `overhangRatio`(0~1)는 원본 방향 값이다. 출력 방향은 재질(장비)을 고른 뒤에 정해지므로, 출력 방향 값은 견적 DFM의 `OVERHANG` 항목 `measured`로 본다
- `status`: `QUEUED` · `RUNNING` · `SUCCEEDED` · `FAILED`. 업로드 완료 전이라 작업이 없으면 오류 대신 `null`. `FAILED`면 `failureReason`(`PARSE_ERROR` · `WORKER_ERROR` · `QUEUE_TIMEOUT`)
- `notice`: 계산 가능한 결과가 없을 때만 `{ code, message }`. `code`는 `SLOW`(작업이 생긴 지 60초 넘음) · `ANALYSIS_FAILED` · `COMPLEX_MODEL`(시간·메모리 상한으로 분석을 끝내지 못함) · `PARSE_ERROR` · `REPAIR_FAILED`, `message`는 아래 [고객 안내](#고객-안내) 문구(비회원은 로그인·가져오기 안내가 붙은 문구)
- `canRetry`: 고객 재분석을 지금 할 수 있는지(대상 조건 + 하루 3번 포함). 운영자·관리자 응답에서는 항상 `false`
- 수리 실패(세 조건 중 하나라도 남음)는 `SUCCEEDED`여도 계산하지 않고 검토로 보낸다
- 옛 분석기 버전의 결과는 계산 가능한 결과로 치지 않는다. 그 결과뿐이면 `computable: false`, `notice.code: ANALYSIS_FAILED`, 고객 재분석 가능 ([12.1 측정 상태 v2](#121-형상-분석--nestjs--pubsub--python-워커))
- `reused` 표시는 운영자·관리자 응답에만 넣는다. 삭제된 파일도 오류 대신 상태를 준다

### `GET /files/{fileId}/download-url` — 뷰어·확인용 다운로드 URL

3D 뷰어·사양서 확인·모델 파일 내려받기용 서명 GET URL(불변 키). `purpose=PREVIEW`는 5분, 원본 내려받기(`purpose` 없음)는 1시간이다(5차 QA 24번). 고객은 자기 파일, 운영자·관리자는 모든 파일. `?purpose=PREVIEW`면 가장 최근 성공 결과에 미리보기 메시가 있을 때 그 키, 없으면 원본(`purpose`에 다른 값은 `400`). 응답 헤더를 형식별 `Content-Type`(미리보기 메시는 `model/stl`)과 `Content-Disposition: attachment`(원본 이름, 글자 방향 제어 문자 제거, 이름이 정리됐으면 `fileId.확장자`. 미리보기 메시는 원본 이름의 확장자만 `.stl`로, 이름이 정리됐으면 `fileId-preview.stl`)로 지정한다 → 올린 파일이 저장소 도메인에서 웹 페이지로 열리지 않는다.

```json
200 OK
{ "url": "https://…/files/7c1d….stl?X-Amz-…", "expiresAt": "2026-10-26T06:05:00Z", "source": "ORIGINAL" }
```

`source`는 실제로 준 파일(`ORIGINAL` · `PREVIEW`).

- `purpose=PREVIEW`로 모델 제작 결과 파일을 조회하면 `upAxis: "Z"`도 준다. 원본 STL과 분석 미리보기 모두 Z-up이므로 뷰어에서 `(x, y, z) → (x, z, -y)`로 표시하여 생성 화면의 Y-up GLB와 방향을 맞춘다. 출력 파일·측정값은 변경하지 않는다. `upAxis`가 생략된 일반 업로드 파일은 기존 표시 방향을 유지한다.
- `source: "PREVIEW"`면 원본 `format`(OBJ 등)과 상관없이 **내용은 binary STL**이다. 3D 뷰어는 원본 형식이 아니라 `source`로 로더를 고른다.
- 미리보기 메시와 mm 출력용 파일은 float32 저장 정밀도를 지키려고 **바운딩 박스 중심을 원점으로 옮겨** 저장한다. 치수·형상은 같지만 좌표는 원본과 다르다(원본과 겹쳐 보이거나 위치를 비교하지 않는다). 지금 API는 측정 위치 좌표를 응답에 주지 않아 어긋나는 값은 없다.

- **고객 원본 받기는 직접 올린 파일만** (S15P31D110-452): 고객(회원·비회원)이 `purpose` 없이(원본) 요청한 파일이 직접 올린 파일(`POST /files/upload-url`로 올린 파일, `upload_key`가 `uploads/`로 시작)이 아니면 `403 FILE_DOWNLOAD_NOT_ALLOWED`. 말로 만들기 결과(`POST /model-jobs/{jobId}/accept`, 시연 모드 결과 포함)·작품 견적 복사본(`POST /exhibits/{number}/quote`의 `exhibit-N` 파일)·작품 기부 견적용 복사본이 해당하며, 주문·결제 뒤에도 같다. 운영자·관리자는 막지 않고, MES는 이 API 대신 출력용 파일 API(`GET /orders/{orderNo}/items/{itemNo}/production-file`)를 쓴다. 판정 순서: `404` → `410` → `409` → `403`
- **고객이 직접 올리지 않은 파일의 `purpose=PREVIEW`는 줄인 미리보기 메시만** (S15P31D110-452): 이런 파일은 분석 요청에 `displayPreview`를 넣어([12.1](#121-형상-분석--nestjs--pubsub--python-워커)) 크기와 상관없이 화면용 메시(binary STL, 2만 면 · 작품 복사본은 10만 면)를 만들고, 고객에게는 그것만 준다. 아직 없을 때 원본으로 넘어가지 않는다: 현재 분석이 `QUEUED`·`RUNNING`이면 `409 FILE_NOT_READY`(`details.reason: PREVIEW_PENDING`, 뷰어는 3초 뒤 다시 묻는다), 분석이 끝났는데 메시가 없으면(실패·이 변경 전 분석) `409 PREVIEW_UNAVAILABLE`(운영자가 다시 분석하면 생긴다). 운영자·관리자와 고객이 직접 올린 파일은 지금처럼 메시가 없으면 원본을 준다. 면 수가 상한(2만 면 · 작품 10만 면) 이하인 단순한 모델은 줄이지 않으므로 화면용 미리보기도 원본 형상과 같다(중심만 원점으로 옮김)

**에러**: `400 VALIDATION_FAILED` · `403 FILE_DOWNLOAD_NOT_ALLOWED` (고객이 직접 올리지 않은 파일의 원본, 위) · `409 FILE_NOT_READY` (업로드 완료 전, 또는 위 `PREVIEW_PENDING`) · `409 PREVIEW_UNAVAILABLE` (위) · `410 FILE_DELETED` (원본 삭제·거절된 파일) · `503 STORAGE_UNAVAILABLE`

### `POST /files/{fileId}/reanalyze` — 다시 분석 (고객)

대상: 계산 가능한 결과가 없는 자기 파일 중 분석이 `WORKER_ERROR`·`QUEUE_TIMEOUT`으로 실패했거나 옛 분석기 버전으로만 성공한 파일. 파일당 최근 24시간에 3번. 판정 순서: 사양서 `404` → 삭제 `410` → 진행 중 `409 ANALYSIS_IN_PROGRESS` → 대상 아님 `409 ANALYSIS_NOT_RETRYABLE` → 횟수 초과 `429`.

### `POST /admin/files/{fileId}/reanalyze` — 다시 분석 (운영자)

워커 수정 후 등 운영자가 다시 분석한다. 대상: 업로드가 끝나(`storage_key` 있음) 원본이 남아 있는 `MODEL` 파일만(파싱 실패로 `INVALID`인 파일 포함). 판정 순서: 사양서 `404` → 삭제(크기·형식 거절 포함) `410` → 원본 키 없음 `409 ANALYSIS_NOT_RETRYABLE` → 진행 중 `409 ANALYSIS_IN_PROGRESS`. 횟수 제한 없음.

**응답 (두 경로 공통)**: `202 Accepted` + 새 작업(`QUEUED`)이 반영된 분석 상태(`GET /files/{fileId}/analysis`와 같은 형식)

**에러 (두 경로 공통)**: `404 NOT_FOUND` (사양서 파일) · `409 ANALYSIS_NOT_RETRYABLE` (고객: 이미 결과가 있거나 파싱 실패, 운영자: 업로드가 끝나지 않아 원본 키가 없음) · `409 ANALYSIS_IN_PROGRESS` · `410 FILE_DELETED` · `429 RATE_LIMITED` (고객 하루 3번 초과, `details.reason: REANALYZE_LIMIT`)

### 미리보기 표시·처리 기한

**3D 뷰어 첫 표시 목표 3초** (10MiB = 10,485,760바이트 이하 기준)
- 10MiB를 넘는 원본은 워커가 간략화한 미리보기 메시를 만들고(`previewStorageKey`), `download-url?purpose=PREVIEW`로 받는다. 치수·견적은 원본 측정값 기준
- **미정**: 미리보기 메시의 형식·삼각형 수 상한 (프론트와 정함)

**정상 목표와 장애 상한은 다르다**: 정상 처리 목표는 10MiB 이하 파일 기준, 업로드 완료부터 견적 미리보기까지 30초. 아래 기한(30분·15분·90분)은 워커 장애 때 흐름이 영영 멈추지 않게 하는 상한이다.

**기한** (견적 흐름이 멈추지 않도록)
- 한 번도 처리되지 못하고 30분이 지나면 `QUEUE_TIMEOUT`. 시도당 실행 시간 15분. **분석 작업은 1번만 시도한다**: 실패하거나 점유가 끊기면 바로 `WORKER_ERROR`(예외: 동시 실행 메모리 상한을 넘은 작은 파일은 단독 실행으로 한 번 더). 같은 파일은 다시 돌려도 대부분 같은 결과라 고객이 오래 기다리지 않게 한다. 고객은 '다시 분석'(하루 3번)이나 검토 요청으로 이어 간다
- 작업 전체 기한 90분. 지나면 점유 연장이 멈추고 점유도 그 시각에 만료된다 → 감시기가 `FAILED` 처리(워커가 점유한 채 죽은 경우 포함). 점유·시도 기한은 전체 기한을 넘지 않는다

### 고객 안내

계산 가능한 결과가 아직 없는 파일에서만 보여 준다. 이미 결과가 있으면 운영자 재분석 중이어도 견적은 그대로 쓰므로 안내하지 않는다.

| 상황 | 안내 |
|---|---|
| 분석이 60초를 넘김 | "평소보다 오래 걸리고 있어요. 화면을 닫아도 분석은 계속되고, 견적 목록에서 이어서 볼 수 있어요" (재조회는 계속) |
| `QUEUE_TIMEOUT`·`WORKER_ERROR`로 끝남 | "분석하지 못했어요" + 재분석 버튼(하루 3번) + 그대로 검토를 요청할 수 있다는 안내. 비회원은 "로그인하고 이 파일을 가져온 뒤 검토 요청" |
| 시간·메모리 상한으로 끝남(`last_error` `MODEL_TOO_COMPLEX`·`ANALYZER_MEMORY_LIMIT`) | "모델이 복잡하여 운영자 검토가 필요해요. 검토를 요청하면 운영자가 확인해요" (비회원은 로그인하고 이 파일을 가져온 뒤). 다시 분석해도 같아 재분석 버튼은 두지 않는다(`canRetry: false`) |
| `PARSE_ERROR` | 파일을 다시 올려 달라는 안내. 비회원은 실패한 파일도 20개 상한에 포함된다는 안내를 함께 |
| 수리 실패 (분석은 끝났지만 계산 불가) | "자동 견적이 어려운 형상이에요. 검토를 요청하면 운영자가 확인해요" (비회원은 로그인하고 이 파일을 가져온 뒤) |

### 재분석·재사용·파싱 실패

- **재분석**: 진행 중 작업이 있으면 `409 ANALYSIS_IN_PROGRESS`. 같은 분석기 버전·설정이면 기존 결과를 재사용하므로 결과가 같다. 재분석이 실패해도 기존 결과는 유지한다(성공 결과가 있는 파일은 `INVALID`가 되지 않음). 성공하면 `INVALID`였던 파일도 `UPLOADED`로 복구한다
- **재사용**: 워커가 불변 키의 sha256을 직접 계산한다. sha256 + 단위 + 분석기 버전 + 설정 해시가 같은 성공 결과가 있으면 측정을 건너뛰고 연결한다. 시간·메모리 상한으로 빠진 측정이 있거나 벽 두께 P01·내부 빈 공간·자기 교차가 빈 결과는 다시 쓰지 않아, 같은 파일을 다시 분석하면 새로 잰다 (ERD 3.7, S15P31D110-442)
- **파싱 실패**(`PARSE_ERROR`): 그 파일에 성공 결과가 한 번도 없을 때만(업로드 직후 분석이든 재분석이든) 파일을 `INVALID`로 한다 → 견적 생성·미리보기·확정 불가(`422 FILE_INVALID`), 재업로드 안내
- **사양서**(`SPEC_DOC`)는 분석하지 않는다. `analysis`·`reanalyze`는 `404`
- **업로드 정리**: 업로드 URL을 받고 1시간 안에 `complete`되지 않은 `UPLOADING` 파일(과 `complete`가 복사 중에 끊겨 키 없이 `UPLOADED`로 남은 파일은 1시간 5분 뒤. 1시간 직전에 선점한 `complete`가 복사하는 동안 지우지 않기 위해)은 정리한다(`deleted_at`). 비회원 파일 자리도 풀린다. 그 뒤 온 `complete`는 `410 FILE_DELETED`. `uploads/` 경로 객체는 1일 뒤 자동 삭제

## 4. 재질·후공정 조회

| 메서드 | 경로 | 하는 일 | 권한 |
|---|---|---|---|
| GET | `/materials` | 활성 재질 목록 | 공개 |
| GET | `/finishes` | 활성 후공정 목록 | 공개 |

- `GET /materials`: 재질마다 허용 후공정, 선택 가능한 레이어 두께(`layerHeightsMm`), 최소 벽 두께(`minWallMm`). 레이어 두께 기본 0.1, 0.05를 지원하는 재질만 "고정밀"로 노출한다
- `GET /finishes`: 필수 여부 포함
- 둘 다 ACTIVE 정책 버전 기준이고 원가 값(단가·밀도·서포트 계수 등)은 내보내지 않는다. 형식: `{ "items": [...] }`

## 5. 견적·품목

| 메서드 | 경로 | 하는 일 | 권한 |
|---|---|---|---|
| POST | `/quotes` | 견적 작성 시작 (`DRAFT`) | G C |
| GET | `/quotes` | 내 견적 목록 | G C |
| GET | `/quotes/{quoteNo}` | 견적 상세 | G C O A |
| PATCH | `/quotes/{quoteNo}` | 사양서·메모·희망 납기 수정 | G C |
| DELETE | `/quotes/{quoteNo}` | 견적 버리기 (`DRAFT`·`QUOTED`·`EXPIRED`·`REJECTED`) | G C |
| POST | `/quotes/{quoteNo}/items` | 품목 추가 | G C |
| PATCH | `/quotes/{quoteNo}/items/{itemNo}` | 품목 옵션 수정 | G C |
| DELETE | `/quotes/{quoteNo}/items/{itemNo}` | 품목 빼기 | G C |
| GET | `/quotes/{quoteNo}/events` | 변경 신호 (SSE) | G C |
| POST | `/quotes/{quoteNo}/interpret` | 사양서·답변 AI 해석 | G C |
| POST | `/quotes/{quoteNo}/estimate` | 가격 미리보기 (저장 안 함) | G C |
| POST | `/quotes/{quoteNo}/finalize` | 견적 받기 → `QUOTED` / `IN_REVIEW` | G C |
| POST | `/quotes/{quoteNo}/revisions` | 옵션 변경 → 새 리비전 | G C |
| GET | `/quotes/{quoteNo}/revisions` | 리비전 목록 | G C O A |
| GET | `/quotes/{quoteNo}/revisions/{revisionNo}` | 리비전 상세 | G C O A |
| GET | `/quotes/{quoteNo}/pdf` | 견적서 PDF (P1) | G C O A |

### `POST /quotes` — 견적 작성 시작

`DRAFT` 견적을 만든다. 품목 0~99개 (0개면 빈 장바구니로 시작).

| 요청 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `requestText` | string |  | 요청 글 |
| `specFileId` | string |  | 사양서 파일 |
| `customerNote` | string |  | 메모 |
| `requestedDueDate` | date |  | 희망 납기 (date) |
| `items[]` | array |  | 품목 0~99개 |
| `items[].fileId` | string | O | 3D 파일 |
| `items[].materialCode` `quantity` `finishCodes` `layerHeightMm` | int / number / string[] |  | 옵션 |
| `items[].requestedMaterialText` `requestedFinishText` | string |  | 마스터에 없는 재질·후공정 요청 (각 1,000자) |

**검증**
- 품목 파일: 본인 소유·`MODEL`·`UPLOADED`만
- `specFileId`: 파일 행을 잠그고 확인한다. 본인 소유·`UPLOADED`·삭제 안 됨, `SPEC_DOC`이고 다른 견적에 쓰이지 않은 파일만 (사양서는 견적 1건 전용)
  - 올린 지 24시간이 지나도록 견적에 붙지 않은 사양서는 정리 작업이 삭제한다 → 그 뒤 붙이면 `410 FILE_DELETED`. 사양서는 견적을 만들기 직전에 올린다
- 상한: 진행 중 `DRAFT` 회원 50, 비회원 20. 하루 생성 한도([호출 제한](#호출-제한))

**응답 `201`**: 접수용 형식 — `quoteNo`·`status`·`requestText`·`customerNote`·`requestedDueDate`·`needsReview`·`baseVersion`·`items[{ itemNo, file: { fileId, name }, options: { materialCode, quantity, finishCodes, layerHeightMm }, draftOptions }]`·`specFile`·`interpretation`(마지막 AI 해석 회차 상태, [`interpret`](#post-quotesquotenointerpret--사양서답변-ai-해석) 참고. 해석 전이면 `null`). `GET /quotes/{quoteNo}`의 확정 전 형식, `PATCH /quotes/{quoteNo}`·품목 옵션 수정 응답과 같다. `baseVersion`은 견적 수정 시각 + 품목 목록의 sha256 해시로, AI 해석이 어느 판을 기준으로 했는지 비교하는 데 쓴다(`interpret`의 `stale`). `draftOptions`는 [다시 견적](#post-ordersordernoreorder--다시-견적-p1)으로 만든 품목의 원래 주문 옵션(같은 모양, 참고용)이고 그 밖에는 `null`이다. `baseVersion`에는 넣지 않는다.

`specFile` (S15P31D110-276): 붙은 사양서 `{ fileId, name, interpreted, parsed }`. 붙은 사양서가 없거나 삭제됐으면 `null`, 이름이 없으면 공개 id. `interpreted`는 2차 QA 39(11/14 결정)부터 **늘 `true`**다: 사양서는 읽었든 못 읽었든 운영자 확인 사유가 아니다. 예전 화면 호환으로 필드만 남겼다.

`specFile.parsed` (2차 QA 39): 마지막 전용 파싱 `{ status, fields, complete }`(선택 필드). 파싱 기록이 없으면 `null`. `status`는 `PARSED`(넣을 값을 하나 이상 읽음) · `EMPTY`(글은 있으나 넣을 값 없음) · `UNREADABLE`(글을 얻지 못함: PNG·JPG·스캔 PDF·8쪽 초과 등), `fields`는 읽은 칸(`materialCode`·`layerHeightMm`·`quantity`·`finishCodes`·`requestedDueDate`, 화면 순서), `complete`는 읽은 값을 지금 품목에 다 맞춰 넣었는지(못 맞춘 칸이 없고, 파일 이름이 있는 행마다 같은 이름의 품목이 하나, 이름 없는 행은 하나 이하). `complete`는 고객 알림 말에만 쓴다. 조건에 넣은 값은 `items[].options`·`requestedDueDate`에 이미 들어 있다.

**에러**: `400 VALIDATION_FAILED` (품목 파일이 사양서, `specFileId`가 조건에 맞지 않음. 품목이면 `details.itemIndex`) · `400 MATERIAL_FINISH_INCOMPATIBLE` (`details.itemNo`) · `409 FILE_NOT_READY`·`422 FILE_INVALID`·`410 FILE_DELETED` (`details.itemIndex`) · `429 RATE_LIMITED` (`details.reason: DRAFT_LIMIT`·`GUEST_DRAFT_LIMIT`·`DAILY_QUOTE_LIMIT`) · `503 AI_POLICY_NOT_CONFIGURED` (재질·검토 설정·기본 장비 없음)

- `itemIndex`는 요청 `items[]`의 위치(0부터). 사양서 파일 오류에는 없다. 없거나 남의 파일(`404`)에는 위치를 붙이지 않는다(파일이 있다는 것도 알리지 않음)
- 판정 순서(S15P31D110-274): 없거나 남의 파일 `404` → 파일 종류 `400` → 품목·사양서 파일을 함께 [ERD 1.9](./erd.md) 순서(삭제 `410` → 업로드 중 `409` → 해석 불가 `422`, 같은 오류면 앞 항목). 수량 범위(1~10,000)는 본문 형식 오류라 이보다 먼저 `400 VALIDATION_FAILED`(`details.fields`)이고, 정책 옵션 오류(비활성 재질·후공정 조합·레이어 두께)는 그 뒤 `details.itemNo`(배열 위치 + 1). 하루 생성 한도(`DAILY_QUOTE_LIMIT`)는 맨 끝에서 세므로 앞의 거절은 한도를 쓰지 않는다(S15P31D110-282)

### `GET /quotes` — 내 견적 목록

비회원은 현재 세션의 견적. 버린 견적은 빼고 최신 생성순으로 보여 준다. 운영자·관리자는 `403`(검토 큐를 쓴다).

| 쿼리 | 설명 |
|---|---|
| `page`·`size` | 기본 1·20, `size` 최대 100 |
| `status` | 견적 상태 하나. 없으면 전체 (예: 고객 헤더의 만들던 견적 = `status=DRAFT&size=1`의 `items[0]`, 숫자는 그 견적의 `itemsCount`) |

```json
200 OK
{ "items": [ { "quoteNo": "Q-261020-0007", "status": "QUOTED", "revisionNo": 1, "itemsCount": 3, "totalWithVat": 1821160, "currency": "KRW", "expiresAt": "2026-11-03T05:30:00Z", "createdAt": "2026-10-20T05:30:00Z", "orderNo": null } ],
  "page": 1, "size": 20, "total": 1 }
```

- `status`: 기한이 지난 `QUOTED`는 만료 작업 전이어도 `EXPIRED`로 보여 주고, `status` 조건도 이 기준 ([ERD 설계서](./erd.md) 4.17)
- `revisionNo`: 현재 리비전, 확정 전(`DRAFT`)은 `null`. `itemsCount`: 뺀 품목 제외. `fileNames`: 같은 품목의 파일 이름 배열(품목 번호순, 보관 기간 만료로 이름이 없으면 null)
- `totalWithVat`: 가격이 확정된 `QUOTED`·`ACCEPTED`·`EXPIRED`만 현재 리비전의 공급가 + 부가세. `DRAFT`·`IN_REVIEW`·`REJECTED`는 `null`(일부 품목에 가격이 없을 수 있음)
- `orderNo`: 이 견적으로 한 주문 번호(견적 1장은 주문 1번만). 주문하지 않았으면 `null` (S15P31D110-286)

**에러**: `400 VALIDATION_FAILED` · `401 GUEST_SESSION_REQUIRED` (로그인도 유효한 비회원 세션도 없음) · `401 UNAUTHORIZED` (토큰 만료·무효) · `403 FORBIDDEN`

### `GET /quotes/{quoteNo}` — 견적 상세

상태, 품목별 파일·분석 상태·옵션·현재 리비전의 가격·DFM, 합계(공급가 / 부가세 / 합계, `minimumOrderMet`·`shortfallKrw`), 검토 중이면 검토 대상 품목 `reviewItemNos`.

**확정 전과 후의 형식이 다르다**
- 확정 전(`DRAFT`, 현재 리비전 없음): 접수용 형식만 반환한다 — `quoteNo`·`status`·`requestText`·`customerNote`·`requestedDueDate`·`needsReview`·`baseVersion`·`items[{ itemNo, file, options, draftOptions }]`·`specFile`·`interpretation` (`POST /quotes` 응답과 같음). 품목 분석 상태·가격·DFM·`summary`·`review`는 없다. 운영자·관리자가 조회해도 같다
- 확정 후(현재 리비전 있음): 아래 형식. `currency`·`expiresAt`·`revisionNo`와 품목별 `analysis`·`calcStatus`·`pricingSource`·`price`·`leadTimeBusinessDays`·`dfm`, `summary`·`review`·`rejection`·`timeline`은 이 형식에만 있다

**응답 `200`** (고객 응답, 확정된 견적서, 품목 3개 — [계산 공식](./pricing-formula.md) 샘플 Q02)

```json
{
  "quoteNo": "Q-261020-0007", "status": "QUOTED", "currency": "KRW",
  "requestText": "회색 레진 블록 10개, 오버행 부품 20개는 표면 매끄럽게, 투명 구 30개는 코팅. 다음 주 금요일까지",
  "customerNote": "", "requestedDueDate": "2026-10-30", "expiresAt": "2026-11-03T05:30:00Z", "revisionNo": 1,
  "items": [
    { "itemNo": 1, "file": { "fileId": "fil_3Ab9zL", "name": "SHP-001_block.stl" }, "analysis": { "status": "SUCCEEDED" }, "calcStatus": "COMPUTED", "pricingSource": "ENGINE",
      "options": { "materialCode": "STD_GREY", "layerHeightMm": 0.1, "quantity": 10, "finishCodes": ["BASIC", "SUPPORT_REMOVAL"], "orientation": "ORIGINAL" },
      "price": { "unitPrice": 1115, "quantityDiscountRate": 0.95, "lineFixedCost": 2000, "lineTotal": 12593 }, "leadTimeBusinessDays": 5, "dfm": { "verdict": "PASS", "checks": [] } },
    { "itemNo": 2, "file": { "fileId": "fil_8Kd2xQ", "name": "SHP-095_dfm_overhang.stl" }, "analysis": { "status": "SUCCEEDED" }, "calcStatus": "COMPUTED", "pricingSource": "ENGINE",
      "options": { "materialCode": "STD_GREY", "layerHeightMm": 0.1, "quantity": 20, "finishCodes": ["BASIC", "SUPPORT_REMOVAL", "SANDING"], "orientation": "ORIGINAL" },
      "price": { "unitPrice": 13268, "quantityDiscountRate": 0.95, "lineFixedCost": 2000, "lineTotal": 254092 }, "leadTimeBusinessDays": 6,
      "dfm": { "verdict": "WARN", "checks": [ { "ruleCode": "OVERHANG", "verdict": "WARN", "measured": 0.411, "threshold": 0.3, "explanation": "아래로 기울어진 면이 많아(41%) 서포트 자국이 남거나 표면이 거칠 수 있어요.", "explanationSource": "DEFAULT", "ackRequired": true } ] } },
    { "itemNo": 3, "file": { "fileId": "fil_5Qp1mN", "name": "SHP-022_sphere.stl" }, "analysis": { "status": "SUCCEEDED" }, "calcStatus": "COMPUTED", "pricingSource": "ENGINE",
      "options": { "materialCode": "CLEAR", "layerHeightMm": 0.05, "quantity": 30, "finishCodes": ["BASIC", "SUPPORT_REMOVAL", "CLEAR_COAT"], "orientation": "ORIGINAL" },
      "price": { "unitPrice": 51368, "quantityDiscountRate": 0.9, "lineFixedCost": 2000, "lineTotal": 1388936 }, "leadTimeBusinessDays": 6, "dfm": { "verdict": "PASS", "checks": [] } }
  ],
  "summary": { "itemsTotal": 1655621, "total": 1655600, "vat": 165560, "totalWithVat": 1821160, "minimumOrderMet": true, "shortfallKrw": 0, "leadTimeBusinessDays": 6, "expectedDueDate": "2026-10-28", "partial": false },
  "review": null,
  "rejection": null,
  "timeline": { "receivedAt": "2026-10-20T05:20:00Z", "interpretedAt": "2026-10-20T05:24:00Z", "dfmCheckedAt": "2026-10-20T05:30:00Z", "reviewRequestedAt": null, "repliedAt": null }
}
```

**금액**: [계산 공식](./pricing-formula.md)의 샘플 P02·P03·P04(품목)와 Q02(견적서 합계) 그대로. `lineTotal` = 품목 합계(공급가), `lineFixedCost` = 품목당 1회 후공정비. `summary.total`·`vat`·`totalWithVat`는 아래 공통 규칙의 합계.

**DFM 설명 출처** (`dfm.checks[].explanationSource`): `DEFAULT` = 규칙 기본 문구, `AI` = 견적 확정 뒤 AI가 고객 언어로 바꾼 설명([12.2](#122-ai-모듈), ERD 4.12). 견적 받기 응답은 늘 `DEFAULT`이고, WARN·FAIL 설명은 몇 초 뒤 `AI`로 바뀔 수 있다(바뀌면 `QUOTE_UPDATED`). 이 응답·리비전 상세·검토 건 상세가 같은 값을 준다. 미리보기(`estimate`)는 저장 전이라 늘 `DEFAULT`. 배지 등 표시는 FE가 정한다

**주문 동의 대상** (`dfm.checks[].ackRequired`): 주문할 때 고객 동의가 필요한 경고면 `true`. WARN이어도 핀이 없는 미측정 미세 피처 안내(결정 DFM-11)와 벽 두께 제외 관측 안내(`MIN_WALL`, [12.1 국소 벽 두께](#121-형상-분석--nestjs--pubsub--python-워커))는 `false`이고, PASS·FAIL은 늘 `false`. 미리보기·견적 받기·리비전 상세가 같은 값을 준다. FE는 `ackRequired`인 항목만 동의 체크에 넣어야 한다(FE 반영 전에는 모든 WARN을 동의 체크에 보여 주지만, 주문의 `acknowledgedWarnRules`에는 `ackRequired`인 항목만 저장된다)

**고객 응답과 운영자 응답**
- 고객 응답의 `price`는 `unitPrice`·`quantityDiscountRate`·`lineFixedCost`·`lineTotal`만. 고객 견적서에 마진을 보여 주지 않으며, 원가 항목을 보여 주면 마진이 역산되므로 재료비·장비비·후공정비·원가·마진율·마진·RAG 계수도 함께 뺀다. `pricingSource = MANUAL`인 품목도 고객 응답 형식은 같다
- 운영자·관리자 응답(이 API, 리비전 상세, 검토 건)에는 품목마다 `materialCost`·`machineCost`·`finishCost`·`ragTimeFactor`·`ragMaterialFactor`·`cost`·`marginRate`·`margin`이 추가된다. 예: 품목 2는 5,318 / 819 / 3,691 / 1.2048 / 1.2836 / 9,828 / 0.35 / 3,440

**계산하지 않은 품목·검토**
- 자동 계산을 못 했고 확정 가격도 없는 품목은 `price: null`. 운영자가 수동 가격을 확정한 `pricingSource = MANUAL` 품목은 `calcStatus = NOT_COMPUTED`여도 저장된 가격을 표시한다. `summary`는 가격이 있는 품목만 더한다. `summary.partial`은 항상 들어가는 boolean이며, 실제 `price: null`인 품목이 있을 때만 `true`. 판정된 DFM 항목(수리 실패 `MESH_ERROR = FAIL` 등)은 계산 여부와 관계없이 `dfm`에 보여 준다
- `review`는 `IN_REVIEW`일 때 `{ message, expectedReplyAt, reviewItemNos }`. `reviewItemNos` = 검토 대상 품목, 견적 단위 사유만이면 빈 배열

**반려 사유·처리 시각** (06·06-2, S15P31D110-286)
- `rejection`: `REJECTED`일 때만 `{ reason, rejectedAt }`. `reason`은 운영자가 반려할 때 적은 고객용 사유(반려 메일과 같은 글), `rejectedAt`은 회신 시각. 운영자 메모(`note`)는 넣지 않는다. 그 밖의 상태는 `null`
- `timeline`: 06 진행 타임라인의 단계별 시각. 늘 들어간다
  - `receivedAt`: 파일 접수(견적을 만든 때)
  - `interpretedAt`: 이 차수를 저장하기 전 마지막으로 성공한 AI 해석(`INTERPRET`). 해석을 쓰지 않았으면 `null`
  - `dfmCheckedAt`: 이 차수의 DFM 검토·가격 계산(리비전 저장 시각)
  - `reviewRequestedAt`·`repliedAt`: 운영자 검토 접수·회신(승인·조정·반려). 검토 건은 고객이 저장한 차수면 그 차수를 검토한 건, 운영자가 조정해 만든 차수면 그 조정을 낳은 건이다. 검토를 거치지 않았으면 둘 다 `null`, 검토 중이면 `repliedAt`만 `null`

### `PATCH /quotes/{quoteNo}` — 사양서·메모·희망 납기 수정

`DRAFT`일 때만(아니면 `409 QUOTE_NOT_EDITABLE`). `specFileId`는 `POST /quotes`와 같은 검증. 바꾸거나 뺀 이전 사양서는 삭제 처리한다.

- `customerNote`·`requestedDueDate`: `null`이면 비운다
- `specFileId` (S15P31D110-119, F1-04): 다른 사양서 ID면 교체, `null`이면 뺀다. 새로 붙이면 같은 요청 안에서 아래 '사양서 전용 파싱'을 거쳐 조건을 덮어쓴 응답을 돌려준다. 같은 ID면 그대로. 바꾸거나 뺀 이전 사양서는 같은 트랜잭션에서 `deleted_at`을 기록해 다시 붙일 수 없다(`410 FILE_DELETED`). 다른 견적에 붙은 사양서는 `400 VALIDATION_FAILED`(같은 주인이어도), 3D 파일이면 `400`, 남의 파일이면 `404`
- 응답은 접수용 형식(`POST /quotes`와 같음)

**에러**: `400 VALIDATION_FAILED` · `404 NOT_FOUND` · `409 QUOTE_NOT_EDITABLE` · `409 FILE_NOT_READY` · `410 FILE_DELETED` · `422 FILE_INVALID`

### `DELETE /quotes/{quoteNo}` — 견적 버리기

`DRAFT`·`QUOTED`(주문 가능)·`EXPIRED`·`REJECTED` 견적을 soft delete(`deletedAt`). `IN_REVIEW`(운영자 검토 중)·`ACCEPTED`(주문함)는 `409 QUOTE_NOT_EDITABLE`. 기한이 지난 `QUOTED`는 `EXPIRED`로 보므로 버릴 수 있다. 버리기 검사는 고치기 검사(`DRAFT`만)와 따로 둔다(S15P31D110-380).

구현: S15P31D110-203·380. 성공은 `204`(본문 없음). 상태는 바꾸지 않는다. 파일·품목·리비전·검토 기록·AI 해석 기록은 물리 삭제하지 않는다(정의서 9장 물리 삭제 금지). 조회·목록에서 제외되며, 없는 견적·다른 소유자의 견적·이미 버린 견적은 `404 NOT_FOUND`다.

- 진행 중이던 AI 해석 기록(`IN_PROGRESS`)은 버릴 때 `ABANDONED`로 닫는다. 모델 응답이 늦게 와도 저장 단계에서 404로 끝난다.
- 버린 견적으로 주문하면 `404 NOT_FOUND`(주문 생성이 견적 행을 잠그고 `deletedAt`을 본다. 버리기와 주문이 겹치면 먼저 잠근 쪽이 이기고 다른 쪽은 404 또는 409). 통계(`stats.quotes`)는 버린 견적을 빼고, 운영 검토 작업 목록은 처리 기록이라 그대로 둔다.
- 버린 견적에 붙어 있던 사양서는 상태와 관계없이 같은 트랜잭션에서 삭제 처리한다(`deleted_at`, S15P31D110-282). 운영 검토 기록에는 사양서가 삭제됨으로 보인다. 사양서는 견적 1건 전용(`quotes_spec_file_uq`)이라 다시 쓸 곳이 없다. 새 견적에는 사양서를 새로 올린다. 품목 파일은 그대로 두어 새 견적에 다시 담을 수 있다.

### `POST /quotes/{quoteNo}/items` — 품목 추가

| 요청 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `fileId` | string | O | 3D 파일 |
| `materialCode` `quantity` `finishCodes` `layerHeightMm` | int / number / string / string[] |  | 재질·수량·후공정·레이어 두께 |
| `requestedMaterialText` | string |  | 마스터에 없는 재질 요청 |
| `requestedFinishText` | string |  | 마스터에 없는 후공정 요청 |

응답은 `itemNo`.

**처리 순서**: 파일 행 공유 잠금·파일 검증(`POST /quotes`와 같음) → 견적 행 배타 잠금 (공통 잠금 순서, [ERD 설계서](./erd.md) 1장 공통 규칙) → `DRAFT`인지 → 다음 `itemNo` = 발급된 최대 번호 + 1 (뺀 품목 포함). 99를 넘으면 `400 VALIDATION_FAILED`. 파일 오류를 `DRAFT`보다 먼저 보므로, `DRAFT`가 아닌 견적에 삭제된 파일을 담으면 `410 FILE_DELETED`

**에러**: `400 VALIDATION_FAILED` (품목 번호 99 초과, 사양서 파일) · `400 MATERIAL_FINISH_INCOMPATIBLE` (`details.itemNo`) · `409 QUOTE_NOT_EDITABLE` · `409 FILE_NOT_READY` · `422 FILE_INVALID` · `410 FILE_DELETED` · `503 AI_POLICY_NOT_CONFIGURED` (재질·검토 설정·기본 장비 없음)

### `PUT /quotes/{quoteNo}/items/{itemNo}/file` — 품목 파일 교체

`DRAFT`의 소유자만 사용한다. 요청 `{ "fileId": "fil_..." }`는 본인이 업로드 완료한 MODEL 파일이어야 한다. 품목 번호와 제작 조건을 유지하고 파일 연결만 원자적으로 바꾼다. 성공 `200`은 접수용 견적 전체다. 기존 파일과 확정 리비전은 보존하며 새 파일의 분석 결과로 미리보기·금액을 다시 계산한다. 다른 소유자의 견적·파일 또는 제거된 품목은 `404`, 확정된 견적은 `409 QUOTE_NOT_EDITABLE`이다.

제작 조건 화면의 파일 단위 변경은 원본 바이트를 선택한 단위로 새로 업로드한 뒤 이 API로 연결한다. 업로드나 연결에 실패하면 기존 품목을 유지한다. 파일 자체의 단위는 등록 후 불변이다.

### `PATCH /quotes/{quoteNo}/items/{itemNo}` — 품목 옵션 수정

재질·수량·후공정·레이어 두께를 바꾼다. 마스터에 없는 재질·후공정은 `requestedMaterialText`·`requestedFinishText`로 보낸다. `DRAFT`에서만.

**에러**: `400 VALIDATION_FAILED` (형식 오류·수량 범위는 `details.fields`, 비활성 재질·지원하지 않는 레이어 두께는 `details.itemNo`) · `400 MATERIAL_FINISH_INCOMPATIBLE` (`details.itemNo`) · `404 NOT_FOUND` (없거나 남의 견적, 없거나 뺀 품목) · `409 QUOTE_NOT_EDITABLE` · `503 AI_POLICY_NOT_CONFIGURED` (재질·검토 설정·기본 장비 없음)

### `DELETE /quotes/{quoteNo}/items/{itemNo}` — 품목 빼기

`removedAt`을 기록한다. 번호는 다시 쓰지 않는다. `DRAFT`에서만.

구현: S15P31D110-203. 성공은 `200`, 응답은 `PATCH /quotes/{quoteNo}/items/{itemNo}`와 같은 접수용 견적 전체다. 제거한 품목은 응답·후속 계산에서 제외하고 원본 파일·분석 결과·AI 회차는 유지한다. 마지막 품목을 제거하면 같은 트랜잭션에서 견적도 삭제 처리한다. 응답은 품목이 빈 접수용 견적이며, 이후 목록에서 제외되고 직접 조회는 `404`다. 견적 전용 사양서를 함께 삭제 처리하고 진행 중 조건 해석을 종료한다. 고객 화면은 새 견적 시작 화면(`/quote/new`)으로 이동한다(2026-11-14 2차 QA 6번, 11-13 QA 72번 결정을 되돌림). 쿼리 `keepQuote=true`면 마지막 품목을 빼도 견적을 지우지 않고 빈 `DRAFT`로 남긴다(품목 0개 확정은 `400 VALIDATION_FAILED`). 확정 전 말로 만든 모델이 화면에만 있는 모델 준비에서 쓴다. `true`·`false` 밖의 값은 `400`.

없는 견적·다른 소유자의 견적·없는/이미 제거한 품목은 `404 NOT_FOUND`, `DRAFT`가 아니면 `409 QUOTE_NOT_EDITABLE`. 정수가 아닌 품목 번호는 `400`. 견적·품목 변경은 한 트랜잭션이며 견적 확정과 같은 견적 행 잠금으로 직렬화한다. 같은 품목 삭제 재요청은 추가 변경 없이 `404`다.

### `GET /quotes/{quoteNo}/events` — 변경 신호 (SSE)

`{ "type": "QUOTE_UPDATED" }` 신호만 보낸다(`data:` 줄). 보내는 때: 어느 품목이든 분석 완료·실패, 검토 결과, 만료(1시간마다 도는 견적 만료 작업), AI 설명 저장(견적 확정 뒤 DFM 설명을 AI 문구로 바꿨을 때. AI가 실패해 기본 문구 그대로면 보내지 않음), 서버의 신호 연결이 끊겼다 다시 연결될 때(그사이 놓친 신호 보완). 알림 유실에 대비해 프론트는 분석이 `QUEUED`·`RUNNING`인 동안 3초마다 `GET /quotes/{quoteNo}`로 다시 본다 ([1. 핵심 흐름](#1-핵심-흐름)).

- 소유는 연결할 때 한 번 확인한다. 남의·없는·버린 견적은 `404`, 운영자·관리자는 `403`. 이때는 스트림을 열지 않고 JSON 오류로 답한다
- 30초마다 주석 줄(`: ping`)로 연결을 유지한다(프록시 읽기 제한 대비). 서버가 꺼지면 스트림이 끝나므로 프론트는 다시 연결한다

### 사양서 전용 파싱 (2차 QA 39)

사양서를 붙이면 LLM 없이 규칙으로 제작 조건을 읽어 바로 넣는다. `POST /quotes`의 `specFileId`와 `PATCH /quotes/{quoteNo}`로 새로 붙일 때 한 번 읽는다.

- **읽는 형식**: 글자 층이 있는 PDF만(Poppler `pdftotext -layout`, 최대 8쪽·20MiB). PNG·JPG·스캔 PDF(쪽마다 글자 10자 미만)는 `UNREADABLE`이다(OCR은 다음 단계). 글자 PDF 한 건은 수십 ms다.
- **읽는 칸**: 재질 · 고정밀 출력(예 = `layerHeightMm: 0.05`, 아니요 = `null`) · 수량 · 후처리 · 희망 수령일. 크기는 읽지 않는다(2차 QA 41). '재질: 투명'처럼 라벨과 값이 있는 줄과, '파일명 재질 수량 고정밀 후처리' 같은 머리글 아래 표 행을 읽는다. 재질 · 후처리 이름은 정책 이름 · 코드와 `ai/assets/aliases.json` 별칭으로 맞추고, 둘 이상과 맞거나 모르면 넣지 않는다.
- **품목 나누기**: 파일 이름별. 사양서의 파일 이름을 품목 파일 이름과 맞춘다(대소문자 · 확장자 · 점 · 밑줄 · 하이픈 · 공백 무시). 사양서에 파일 이름이 없고 값이 한 벌이면 모든 품목에 넣는다. 같은 키의 품목이 둘이면 넣지 않는다.
- **덮어쓰기**: 읽은 칸은 지금 값을 덮어쓰고(재질이 바뀌면 새 재질에서 안 되는 후처리 · 고정밀은 뺀다), 읽지 못한 칸은 둔다. 품목마다 정책으로 다시 검사해 맞지 않는 품목은 건너뛴다. 희망 수령일은 사양서를 붙일 때만, 내일 이후 날짜만 넣는다(여럿이면 가장 이른 날).
- **품목 단위로 한 번**: 사양서가 붙은 뒤 품목을 넣거나(`POST /quotes/{quoteNo}/items`) 품목 파일을 바꾸면(`PUT …/items/{itemNo}/file`), 저장한 파싱 결과에서 그 파일 이름의 값을 그 품목에만 넣는다. 고객이 조건을 바꾼 뒤에는 다시 덮지 않는다.
- **기록**: `ai_call_logs`(`SPEC_READ`, `input_file_id`, `prompt_version: spec-parse-v1`, `model: rules`)에 결과 JSON을 `result`로, 연락처 등을 가린 사양서 글을 `input_text`로 남긴다. 운영자 검토 화면의 AI 기록에 '사양서 판독'으로 보인다.
- **검토 없음**(11/14 결정): 붙인 사양서는 읽었든 못 읽었든(`EMPTY`·`UNREADABLE` 포함) 운영자 확인 사유가 아니다. 사양서 글의 키워드도 검사하지 않는다(사양서 내용은 조건을 채우는 데만 쓴다). 재질 · 수량이 비면 견적 받기가 막히고, 후처리 · 고정밀 · 희망 수령일은 비어도 된다. 사양서의 비고 · 특이사항 처리는 팀 회의에서 정한다.
- **추측하지 않기**: 값이 그 칸의 모양으로 시작할 때만 읽는다(수량 '5개'·'12'·'2 EA'·'3pcs', 날짜 '2026-11-30'·'11/27'). 수량 단위는 개·ea·pcs만 읽고 '3세트'·'2 set'·'1대'는 넣지 않는다. 콜론 없는 '라벨 값' 줄은 값이 짧을 때만 읽는다. '±0.1mm' 같은 공차는 고정밀로 보지 않고, '불투명'을 '투명'으로 읽지 않으며, 'Tough 2000'의 수를 수량으로 읽지 않는다.
- 파싱이나 반영이 실패해도 사양서 붙이기는 그대로 성공한다(조건은 고객이 고른다).

### `POST /quotes/{quoteNo}/interpret` — 사양서·답변 AI 해석

사양서·되물음 답변을 AI가 해석해 **제안만** 돌려준다. 반영은 고객이 `PATCH /quotes/{quoteNo}/items/{itemNo}`로 한다. `DRAFT`에서만 (아니면 `409 QUOTE_NOT_EDITABLE`).

- 요청 본문은 `{ text }`(요청 글·되물음 답변) 하나. 앞뒤 공백을 지운 뒤 1~20,000자, 다른 필드가 있으면 `400 VALIDATION_FAILED`
- 품목별 제안: 수량·재질·후공정·레이어 두께. 품목 번호로 가리킨다 (서버가 견적의 품목 목록을 AI에 넘김)
- 공통 제안: 납기. 상대 날짜는 오늘(KST) 기준으로 바꾼다
- AI에 넘기는 것: 요청 글·사양서, 품목별 파일 이름·바운딩박스·현재 옵션, 이전 회차의 질문·답변, 재질별 레이어 두께 목록, 오늘 날짜 (12.2)

**사양서 읽기** (S15P31D110-119, F1-04)

- 사양서(`specFileId`)가 붙어 있으면 해석 전에 쪽 이미지를 내부 VLM(Qwen)으로 전사해 쪽별 글을 해석에 함께 넘긴다. PDF는 서버에서 쪽마다 PNG로 바꾸고(최대 8쪽, 20MiB), PNG·JPG는 그대로 1쪽이다. 이미지·서명 URL은 내부 AI 서버에만 보낸다(ERD 1.7)
- 전사는 연락처 등을 가린 글로 `ai_call_logs`(`SPEC_READ`, `input_file_id`)에 저장하고 같은 사양서의 다음 회차에서 다시 쓴다. 실패한 읽기는 기록만 하고 다음 회차에 다시 읽는다
- 쪽 구분이 맞지 않으면 한 번 다시 전사한다. 그래도 안 되거나, 8쪽·20MiB를 넘거나, 읽을 수 없는 PDF·모델 꺼짐이면 사양서 없이 글만 해석하고 `specUnreviewed: true`로 검토한다
- 첫 해석은 전사 시간만큼 느려진다(전사 제한 `AI_SPEC_TIMEOUT_MS`, 기본 120초). 화면은 진행 표시를 유지한다
- 근거가 고객 글·답변에 없고 사양서에만 있으면 `evidence`에 쪽 번호 `page`를 붙인다
- **문서 치수는 읽지 않는다**(2차 QA 41): 사양서에 적힌 크기를 따로 뽑거나 올린 파일 크기와 비교하지 않고, 그 차이로 검토 표시하지도 않는다. 크기는 올린 파일의 측정값만 쓴다
- 레이어 두께는 "고정밀" 요청이고 그 재질이 0.05를 지원할 때만 0.05를 제안한다

**회차와 검토 표시**: 2회 후에도 미확정이면 `needs_review` 표시. 스키마 검증·AI 호출이 재시도까지 실패한 회차가 2회여도 `needs_review` 표시(실패한 회차도 회차로 센다). 실패한 회차는 `200` + `manualInputRequired: true` (고객이 직접 입력).

**고객이 고친 값 보호**

- 제안은 서버에 저장하지 않는다. 품목 옵션은 고객의 `PATCH /quotes/{quoteNo}/items/{itemNo}`로만 바뀐다 → AI 응답이 늦게 와도 저장된 값을 덮어쓰지 않는다
- 화면은 해석을 요청한 뒤 고객이 고친 필드에는 제안을 자동으로 채우지 않는다. 제안으로 보여 주고 고객이 고르게 한다

AI 호출은 잠금 밖에서 하고, 로그 저장은 계정·소유를 재확인하는 짧은 트랜잭션에서 한다.

**응답 `200`**

| 필드 | 설명 |
|---|---|
| `items[]` | `{ itemNo, fields, evidence }`. `fields`는 제안한 옵션만(`materialCode`·`quantity`·`finishCodes`·`layerHeightMm`), `evidence`는 필드별 근거 `{ quote, page? }` |
| `common` | `{ requestedDueDate?, evidence }` |
| `missing[]` | `{ itemNo, field }`. 아직 못 정한 `quantity`·`materialCode` |
| `conflicts[]` | `{ itemNo?, field, message, options[], choices[] }`. `choices[]`는 고를 수 있는 선택지 `{ label, fields }`. 고객이 고르면 그 `fields`를 품목 옵션 수정으로 보낸다 |
| `questions[]` | 되물음 |
| `flaggedKeywords[]` | 요청 글·답변에서 걸린 검토 키워드 |
| `unboundCandidates[]` | `{ candidateRef, fileRef, fields, evidence }`. 글에서 찾았지만 어느 품목인지 정하지 못한 후보 |
| `manualInputRequired` | 실패한 회차·회차 한도·`stale`이면 `true` (고객이 직접 입력) |
| `needsReview` | 검토 표시. `needs_review`도 같은 값으로 함께 준다 |
| `round` | 이번 회차 번호. 한도에 걸려 AI를 부르지 않았으면 마지막 회차 번호 |
| `baseVersion` | 응답이 기준으로 한 견적 판 (`POST /quotes`의 `baseVersion`) |
| `stale` | AI 호출 중 견적·품목이 바뀌어 요청 때 판과 달라졌거나, 이 회차가 20분을 넘겨 다음 해석이 포기로 닫았음 → 제안은 비우고 `manualInputRequired: true`(포기된 회차는 기록을 덮지 않는다). AI를 부른 응답에만 들어간다 |
| `roundLimitReached` | 회차 한도(`REVIEW` 설정 `ai_clarification_max_rounds`)에 걸려 AI를 부르지 않음 → 빈 제안 + `manualInputRequired: true`. 이 경우에만 들어간다 |
| `specUnreviewed` | 사양서(`specFileId`)가 붙어 있는데 이번 회차에 읽지 못함(위 "사양서 읽기"). `true`이면 검토 표시로 이어진다. 사양서가 없거나 읽었으면 `false` |

**에러**: `400 VALIDATION_FAILED` · `409 QUOTE_NOT_EDITABLE` · `409 INTERPRET_IN_PROGRESS` (같은 견적의 해석이 진행 중, 20분 안에 시작한 회차) · `429 RATE_LIMITED` (`details.reason: RATE_LIMIT`) · `503 AI_POLICY_NOT_CONFIGURED` (AI 해석 설정 없음)

**새로고침 때 되살리기 — 접수용 형식의 `interpretation`** (S15P31D110-161)

02 제작 조건을 새로고침하면 화면은 `GET /quotes/{quoteNo}`의 `interpretation`으로 회차·되물음을 되살리고, 되살리려고 `interpret`를 다시 부르지 않는다(다시 부르면 회차가 올라간다). 값은 `ai_call_logs`의 마지막 `INTERPRET` 회차에서 읽기만 한다. 위 정책대로 품목별 제안(`items`·`missing`·`conflicts` 등)은 저장하지 않으므로 되살리지 않는다. 해석한 적이 없으면 `null`.

| 필드 | 설명 |
|---|---|
| `round` | 마지막 회차 번호. 한도에 걸린 요청은 회차를 남기지 않으므로 그대로다. 포기한 회차도 센다 |
| `maxRounds` | `REVIEW` 설정 `ai_clarification_max_rounds`. 설정을 읽지 못하면 `null` |
| `questions[]` | 그 회차의 되물음. **개인정보를 가려 저장한 값**이라 `interpret` 응답의 원문과 다를 수 있다 |
| `manualInputRequired` | 그 회차가 실패·`stale`이었거나 결과 없이 끝났으면(포기 등) `true` |
| `stale` | 그 회차의 해석 중에 견적이 바뀌어 제안을 비웠음. 해석 뒤 견적이 바뀐 것은 반영하지 않는다(아래 `baseVersion`으로 비교) |
| `baseVersion` | 그 회차가 기준으로 한 견적 판(해석 응답의 `baseVersion`과 같음). 지금 견적의 `baseVersion`과 다르면 해석 뒤 견적이 바뀐 것이다(옵션·품목 수정, 형상 분석 결과 반영). 고객이 직접 수정했거나 질문이 해결됐다는 뜻은 아니다. 분석 완료·재분석만으로도 달라질 수 있으므로 FE는 질문 표시 정책을 별도로 정한다. 진행 중·포기한 회차와 이 필드가 생기기 전 기록은 `null`(모름). 해석 끝의 `needsReview` 갱신은 판을 바꾸지 않는다 |
| `inProgress` | 20분 안에 시작한 그 회차가 아직 진행 중. 이때 `questions`는 비고 `manualInputRequired`는 `false`, `interpret`는 `409 INTERPRET_IN_PROGRESS` |
| `roundLimitReached` | `round >= maxRounds` → 다음 `interpret`는 AI를 부르지 않는다 |

### `POST /quotes/{quoteNo}/estimate` — 가격 미리보기

구현: S15P31D110-156, 성공 `200`. 화면 호출·응답·타입 사용은 [자동 견적 연동 가이드](./quote-api-guide.md)를 참고한다.

보낸 품목은 그 옵션으로, 안 보낸 품목은 저장된 옵션으로 **견적서 전체**를 계산한다. 저장하지 않는다. `DRAFT`·`QUOTED`(미만료)에서 쓴다.

**준비된 품목만 계산한다**(S15P31D110-239). 아래 품목은 오류 대신 `calcStatus: NOT_COMPUTED`·`price: null`로 주고 나머지 품목을 계산하며, `summary.partial: true`다. 견적 받기·옵션 변경·검토 조정은 그대로 `409 QUOTE_NOT_READY`·`400 VALIDATION_FAILED`다.

- 분석이 대기·처리 중인 품목: `analysis.status`가 `QUEUED`(분석 작업이 아직 없을 때 포함)·`RUNNING`이다. 이전 시도의 DFM 판정은 보여 주지 않는다(`dfm.verdict: null`). FE는 분석 상태를 다시 조회하고 끝나면 미리보기를 다시 부른다
- 재질·수량이 빈 품목(저장된 옵션). 보낸 값이 잘못된 경우(비활성 재질, 수량 범위, 후공정 조합, 레이어 두께)는 그대로 `400`
- `reviewRequired`·`reviewItemNos`는 견적 공통 사유와, 계산하지 않은 품목의 사유(`ANALYSIS_FAILED`·`UNKNOWN_MATERIAL_OR_FINISH`·DFM 사유)도 넣어 판정한다. 분석 중인 품목은 DFM·`ANALYSIS_FAILED` 사유를 세지 않으므로, `partial`이면 분석이 끝난 뒤 바뀔 수 있다

| 요청 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `items[]` | array |  | 바꿔 볼 품목. 안 보낸 품목은 저장된 옵션 |
| `items[].itemNo` | int | O | 품목 번호 |
| `items[].materialCode` `quantity` `finishCodes` | int / string[] | O | 옵션 |
| `items[].layerHeightMm` | number \| null |  | 레이어 두께. 보낸 품목에서 빼거나 `null`이면 기본 두께(아래 공통 규칙)로 계산하고, 저장된 두께를 이어받지 않는다 |
| `requestedDueDate` | date \| null |  | 희망 납기. 빼면 저장된 희망 납기, `null`이면 희망 납기 없이 계산한다. 어느 쪽이든 저장하지 않는다 |

**응답 `200`** (검토가 필요한 변경 — [계산 공식](./pricing-formula.md) 샘플 Q04: 견적서 합계 300만 원 이상)

```json
{
  "currency": "KRW",
  "items": [
    { "itemNo": 1, "file": { "fileId": "fil_7Hq4vR", "name": "SHP-046_housing.stl" }, "analysis": { "status": "SUCCEEDED" }, "calcStatus": "COMPUTED", "pricingSource": "ENGINE",
      "options": { "materialCode": "HIGH_TEMP", "layerHeightMm": 0.1, "quantity": 25, "finishCodes": ["BASIC", "SUPPORT_REMOVAL", "SANDING"], "orientation": "ORIGINAL" },
      "price": { "unitPrice": 154026, "quantityDiscountRate": 0.95, "lineFixedCost": 2000, "lineTotal": 3660118 }, "leadTimeBusinessDays": 6, "dfm": { "verdict": "PASS", "checks": [] },
      "itemTotalWithVat": 4026110 }
  ],
  "summary": { "itemsTotal": 3660118, "total": 3660100, "vat": 366010, "totalWithVat": 4026110, "minimumOrderMet": true, "shortfallKrw": 0, "leadTimeBusinessDays": 6, "expectedDueDate": "2026-10-28", "partial": false },
  "reviewRequired": true, "reviewItemNos": [],
  "reviewNotice": "이대로 견적을 받으면 운영자 확인으로 넘어가며, 확인하는 동안에는 견적을 수정하거나 구매할 수 없어요.",
  "reviewReasons": [{ "code": "HIGH_AMOUNT", "itemNo": null, "ruleCode": null, "threshold": null, "limitKrw": 3000000 }]
}
```

- `items[].itemTotalWithVat`: 그 품목만 견적 받을 때 합계(부가세 포함). `summary`와 같은 규칙(100원 반올림 뒤 부가세)으로 그 품목 `lineTotal` 하나만 더한 값이고, 가격이 없으면 `null`. `summary.totalWithVat`는 안 보낸 품목까지 더한 견적 전체라, 02 재질 금액처럼 모델 하나의 금액을 보일 때 이 값을 쓴다(2026-11-13 QA 87번). 이 필드는 미리보기 응답에만 있다
- 품목 사유(수량 상한·DFM FAIL 등)가 있으면 `reviewItemNos`에 그 품목 번호
- `reviewReasons`: 고객 화면 태그용 사유(2026-11-19). 각 항목은 `{ code, itemNo, ruleCode, threshold, limitKrw }`이고 품목 사유면 `itemNo`, 견적 전체 사유면 `null`. 같은 사유는 한 번만, 검토 대상이 아니면 `[]`
  - `code`: `DFM_FAIL`(제작 어려움 규칙마다 하나, `ruleCode`·`threshold`(MIN_WALL은 mm). 규칙을 모르면 `ruleCode: null` 하나) · `MIN_WALL_UNCERTAIN`(2026-11-20부터 새로 만들지 않음. 옛 검토 건에만 있다) · `ANALYSIS_FAILED` · `COMPLEX_MODEL`(시간·메모리 상한으로 측정을 끝까지 못 함, 2026-11-19) · `QUANTITY_LIMIT` · `DUE_DATE_TOO_SHORT` · `HIGH_AMOUNT`(`limitKrw` = 정책의 검토 기준 금액, 부가세 전 · 이상) · `MANUAL_PRICE_CHANGE` · `OTHER`
  - 고객에게 알릴 것이 없는 내부 사유(`KEYWORD`·`PROHIBITED_KEYWORD`·`AI_UNRESOLVED`·`UNKNOWN_MATERIAL_OR_FINISH`)는 내부 코드를 드러내지 않고 견적 전체 `OTHER` 하나로 접는다
  - 화면 문구는 FE `utils/review-reasons.ts`가 정한다(예: `DFM_FAIL`+`MIN_WALL` 0.4 → '두께가 0.4mm보다 얇아요', `HIGH_AMOUNT` → '부가세 전 300만 원 이상이라 검토가 필요해요', `COMPLEX_MODEL` → '모델이 복잡하여 운영자 검토가 필요해요')
- `reviewNotice`는 견적 상태에 따라 다르다. 위 예시는 `DRAFT`(견적 받기 전)이고, `QUOTED`(조건 바꾸기 미리보기)는 "이대로 조건을 바꾸면 운영자 확인으로 넘어가며, 확인하는 동안에는 견적을 수정하거나 구매할 수 없어요."다. `POST /revisions`의 `409 REVIEW_CONFIRMATION_REQUIRED` `details.reviewNotice`도 구현할 때 `QUOTED` 문구를 쓴다
- 이 응답을 보고 변경하려면 `POST /revisions`에 `acceptReview: true`를 함께 보낸다
- DFM은 규칙 판정과 기본 안내 문구만. 품목 메시의 활성 버전 임베딩이 없으면 견적 받기와 같이 5초 안에 한 번 만들어 보고 계산한다
- 계산 가능한 결과가 없는 품목은 아래 공통 규칙의 "분석 상태에 따른 처리"
- `reviewRequired`는 견적 상태에 맞는 사유 목록으로 판정한다: `DRAFT`는 견적 받기 기준, `QUOTED`는 옵션 변경 기준(수동 단가 품목이 있으면 `MANUAL_PRICE_CHANGE`로 항상 `true`)

**에러**: `400 MATERIAL_FINISH_INCOMPATIBLE` (`details.itemNo`) · `400 VALIDATION_FAILED` (수량 범위는 형식 오류라 `details.fields`, 지원하지 않는 레이어 두께·비활성 재질은 `details.itemNo`) · `403 FORBIDDEN` · `409 QUOTE_NOT_EDITABLE` (`DRAFT`·미만료 `QUOTED`가 아님) · `409 QUOTE_NOT_READY` (계산하는 동안 품목이 바뀜, `details.itemNos`. 분석 중에는 쓰지 않음) · `409 FILE_NOT_READY` · `410 QUOTE_EXPIRED` · `410 FILE_DELETED` · `422 FILE_INVALID` (`details.itemNo`) · `429 RATE_LIMITED` (`details.reason: RATE_LIMIT`) · `503 POLICY_UNAVAILABLE` (활성 단가 정책 없음)

### `POST /quotes/{quoteNo}/finalize` — 견적 받기

구현: S15P31D110-156, 성공 `201`로 현재 견적 상세를 반환한다. 동일 키 재생에는 `Idempotent-Replayed: true`를 붙인다.

저장된 품목 옵션으로 견적서를 확정한다. 결과는 `QUOTED` 또는 `IN_REVIEW`. `Idempotency-Key` 권장. **품목 하나만 걸려도 견적서 전체가 `IN_REVIEW`**이고, 사유에는 품목 번호를 함께 기록해 `reviewItemNos`로 보여 준다.

요청 `{ requestedDueDate?, acceptReview? }`
- `requestedDueDate`: 보내면 견적의 희망 납기를 갱신하고 그 값으로 평가한다(미리보기와 같은 결과).
- `acceptReview`: 결과가 운영자 검토(`IN_REVIEW`)면 `true`가 있어야 저장한다. 없으면 `409 REVIEW_CONFIRMATION_REQUIRED`(`details.reviewNotice`·`reviewItemNos`·`reviewReasons`, 미리보기의 `DRAFT` 안내 문구 · 같은 사유 모양)이고 아무것도 저장하지 않는다. 검토 중에는 견적을 고치거나 철회할 수 없어서 고객 확인을 받는다(옵션 변경과 같은 장치, S15P31D110-286). 저장하지 않은 409라 같은 `Idempotency-Key`로 `acceptReview: true`를 붙여 다시 보내도 된다. 검토 대상이 아니면 이 값과 상관없이 `QUOTED`

견적 행을 잠그고 `DRAFT`인지 확인한 뒤 처리한다. 동시에 두 번 호출되면 두 번째는 `409 QUOTE_NOT_EDITABLE`, 같은 `Idempotency-Key`면 처음 응답. 품목이 0개면 `400 VALIDATION_FAILED`.

**판정** (위에서부터 차례로 평가)

| 상황 | 결과 |
|---|---|
| 어느 품목의 파일이든 `INVALID`(파싱 실패) 또는 원본 삭제 | `422 FILE_INVALID` / `410 FILE_DELETED` + `details.itemNo`. 검토 큐로 보내지 않음 |
| 계산 가능한 분석 결과가 없고 작업이 `QUEUED`·`RUNNING`인 품목이 있음 | `409 QUOTE_NOT_READY` + `details.itemNos` ("분석 중") |
| 모든 품목에 계산 가능한 분석 결과 있음 + 옵션 완비 | 현재 정책으로 품목별 계산·DFM 판정·검토 조건 평가, 합계 계산 → `QUOTED` 또는 `IN_REVIEW` |
| 계산 가능한 분석 결과 없음 + 작업 `FAILED`(`WORKER_ERROR`·`QUEUE_TIMEOUT`) 또는 수리 실패인 품목 | 그 품목은 계산 없이(`NOT_COMPUTED`) 검토 요청 → `IN_REVIEW`, 사유 `ANALYSIS_FAILED`(수리 실패면 `DFM_FAIL`도) + 품목 번호. 작업 실패면 고객이 먼저 `reanalyze`를 시도할 수도 있음 |
| 작업은 `SUCCEEDED`지만 제작 검사 측정 미완료(벽 두께 P01·국소 벽 두께 미측정, 미세 피처 측정 실패, 내부 빈 공간 미측정, 닫힌 다양체의 자기 교차 미확인 등. 미세 피처 `NOT_RUN`은 경고로 계산)인 품목 | 형상(크기·부피·표면적·방향)으로 **가격은 계산**하고(`COMPUTED`) DFM 판정은 비운 채(`verdict: null`) 검토 요청 → `IN_REVIEW`, 사유 `ANALYSIS_FAILED` + 품목 번호. 운영자가 확인한 뒤 금액·판정이 바뀔 수 있다 (2026-11-17, 불확실한 DFM은 운영자 확인) |
| `needs_review = true`이고 재질·수량 미확정 품목 있음 | 옵션 일부가 비어 있어도 검토 요청 → `IN_REVIEW`, 사유 `AI_UNRESOLVED` |
| `needs_review = true`이고 옵션은 모두 채워짐 (실패 회차 뒤 고객이 직접 입력 등) | 견적은 계산하되 검토 요청 → `IN_REVIEW`, 사유 `AI_UNRESOLVED` |
| `requestedMaterialText`·`requestedFinishText`가 있는 품목 (마스터에 없는 요청) | 그 품목은 계산 없이 검토 요청 → `IN_REVIEW`, 사유 `UNKNOWN_MATERIAL_OR_FINISH` + 품목 번호 |
| 그 외 옵션 누락 | `400 VALIDATION_FAILED` + `details.itemNo` |
| 견적서 합계(`total`, 공급가) ≥ 300만 원 | 견적은 계산하되 → `IN_REVIEW`, 사유 `HIGH_AMOUNT` (견적 단위) |
| 키워드 검사에 걸림: 요청 글·되물음 답변·**현재 사양서에 대한** 해석 결과. 붙인 사양서를 읽지 못한 것은 사유가 아니다(2차 QA 39, 11/14) | 견적은 계산하되 검토 요청 → `IN_REVIEW`, 사유 `KEYWORD`. 금지 키워드면 `PROHIBITED_KEYWORD` → 운영자가 반려 |
| 비회원이고 결과가 검토 대상(`IN_REVIEW`) | 검토를 만들지 않고 `401 LOGIN_REQUIRED` (`details.reason: REVIEW_REQUIRED`). 로그인·가져오기 후 다시 요청 |
| 회원이고 결과가 검토 대상인데 `acceptReview: true`가 없음 | 저장하지 않고 `409 REVIEW_CONFIRMATION_REQUIRED` (`details.reviewNotice`·`reviewItemNos`·`reviewReasons`) |

- `IN_REVIEW`로 가면 **해당하는 사유를 모두 모아** 검토 건에 기록한다(품목 사유는 품목 번호와 함께). 키워드 검사는 계산 여부와 상관없이 항상 한다 → 계산 없이 검토로 가도 `PROHIBITED_KEYWORD`가 빠지지 않는다
- **키워드 문맥 판정 (11/10 QA B-01):** 키워드는 공백을 지우고 넓게 찾는다(사양서의 "의 료 기기"도 잡기 위해). 그래서 "장식품"의 "식품", "나무 기둥"의 "무기"처럼 다른 뜻에도 걸린다.
  - 해석(`interpret`) 회차에서 키워드가 걸렸을 때만 Qwen을 한 번 더 불러, 걸린 곳의 앞뒤 약 20자를 보고 그 뜻으로 쓰였는지 판정한다(`keyword-context-r1`). 판정은 그 회차의 해석 기록(`ai_call_logs.result.keywordChecks`·`keywordJudge`)에 남긴다.
  - 회차 한도와 견적 받기는 Qwen을 다시 부르지 않고 그 판정을 읽는다. 다음 회차도 이미 판정한 곳은 다시 묻지 않는다. 판정이 없는 문장은 지금처럼 검토로 보낸다.
  - 해제는 **키워드와 걸린 곳의 쌍**으로 한다. 같은 글의 "식품"을 풀어도 "의료"는 따로 판정한다. 같은 곳에 판정이 엇갈리면(같은 질문에 답이 둘, 회차마다 다름) "그 뜻 맞음"이 이긴다.
  - 견적 받기는 해석 기록(JSON)도 다시 훑는다. 그 안의 질문·근거는 고객 낱말을 다른 앞뒤 글로 옮겨 담으므로, 고객 글에 나온 곳이 모두 풀린 키워드는 해석 기록 안에서도 푼다. 해석 기록에만 있는 키워드는 남긴다. 해석 기록의 판정 자체는 빼고 읽는다.
  - 대상 해석 회차들이 판정을 거치고도 남긴 키워드(`result.flaggedKeywords`, 지금 정책 목록에 있는 것만)는 견적 받기에서 풀지 않는다. 견적 받기의 고객 글에는 사양서 글이 없어서, 사양서에서 "그 뜻 맞음"이던 키워드가 풀리지 않게 하기 위해서다. 모든 대상 회차를 합치므로, 판정 실패 회차가 남긴 키워드는 뒤 회차가 같은 곳을 풀어도 검토로 간다.
  - 주의 키워드는 Qwen이 "그 뜻이 아님"이라고 판정하면 뺀다. 금지 키워드는 낱말 하나로 따로 쓰였으면("총기 부품") 판정과 상관없이 남기고, 다른 낱말 안이나 낱말 사이에 걸린 경우("무기질", "나무 기둥")만 뺄 수 있다.
  - 모델 꺼짐·호출 한도·시간 초과·형식 오류면 걸린 것을 모두 남긴다(검토).
  - **운영:** 판정은 해석 응답 안에서 기다리므로 대기열 대기와 호출을 합쳐 10초(`AI_MVP_MODEL_TIMEOUT_MS`가 더 짧으면 그 값) 안에 끝내고, 넘기면 위처럼 모두 남긴다. 누적 호출 한도 `AI_MVP_MAX_MODEL_CALLS`(기본 80)는 판정기가 견적 해석과 **따로** 센다(`AI_MODEL_CALL_LIMIT_MODE=unlimited`면 해제). 키워드가 걸린 회차마다 호출이 1회 늘어난다.
  - 걸린 것만 다시 보므로, 키워드 없이 돌려 말한 위험("음식 담을 그릇")은 잡지 못한다.
- `DUE_DATE_TOO_SHORT`는 품목 중 가장 긴 예상 납기와 비교한다
- 견적서 부가세 포함 합계(`totalWithVat`)가 최소 주문 금액(그 리비전 정책의 `PRICING.minimum_order_krw`, 부가세 포함 2만 2천 원. 4차 QA 7번 · S15P31D110-393) 미만이어도 확정은 된다. 응답에 `minimumOrderMet: false`, `shortfallKrw`. 구매는 `409 MINIMUM_ORDER_NOT_MET`
- 키워드 검사·검토 사유 코드 목록: [ERD 설계서](./erd.md) 4장 견적
- AI 호출을 확정에서 떼어 낸다: AI DFM 설명은 부르지 않고 기본 문구로 저장한 뒤, 커밋 뒤에 비동기로 채운다(ERD 4.12). 임베딩도 분석 직후 비동기로 만들어 두고, 없으면 잠금 밖에서 5초 안에 한 번 시도한다 → 확정이 AI 지연·장애에 묶이지 않는다

**에러**: `400 VALIDATION_FAILED` (품목 0개, 옵션 누락, 수량·레이어 두께 범위, 비활성 재질) · `400 MATERIAL_FINISH_INCOMPATIBLE` (둘 다 `details.itemNo`) · `401 LOGIN_REQUIRED` (`details.reason: REVIEW_REQUIRED`) · `409 QUOTE_NOT_EDITABLE` · `409 QUOTE_NOT_READY` (`details.itemNos`) · `409 REVIEW_CONFIRMATION_REQUIRED` (`details.reviewNotice`·`reviewItemNos`) · `422 FILE_INVALID`·`410 FILE_DELETED` (`details.itemNo`) · `503 POLICY_UNAVAILABLE` (활성 단가 정책 없음)

### `POST /quotes/{quoteNo}/revisions` — 옵션 변경

구현: S15P31D110-202, 성공 `201`로 현재 견적 상세를 반환한다(견적 받기와 같은 형식, `status`는 `QUOTED`·`IN_REVIEW`). 동일 키 재생에는 `Idempotent-Replayed: true`를 붙인다.

`QUOTED`(미만료) 견적의 옵션을 바꿔 새 리비전을 만든다. `Idempotency-Key` 권장.

| 요청 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `baseRevisionNo` | int | O | 화면에 보이던 리비전. 최신이 아니면 거부 |
| `items[]` | array | O | 원하는 품목 **전체** 목록. 목록에 없는 기존 품목은 빠짐 |
| `items[].itemNo` | int | 기존 품목 | 기존 품목 번호 |
| `items[].fileId` | string | 새 품목 | 새로 넣을 3D 파일 |
| `items[].materialCode` `quantity` `finishCodes` | int / string[] | O | 옵션 |
| `items[].layerHeightMm` | number \| null |  | 레이어 두께. 빼거나 `null`이면 기본 두께(미리보기와 같음) |
| `requestedDueDate` | date \| null |  | 희망 납기. 빼면 저장된 값, `null`이면 지운다(미리보기와 같음) |
| `acceptReview` | boolean | 검토 대상일 때 | `true`면 결과가 `IN_REVIEW`여도 진행 |

- 한 품목에는 `itemNo`와 `fileId` 중 하나만 보낸다. 옵션이 그대로인 품목도 목록에 넣어야 남는다
- `409 REVIEW_CONFIRMATION_REQUIRED`는 저장하지 않고 멱등성 키에도 남기지 않는다 → `acceptReview: true`를 붙여 같은 키로 다시 보내도 된다

**처리 순서**
1. 소유 확인(남의 것은 `404`) → 멱등성 키 → 새 품목 파일 행 공유 잠금(id 순) → 견적 행 배타 잠금 (공통 잠금 순서: 파일 → 견적)
2. `QUOTED`·미만료인지(`409 QUOTE_NOT_EDITABLE` / `410 QUOTE_EXPIRED`) → `baseRevisionNo`가 최신인지(`409 QUOTE_REVISION_CHANGED`)
3. 품목 목록 검증: 기존 품목은 `itemNo`가 이 견적의 것인지, 새 품목은 `fileId`가 본인 소유·`MODEL`·`UPLOADED`인지(`POST /quotes`와 같은 오류). 결과 품목이 1개 이상이고 새 품목에 붙일 번호가 99를 넘지 않는지(뺀 품목 포함해 발급 순서대로). 어느 품목의 파일이든 `INVALID`가 아니고 원본이 있는지(`422 FILE_INVALID` / `410 FILE_DELETED`, `details.itemNo`)
4. 현재 정책으로 모든 품목을 재계산하고, 옵션·가격에 따라 달라지는 검토 사유만 다시 평가한다. 요청 글에 대한 `AI_UNRESOLVED`·`KEYWORD`·`PROHIBITED_KEYWORD`와 `needs_review`는 다시 보지 않고, 새 리비전 품목은 `requestedMaterialText`·`requestedFinishText`를 복사하지 않는다 ([ERD 설계서](./erd.md) 4장 견적). 현재 리비전에 `MANUAL` 단가 품목이 있으면 항상 검토 대상(`MANUAL_PRICE_CHANGE`), 분석이 끝났는데 계산 가능한 결과가 없는 품목이 있으면 항상 검토 대상(`ANALYSIS_FAILED`). 분석이 대기·처리 중인 품목이 있으면 저장하지 않고 `409 QUOTE_NOT_READY`
5. 결과가 `IN_REVIEW`이면 비회원은 `401 LOGIN_REQUIRED`(이 판정이 먼저), `acceptReview = true`가 없으면 저장하지 않고 `409 REVIEW_CONFIRMATION_REQUIRED`
6. 작업 중 품목(`quote_items`)을 요청 목록대로 갱신한다(빠진 품목은 `removedAt`, 새 품목은 새 `itemNo`). 새 리비전 + 품목 스냅샷을 저장하고 이전 리비전은 보존
7. `QUOTED`면 유효기간을 새로 시작한다: 견적이 `QUOTED`가 된 시각 + 14 × 24시간 ([ERD 설계서](./erd.md) 4장 견적)
8. 희망 납기를 바꾸면 견적의 희망 납기를 갱신하고, 평가에 쓴 값은 리비전에 기록

검토가 반려되면 견적은 `REJECTED`로 끝나고 직전 리비전으로 되돌리지 않는다. 원래 견적을 지키고 싶으면 같은 파일로 새 견적을 받는다.

**에러**: `400 VALIDATION_FAILED` (형식 오류·수량 범위는 `details.fields`, 새 품목 번호 99 초과·레이어 두께·비활성 재질은 `details.itemNo`) · `400 MATERIAL_FINISH_INCOMPATIBLE` (`details.itemNo`) · `401 LOGIN_REQUIRED` · `409 QUOTE_NOT_EDITABLE` · `410 QUOTE_EXPIRED` · `409 QUOTE_REVISION_CHANGED` · `409 QUOTE_NOT_READY` (`details.itemNos`) · `409 REVIEW_CONFIRMATION_REQUIRED` (`details.reviewNotice`·`details.reviewItemNos`) · `409 FILE_NOT_READY` (새 품목 파일) · `422 FILE_INVALID`·`410 FILE_DELETED` (`details.itemNo`)

### 리비전 조회·PDF

- `GET /quotes/{quoteNo}/revisions`: 리비전 목록 (구현: S15P31D110-202). `{ items: [{ revisionNo, current, createdByType, changeReason, itemsCount, totalWithVat, createdAt }] }`, 오래된 차수부터, 페이지 없음. 확정 전(`DRAFT`)은 빈 목록. `totalWithVat`은 가격 없는 품목이 있으면 `null`. `changeReason`은 운영자 조정 사유(고객 이메일에도 나가는 값)
- `GET /quotes/{quoteNo}/revisions/{revisionNo}`: 리비전 상세(품목별). `quoteNo`·`revisionNo`·`current`·`createdByType`·`changeReason`·`createdAt`·`requestedDueDate`(평가에 쓴 값)·`currency`와 견적 상세 확정 형식의 `items`·`summary`. 운영자·관리자 응답에는 품목별 원가·마진(견적 상세와 같음)과 RAG 근거(`ragMatches`: 유사 이력·유사도·시간·재료 계수, 계수 제외 표시 — 불량·유사도 0 이하, 검토 건 상세와 같은 모양)를 넣는다. 없는 차수 `404`, 숫자가 아니면 `400`
- 두 조회 모두 권한은 상세 조회와 같다(비회원 포함 본인, 운영자·관리자는 모든 견적, 남의 견적 `404`)
- `GET /quotes/{quoteNo}/pdf` (P1): 견적서 PDF(7장 주문서 PDF의 "PDF 공통"). 가격이 확정된 `QUOTED`·`ACCEPTED`·`EXPIRED`(기한이 지난 `QUOTED` 포함)만. 권한은 상세 조회와 같되 비회원은 받지 못한다(받는 분 이름이 없어 `401 LOGIN_REQUIRED`, 화면은 로그인으로 보낸다. 2026-11-14 2차 QA 15). 남의 견적 `404`. 파일 이름 `quote-{quoteNo}-r{revisionNo}.pdf`. 표 위에 상태(기한이 지났으면 '주문 기한 지남')·출력일·주문 기한·희망 납기·예상 납기

**에러**: `401 LOGIN_REQUIRED` (비회원 세션) · `401 GUEST_SESSION_REQUIRED`·`UNAUTHORIZED` · `404 NOT_FOUND` · `409 QUOTE_PDF_UNAVAILABLE` (`DRAFT`·`IN_REVIEW`·`REJECTED` 또는 가격 없는 품목, `details.status`)

### 공통 규칙

**옵션 값**
- **수량**: 품목마다 1 ~ 10,000개. 벗어나면 본문 형식 오류로 `400 VALIDATION_FAILED` (`details.fields`의 `path`가 `items.N.quantity`)
- **레이어 두께**: `layerHeightMm`를 생략하거나 `null`이면 장비 기본값 0.1, 그 재질이 지원하지 않으면 지원하는 값 중 가장 두꺼운 것. 보낸 값이 그 재질의 선택 가능한 두께(`GET /materials`의 `layerHeightsMm`)에 없으면 `400 VALIDATION_FAILED`
- **필수 후공정**: `required = true`인 후공정(기본 후처리, 서포트 제거)은 `finishCodes`에 없어도 서버가 항상 포함해 계산한다. 견적 작성 중 편집(견적 생성·품목 추가·품목 옵션 수정)에 보내도 거절하지 않고 저장에서 뺀다(S15P31D110-282)

**합계**: `total` = 품목 합계(공급가)의 합을 100원 단위로 1번 반올림한 견적서 합계(공급가). `vat` = `total` × 10% (원 단위). `totalWithVat` = 청구 금액. 주문은 이 값을 그대로 복사한다 ([ERD 설계서](./erd.md) 4장 견적).

**분석 상태에 따른 처리**
- 분석이 대기·처리 중인 품목이 있는 견적: 견적 받기·옵션 변경·검토 조정은 `409 QUOTE_NOT_READY` (`details.itemNos`). 미리보기는 그 품목만 `price: null`(`analysis.status: QUEUED`·`RUNNING`)로 두고 나머지를 계산한다(`summary.partial: true`)
- 분석이 끝났는데 계산 가능한 결과가 없는 품목(작업 실패·기한 초과·수리 실패): 미리보기는 그 품목을 계산하지 않고 `calcStatus: NOT_COMPUTED`, 견적 전체 `reviewRequired: true` + 안내 문구. 제작 검사 측정만 덜 끝난 품목은 가격을 계산하고(`COMPUTED`) `reviewRequired: true`
- 측정을 시간·메모리 상한으로 끝까지 못 한 품목(분석 작업 `MODEL_TOO_COMPLEX`·단독 실행 `ANALYZER_MEMORY_LIMIT` 실패, 또는 저장된 결과에 시간 상한으로 빠진 측정)은 `ANALYSIS_FAILED` 대신 `COMPLEX_MODEL`로 운영자 검토에 보낸다. 거부하지 않는다. 다른 측정을 끝까지 했으면 판정은 그대로 두고 사유만 더한다(자동 견적 안 함). 고객이 확인 창에서 한 번 확인(`acceptReview`)해야 검토로 넘어가는 것은 같다 ([AI 복잡한 모델 검토](./ai/complex-model-review.md))
- 파일이 `INVALID`면 미리보기도 `422 FILE_INVALID`

**만료 확인**
- 미리보기·옵션 변경·구매는 상태와 별개로 `expires_at`을 직접 확인한다. 상태가 `EXPIRED`이거나, `QUOTED`인데 기한이 지났으면 **다른 상태 검사보다 먼저** `410 QUOTE_EXPIRED`. 만료 작업이 돌았는지와 상관없이 같은 코드
- `IN_REVIEW`·`ACCEPTED` 등 다른 상태에서는 `expires_at`을 보지 않는다. 만료된 견적은 현재 정책으로 새 견적을 받는다

**검토 중인 견적**: `IN_REVIEW` 중에는 수정할 수 없고(`QUOTE_NOT_EDITABLE`) 철회도 없다(결과를 기다림). 응답에는 내부 사유 코드 대신 안내 문구·`reviewItemNos`·`expectedReplyAt`만 넣는다.

## 6. 견적 검토 큐

| 메서드 | 경로 | 하는 일 | 권한 |
|---|---|---|---|
| GET | `/admin/review-tasks` | 검토 대기 목록 | O A |
| GET | `/admin/review-tasks/{taskId}` | 검토 건 상세 | O A |
| POST | `/admin/review-tasks/{taskId}/approve` | 승인 → `QUOTED` | O A |
| POST | `/admin/review-tasks/{taskId}/adjust` | 품목 조정 → `QUOTED` | O A |
| POST | `/admin/review-tasks/{taskId}/reject` | 반려 → `REJECTED` | O A |

### `GET /admin/review-tasks` — 검토 대기 목록

필터: `status`(생략하면 `OPEN`), `reason`(분기 사유 코드). 먼저 들어온 순. 담당자 지정 없이 운영자가 목록에서 바로 열어 처리한다(정의서 F4-01).

### `GET /admin/review-tasks/{taskId}` — 검토 건 상세

대상 리비전(품목별), 분기 사유(품목 번호 포함), 품목별 DFM·RAG 근거 이력(두 계수, 불량·유사도 0 이하 계수 제외 표시), AI 호출 기록, 분석 오류, 고객이 요청한 재질·후공정 원문, 품목별 원가·마진 항목(5장 `GET /quotes/{quoteNo}`의 운영자 응답과 같음).

`quote.specFile`은 견적에 붙은 사양서의 `{ fileId, name, format, deleted }`이며, 첨부가 없으면 `null`이다. 삭제 여부는 `deleted`로 확인한다. 사양서는 `GET /files/{fileId}/download-url`로 원본을 받고, 품목별 모델 미리보기는 같은 API에 `purpose=PREVIEW`를 보낸다.

열린 검토 건의 품목별 `adjustmentMode`는 현재 파일 분석과 활성 정책으로 판단한다. `ENGINE`이면 납기·방향을 엔진이 정하고, `MANUAL`이면 옵션·단가·납기·방향을 입력해야 한다. `ANALYZING`이면 계산에 쓸 결과가 아직 없어 기다린다. 조정 대상이 아니거나 정책을 쓸 수 없으면 `null`이다. 이 값이 바뀌어도 대상 리비전과 접수 당시 검토 사유는 유지된다.

품목의 `analysisUpdateAvailable`이 참이면 현재 조정에 쓸 분석 결과가 대상 리비전에 기록된 결과와 다르다. 이때 화면에서 옵션·단가를 그대로 두고 조정할 수 있다. 엔진이 계산하고 별도 품목 입력이 없으면 `items: []`로 요청한다.

품목의 `wallExcludedObservation`은 벽 두께 측정에서 제외한 가장 짧은 거리와 그 위치다(`{ minimumMm, pointMm, hitPointMm }`). 국소 벽 두께 탐침이 마주 보지 않는 면에 닿으면 벽 두께로 보지 않아 빼는데, 그런 탐침이 하나라도 있으면 그중 최솟값(`minimumMm`)과 출발점(`pointMm`)·맞은 점(`hitPointMm`)을 기록한다. 판정 수치와 검토 사유 계산에는 쓰지 않는 운영자 확인용 근거다. 이 값을 넣으면 판정이 나빠지는 품목은 `MIN_WALL`이 동의 없는 안내가 된다([12.1](#121-형상-분석--nestjs--pubsub--python-워커)). 2026-11-20 전에 `MIN_WALL_UNCERTAIN` 사유로 검토에 온 건은 검토 화면이 그 품목에서만 DFM 결과를 펼치고 접힌 줄에도 이 값을 올린다. 좌표는 대상 리비전 품목 계산에 쓴 분석 결과의 분석 메시 기준 mm다. 분석 메시는 원본 좌표에 단위(mm 1, inch 25.4)만 곱한 것으로 이동·회전이 없고, 수리한 경우 면 모양만 달라질 수 있다. `purpose=PREVIEW`로 받는 미리보기 메시도 같은 좌표다. 계산에 쓴 분석 결과가 없거나, 측정 상태가 없거나(v1 포함) 형식이 맞지 않거나, 제외한 관측이 없으면 `null`이다.

품목의 `meshErrors`는 대상 리비전 품목 계산에 쓴 분석 결과의 메시 오류 개수다(`{ boundaryEdgeCount, holeCount, nonManifoldEdgeCount, nonManifoldVertexCount, selfIntersection, selfIntersectionPointMm }`, [AI 422](./ai/422-mesh-error-counts.md)). 열린 구멍 수(`holeCount`, 열린 모서리 묶음)와 열린 모서리 수, 면 세 개 이상이 함께 쓰는 모서리 수, 잘못 이어진 꼭짓점 수를 센다. 교차 면은 첫 한 쌍에서 검사를 멈춰 개수 없이 `FOUND`(있음, 그 쌍 첫 면의 중심 `selfIntersectionPointMm`) · `NONE`(끝까지 찾았고 없음) · `NOT_CHECKED`(확인 못 함)만 준다. 기준 메시는 `MESH_ERROR`를 판정한 메시(수리 실패면 원본, 성공이면 수리본)이고 좌표는 `wallExcludedObservation`과 같다. 판정과 검토 사유 계산에는 쓰지 않는다. 수리에 성공하면(`MESH_ERROR` WARN) 고친 메시를 세어 거의 0이므로 검토 화면은 `MESH_ERROR`가 FAIL일 때만 개수를 보인다. 이 필드를 저장하기 전에 만든 분석 결과이거나 형식이 맞지 않으면 `null`이며, 같은 파일을 다시 분석하면 워커가 한 번 다시 계산해 채운다.

`reasons[].detail`은 형상 사유의 근거 한 줄(운영자용)이다. 상세 응답에서 품목 사유 `MIN_WALL_UNCERTAIN`(제외 관측 · 기준 · 판정에 쓴 측정값), `DFM_FAIL`(실패 규칙마다 측정 · 기준, `MESH_ERROR`는 `meshErrors` 개수. 개수가 모두 0이고 교차 면이 `FOUND`가 아니면 면 방향 · 찌그러진 면처럼 개수로 잡히지 않는 문제라고 적음), `ANALYSIS_FAILED`(계산에 쓸 분석 결과 없음 → 메시 수리 실패 → 측정하지 못한 국소 벽 · 미세 피처 상태 순, 지금 파일의 분석 작업 실패 이유는 재분석 뒤 바뀌어 쓰지 않음), `COMPLEX_MODEL`(분석 결과가 없으면 '형상 분석이 시간 · 메모리 상한 안에 끝나지 않아…', 있으면 시간 · 메모리 상한으로 빠진 국소 벽 · 미세 피처 상태, 자기 교차 · 내부 빈 공간 미확인, 핀 분리 중단 사유)만 채우고, 근거가 없거나 다른 사유면 생략한다. 저장된 사유를 바꾸지 않고 응답할 때 품목 근거로 만든다(목록 응답에는 없다).

### `POST /admin/review-tasks/{taskId}/approve` — 승인

요청 `{ note? }` → 견적 `QUOTED`. 모든 품목에 가격이 있는 리비전만 승인할 수 있다(없으면 조정). 검토 중에 어느 품목의 재질·후공정이 비활성화됐으면 승인할 수 없다 → 활성 재질로 조정하거나 반려. 사유에 `PROHIBITED_KEYWORD`가 있으면 다른 사유와 섞여도 반려만 할 수 있다(결정 A2, 조정도 같음).

**판정 순서**: 검토 건 `404` → 처리됨 `409 REVIEW_ALREADY_RESOLVED` → 금지 키워드 `409 PROHIBITED_KEYWORD_REJECT_ONLY` → 파일(모든 품목을 [ERD 1.9](./erd.md) 순서로: 삭제 `410` → 업로드 중 `409` → `INVALID` `422`) → 가격 없음 `409` → 비활성 재질·후공정 `400`

**에러**: `400 VALIDATION_FAILED` (비활성화된 재질·후공정 품목이 있음, `details.itemNos`) · `409 QUOTE_PRICE_REQUIRED` (`details.itemNos`) · `409 REVIEW_ALREADY_RESOLVED` · `409 PROHIBITED_KEYWORD_REJECT_ONLY` · `422 FILE_INVALID`·`409 FILE_NOT_READY`·`410 FILE_DELETED` (`details.itemNo`)

### `POST /admin/review-tasks/{taskId}/adjust` — 품목 조정

품목별 조정을 담은 운영자 리비전 1개를 만들고 견적을 `QUOTED`로 한다(유효기간 새로 시작). 목록에 없는 품목은 현재 옵션으로 다시 계산한다(`items: []`면 전부). 현재 정책으로 계산하고, 검토 사유는 다시 보지 않는다(운영자가 판단). 응답은 승인과 같은 형식(`status: "ADJUSTED"`).

| 요청 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `items[].itemNo` | int | O | 품목 번호. 이 견적의 품목만, 중복 없이 |
| `items[].options` | object |  | `{ materialCode, quantity, finishCodes, layerHeightMm? }` 전체. 활성 재질·후공정만, 레이어 두께는 그 재질이 지원하는 값만(생략하거나 `null`이면 기본값) |
| `items[].unitPrice` | int |  | 최종 개당 단가. 1 이상 `int` 범위 |
| `items[].leadTimeBusinessDays` | int |  | 납기(영업일, 1~365). 계산하지 못한 품목만 |
| `items[].orientation` | enum |  | 출력 방향. 계산하지 못한 품목만 |
| `reason` | string | O | 조정 사유. 리비전 `change_reason`에 남고 고객 이메일에 나간다 |
| `note` | string |  | 운영자 메모(고객에게 보내지 않음) |

**조정 규칙** (품목마다)

| 품목 | 규칙 | 결과 |
|---|---|---|
| 계산 가능한 분석 결과 있음 | `options`(없으면 현재 옵션)로 엔진을 다시 실행해 계산·DFM 판정. `unitPrice`를 주면 가격만 덮어씀. 방향·납기는 엔진이 정하므로 `leadTimeBusinessDays`·`orientation`을 보내면 `400` | `COMPUTED` + `unitPrice`를 줬으면 `MANUAL`, 아니면 `ENGINE` |
| 계산 가능한 분석 결과 없음 | `options`, `unitPrice`, `leadTimeBusinessDays`, `orientation` 모두 필수(목록에 없어도 `400`). 필수 후공정은 서버가 넣는다 | `NOT_COMPUTED` + `MANUAL` |

- **요청 원문**: 옵션을 정한 품목은 요청 원문(`requestedMaterialText`·`requestedFinishText`)을 지운다(새 리비전에 복사하지 않음). 원문이 남은 품목을 `options` 없이 두면 `400` (`details.itemNo`)
- **작업용 품목**: `options`를 준 품목은 작업용 품목(`quote_items`)도 그 옵션으로 바꾼다 → 고객의 다음 미리보기·옵션 변경이 조정된 옵션에서 시작한다
- **분석 중**: 계산 가능한 결과 없이 분석이 대기·처리 중인 품목이 있으면 `409 QUOTE_NOT_READY` (`details.itemNos`, 견적 받기와 같음)
- **INCH 파일**: 파일 단위가 `INCH`인데 출력 파일을 정하는 결과(이 경우 그 파일의 현재 버전 가장 최근 `SUCCEEDED`: 수리 실패·측정 미완료)가 없거나 mm 출력용 파일이 없으면 조정할 수 없다 → `409 UNIT_CONVERSION_REQUIRED` (재분석하거나 반려)
- **출력 파일 기록**: 모든 리비전 품목에 출력 파일을 정하는 분석 결과를 기록한다. 계산 가능한 결과가 있으면 계산에 쓴 결과와 같은 것, 없을 때만 현재 버전 가장 최근 `SUCCEEDED`(수리 실패, 국소 벽 두께·미세 피처 미측정) → 계산한 형상과 출력 형상이 같고, 계산은 못 했어도 MES에는 그 결과의 mm 출력용 파일(INCH 변환·수리본)이 나간다
- **`MANUAL` 단가**: 최종 개당 단가(수량 할인 1.0). `lineTotal = unitPrice × quantity + lineFixedCost` (`lineFixedCost` = 정책의 품목당 후공정비). 고객 응답에서는 원가·마진 내역만 빼고 `unitPrice`·`lineFixedCost`·`lineTotal`은 보여 준다. 견적서 합계·부가세는 품목 합계로 다시 계산한다

**판정 순서**: 검토 건 `404` → 처리됨 `409 REVIEW_ALREADY_RESOLVED` → 금지 키워드 `409 PROHIBITED_KEYWORD_REJECT_ONLY` → 품목 번호·요청 원문 `400` → 활성 정책 없음 `503 POLICY_UNAVAILABLE` → 파일(삭제 `410` → 업로드 중 `409 FILE_NOT_READY` → `INVALID` `422`) → 분석 중 `409 QUOTE_NOT_READY` → 옵션 `400` → 품목별 수동 입력 `400` → INCH `409 UNIT_CONVERSION_REQUIRED`

**에러**: `400 VALIDATION_FAILED` (품목 번호, 수동 입력 누락, 계산한 품목의 납기·방향, 비활성 재질·후공정, 지원하지 않는 레이어 두께, `unitPrice`가 1 미만이거나 `int` 범위 밖. 품목 오류는 `details.itemNo`) · `400 MATERIAL_FINISH_INCOMPATIBLE` · `409 QUOTE_NOT_READY` · `409 UNIT_CONVERSION_REQUIRED` · `409 REVIEW_ALREADY_RESOLVED` · `409 PROHIBITED_KEYWORD_REJECT_ONLY` · `422 FILE_INVALID` (`details.itemNo`) · `410 FILE_DELETED` · `503 POLICY_UNAVAILABLE` (활성 단가 정책 없음)

### `POST /admin/review-tasks/{taskId}/reject` — 반려

요청 `{ reason, note? }` (`reason` 필수) → 견적 `REJECTED`.

### 공통 규칙

- 승인·조정은 어느 품목의 파일이든 `INVALID`이거나 원본이 삭제됐으면 할 수 없다(`422 FILE_INVALID` / `410 FILE_DELETED`). 구매할 수 없는 확정 견적을 만들지 않기 위함이며, 반려만 할 수 있다
- 처리 요청은 견적 행을 먼저 잠근 뒤(공통 잠금 순서) 검토 건이 `status = OPEN`일 때만 반영한다(조건부 갱신). 다른 운영자가 먼저 처리했으면 `409 REVIEW_ALREADY_RESOLVED`
- 승인·조정·반려되면 견적 화면 신호(`quote_events`, 커밋될 때 전달)와 이메일(회원)을 보낸다. 조정 메일은 새 리비전의 청구 금액·유효기간과 조정 사유를 담는다

## 7. 주문

주문 영역의 구현 범위·화면별 호출·조회 기본값은 [프론트 주문 API 연동 가이드](./order-api-guide.md)를 참고한다. 아래 전체 경로 표는 계획된 기능도 포함한다. 요청·응답 필드의 실행 기준은 해당 빌드의 OpenAPI다.

| 메서드 | 경로 | 하는 일 | 권한 |
|---|---|---|---|
| POST | `/orders` | 견적서로 주문하기 | C |
| GET | `/orders` | 주문 목록 | C O A S |
| GET | `/orders/{orderNo}` | 주문 상세 | C O A S |
| GET | `/orders/{orderNo}/status-events` | 상태 이력 | C O A S |
| POST | `/orders/{orderNo}/status-events` | 상태 바꾸기 (취소·제작·되돌림 전부) | C O A S |
| GET | `/orders/{orderNo}/items/{itemNo}/production-file` | 출력용 파일 받기 | O A S |
| POST | `/orders/{orderNo}/reorder` | 같은 파일로 다시 견적 (P1) | C |
| GET | `/orders/{orderNo}/pdf` | 주문서 PDF (P1) | C O A |

### `POST /orders` — 주문하기

견적서 1장을 주문 1건으로 만든다. 품목과 금액(`itemsTotal`·`total`·`vat`·`vatRate`)은 리비전에서 그대로 복사하고 다시 계산하지 않는다. `Idempotency-Key` 필수.

| 요청 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `quoteNo` | string | O | 견적 번호 |
| `revisionNo` | int | O | 화면에 보이던 리비전. 최신이 아니면 거부 |
| `acknowledgeDfmWarnings` | boolean | 경고 있을 때 | 동의가 필요한 DFM 경고(`ackRequired`) 품목이 있으면 `true` |
| `shipping` | object | - | 05-3 받는 분·배송지 `{ recipientName, phone, postalCode, address1, address2, note? }`. **지금은 선택**이고 05-3 화면이 붙으면 필수로 바꾼다 (S15P31D110-287) |
| `consents` | object | `shipping` 있을 때 | `{ shippingPrivacy?, statusNotifications? }`. `shipping`을 보내면 `shippingPrivacy: true` 필수. `statusNotifications` 생략 시 `true` |

**받는 분·배송지·동의** (05-3, S15P31D110-287)
- `recipientName`: 1~50자(앞뒤 공백 제거). `phone`: 휴대폰(010·011·016~019)·02·지역번호(0[3-6][1-5])·070으로 시작하는 번호, 하이픈 허용, 숫자만 저장. `postalCode`: 숫자 5자리. `address1`·`address2`(상세 주소): 1~200자(상세 주소는 2026-11-14 2차 QA 16부터 필수). `note`(배송 요청): 0~200자, 빈 칸(`""`·공백)은 없음으로 저장
- `shipping`을 보냈는데 `consents.shippingPrivacy`가 `true`가 아니면 `400 VALIDATION_FAILED`(`details.fields[path: consents.shippingPrivacy]`)이고 주문을 만들지 않는다. 동의하면 주문에 동의 시각을 남긴다
- `statusNotifications: false`면 진행 알림(출력 시작·제작 완료·출고) 메일을 보내지 않는다. 주문 접수·결제 확인·환불·재제작 청구·취소·반려 메일은 거래 안내라 이 값과 상관없이 보낸다 (8장 알림)
- 탈퇴하면 받는 분·배송지를 지우고 동의 시각은 남긴다 ([ERD 5.11](./erd.md#511-탈퇴))
- 저장한 배송지([`/me/addresses`](#meaddresses--내-배송지-목록))를 골라 주문해도 요청은 같다: 화면이 그 값을 `shipping`에 복사해 보내고, 주문은 배송지를 참조하지 않는다. 05-3에서 '이 배송지를 배송지 목록에 저장'을 체크하면 화면이 주문에 성공한 뒤 `POST /me/addresses`를 따로 부른다(주문 트랜잭션과 별개라 저장이 실패해도 주문은 그대로다)

```json
201 Created
{
  "orderNo": "ORD-261020-0003", "status": "RECEIVED", "paymentStatus": "UNPAID", "currency": "KRW",
  "quote": { "quoteNo": "Q-261020-0007", "revisionNo": 1 },
  "items": [ { "itemNo": "ORD-261020-0003-01", "fileName": "SHP-001_block.stl", "materialCode": "STD_GREY", "quantity": 10, "lineTotal": 12593 } ],
  "itemsTotal": 1655621, "total": 1655600, "vat": 165560, "chargeAmount": 1821160,
  "reviewFlags": [], "leadTimeBusinessDays": 6, "paymentDueDate": "2026-10-23"
}
```

- `total` = 공급가(100원 단위), `chargeAmount` = 공급가 + 부가세. 운영자 결제 확인 금액은 `chargeAmount`와 같아야 한다
- `paymentDueDate`: 무통장 입금 기한. 아래 [입금 기한](#입금-기한)

**처리 순서**
1. 인증(`401`) → 고객 아님(`403`) → `quoteNo` 형식(`400`) → 내 견적인지(`404`) → 멱등성 키(같은 키·본문이면 처음 주문 반환) → 요청 형식(`quoteNo`·`revisionNo` 형식, `acknowledgeDfmWarnings`는 boolean, `shipping`·`consents` 형식과 개인정보 동의)
2. 사용자 행 공유 잠금·계정 재확인 → 견적 행 잠금 → `QUOTED`·만료 전·최신 리비전·품목 파일 정상·INCH면 mm 출력 파일 있음
3. 부가세 포함 합계가 그 리비전 정책의 최소 주문 금액(`PRICING.minimum_order_krw`, 부가세 포함 2만 2천 원) 미만이면 거부(견적 화면의 `minimumOrderMet`과 같은 값). 동의가 필요한 경고(`ackRequired`) 품목이 있는데 동의가 없으면 거부, 있으면 품목마다 그 WARN 규칙 코드를 `acknowledgedWarnRules`로, 주문에 확인 시각을 저장(동의 제외 안내는 넣지 않음, DFM-11)
4. 지금 기준 예상 납기가 희망 납기보다 늦으면 `reviewFlags`에 `DUE_DATE_AT_RISK` (300만 원은 견적 단계에서 이미 검토)
5. 주문(받는 분·배송지·동의 포함)·품목(리비전 품목에서 제작 지시 값 복사)·첫 이벤트(`RECEIVED`)·접수 알림(`PENDING`) 저장, 견적 `ACCEPTED`, 멱등성 응답 기록 → 커밋. `orders.quote_id` unique라 중복 주문은 DB에서도 막힘

- 주문은 `UNPAID`로 생긴다. 입금 기한(`payment_due_date`)도 이때 정해 저장한다. 취소·반려 때 `PAID`였으면 같은 트랜잭션에서 `REFUND_REQUESTED`, 운영자가 외부 환불 후 `refund-complete`로 `REFUNDED` (8장). 전액 환불만
- 주문이 취소·반려돼도 견적은 되살리지 않는다

#### 입금 기한

무통장 입금을 기다리는 기한이다. 요구사항 정의서 v1.1에 없어 팀이 정했다(영업일 3일, 지나면 표시만).

- **기한 날짜** = 주문일(주문 시각의 KST 날짜) 다음 영업일부터 세어 **3영업일째**. 그날 23:59:59(KST)까지가 기한이다. 주문일은 세지 않는다(납기 `leadTimeBusinessDays`와 같은 규칙). 영업일은 주말과 정책 `CALENDAR` 휴일을 뺀 날이고, 달력 설정이 없으면 주말만 뺀다
  - 예: 11/11(수) 주문 → 11/12(목)·11/13(금)·11/16(월) → `2026-11-16`. 토요일·공휴일에 주문해도 다음 영업일부터 센다
- 영업일 수 3은 서버 상수(`PAYMENT_DUE_BUSINESS_DAYS`)다. 정책 화면에서 바꾸지 않는다
- 주문 생성 때 계산해 `orders.payment_due_date`에 저장한다. 나중에 달력을 고쳐도 이미 받은 주문의 기한은 바뀌지 않는다. 이 칸이 생기기 전 주문(값 없음)은 조회 때 같은 규칙으로 지금 달력을 써서 계산한다. 그래서 그런 옛 주문만은 달력을 고치면 기한이 바뀔 수 있다
- **기한 지남**(`paymentOverdue: true`) = `paymentStatus`가 `UNPAID`이고, 상태가 `CANCELLED`·`REJECTED`가 아니며, 오늘(DB 시각의 KST 날짜)이 기한 날짜보다 뒤. 기한 당일은 지나지 않은 것으로 본다. 입금을 확인하면(`PAID`) 다시 `false`
- 지나도 **표시만** 한다. 자동 취소·알림은 없고, 취소는 지금처럼 운영자가 `status-events`로 한다
- 회원·직원의 목록·상세에 `paymentDueDate`·`paymentOverdue`가 있다. MES 응답에는 없다

**에러**: `400 VALIDATION_FAILED` (요청 형식, `shipping` 형식, 배송지를 보냈는데 개인정보 동의 없음 → `details.fields`) · `400 IDEMPOTENCY_KEY_REQUIRED` · `401 LOGIN_REQUIRED`(헤더 없음)·`UNAUTHORIZED`(토큰 무효) · `403 FORBIDDEN` (고객이 아님) · `404 NOT_FOUND` · `409 QUOTE_NOT_PURCHASABLE` · `410 QUOTE_EXPIRED` · `409 QUOTE_REVISION_CHANGED` · `410 FILE_DELETED`·`409 FILE_NOT_READY`·`422 FILE_INVALID`(품목 파일, [ERD 1.9](./erd.md) 순서)·`409 UNIT_CONVERSION_REQUIRED` (`details.itemNo`) · `409 MINIMUM_ORDER_NOT_MET` (`details: { total, shortfallKrw }`, 예: 7,200원이면 `shortfallKrw` 12,800) · `422 DFM_WARN_NOT_ACKNOWLEDGED` (`details.items: [{ itemNo, ruleCodes }]`)

### `GET /orders` — 주문 목록

- 쿼리: `status`, `paymentStatus`, `from`·`to`, `q`, `email`, `page`·`size`, `due`
- 범위: 고객은 내 주문, 운영자·관리자는 전체, MES는 한 번이라도 제작 대기가 된 주문만이고 `q`는 주문·품목 번호로만 (8장). 고객·직원의 `q`는 품목 파일 이름도 찾는다(S15P31D110-286)
- 조회 세부 계약(Jira 42, 팀 협의): `from`·`to`는 **주문 생성일**의 KST 시작일·종료일 모두 포함. `q`는 앞뒤 공백 제거 후 주문·품목 번호(고객·직원은 품목 파일 이름도)의 대소문자 무시 부분 검색이며 `%`·`_`도 문자 그대로 검색한다. `page=1`, `size=20` 기본, 최대 100건.
- `email`: OPERATOR·ADMIN 전용 고객 이메일 **접두어 검색**. 앞뒤 공백 제거·소문자 정규화 후 현재 회원정보에서 해당 문자열로 시작하는 이메일의 주문을 찾는다. `a`→`ap`→`appr`처럼 미완성 이메일도 허용하며 여러 고객이 일치할 수 있다. 완성된 주소도 접두어로 취급한다. 이름은 검색하지 않는다. 정규화 후 1~255자이며 빈 값·내부 공백·길이 초과·중복 매개변수는 `400 VALIDATION_FAILED`, 고객·MES의 유효한 검색 문자열 요청은 `403 FORBIDDEN`. `%`·`_`·`!`는 와일드카드가 아닌 일반 문자다. 검색하지 않을 때는 매개변수를 생략하고, 일치하는 주문이 없으면 `200`의 빈 목록이다. `q`·상태·결제·기간·납기 필터와 AND로 결합하며, 전체 이력은 `email=ap&status=ALL&due=ALL`처럼 기본 조건을 해제한다. FE의 입력 대기·이전 요청 취소·응답 순서 처리는 [프론트 연동 가이드](./order-api-guide.md)를 따른다.
- 고객 기본은 전체 상태·납기, 최신 주문순. 직원 기본 상태는 `RECEIVED`·`REVIEWING`·`QUEUED`·`PRINTING`·`COMPLETED`이고, 납기는 오늘·이후와 미입력만. 직원은 고객 **희망 납기** 오름차순·미입력 마지막·동일 납기는 먼저 접수순. MES 기본은 전체 상태·납기, 최신 주문순이며 제작 대기 진입 범위는 항상 유지한다.
- `due`: `UPCOMING`(오늘·이후 + 미입력), `OVERDUE`(오늘 전), `UNSPECIFIED`(미입력), `ALL`(납기 제한 없음). 직원 기본은 `UPCOMING`, 고객/MES 기본은 `ALL`. 오늘은 DB 시각의 한국 날짜다.
- `status=ALL`은 **조회용 값**이며 주문 상태 enum이 아니다. 상태 조건만 해제한다. 모든 조건은 AND로 결합하므로 전체 기록은 `status=ALL&due=ALL`로 조회한다.
- **환불 대기 목록(P0)**: `status=ALL&due=ALL&paymentStatus=REFUND_REQUESTED`. 취소·반려 및 과거 납기를 포함해야 하므로 일반 작업 목록의 기본 조건을 적용하지 않는다.
- 목록은 요약만 반환한다(`items`, `page`, `size`, `total`). 품목 상세와 고객 연락 정보는 포함하지 않는다. 회원 요약은 `orderNo`, `status`, `paymentStatus`, `chargeAmount`, `currency`, `paymentDueDate`, `paymentOverdue`, `itemsCount`, `requestedDueDate`, `remakeCount`, `createdAt`, `firstFileName`, `totalQuantity`, `expectedDueDate`, `shippedAt`이다. MES 요약은 결제·금액·통화·입금 기한과 아래 08 요약 4칸을 제외한다.
- `paymentDueDate`·`paymentOverdue`: 입금 기한(KST 날짜)과 기한 지남 여부. 규칙은 [입금 기한](#입금-기한). 기한 지남만 거르는 필터는 없다(`due`는 납기 필터)
- 08 목록 요약(S15P31D110-286)
  - `firstFileName`: 품목 번호가 가장 작은 품목의 파일 이름. `totalQuantity`: 품목 수량 합계
  - `expectedDueDate`: 예상 납기(KST 날짜). 고객 귀책 재제작이 있으면 그 새 예상 납기(상세의 `remakeCharge.dueDate`), 아니면 **주문일**(KST) + 리드타임 영업일(정책 `CALENDAR` 휴일·주말 제외, 주문 생성의 `DUE_DATE_AT_RISK`와 같은 계산). 취소·반려·출고면 `null`. 달력 설정이 없으면 주말만 뺀다. 견적 상세의 `summary.expectedDueDate`는 견적을 계산한 날 기준이라 같은 건이라도 하루 이상 다를 수 있다
  - `shippedAt`: 출고 시각. `SHIPPED`일 때만, 그 밖은 `null`
- `paymentStatus` 필터는 회원 전용. MES에는 금융 정보를 공개하지 않으므로 해당 필터를 보내면 `403 FORBIDDEN`.

### `GET /orders/{orderNo}` — 주문 상세

- `status`·`paymentStatus`, `remakeCount`
- `paymentDueDate`·`paymentOverdue` — 입금 기한(KST 날짜)과 기한 지남 여부(고객·직원 상세). 규칙은 [입금 기한](#입금-기한)
- `remakeCharge: { totalKrw, vatKrw, paidKrw, pending, dueDate }` — 고객 귀책 재제작 청구. `dueDate`는 마지막 고객 귀책 되돌림의 새 예상 납기
- `expectedDueDate` — 예상 납기(KST, 저장하지 않고 조회 때 계산). 목록의 `expectedDueDate`와 같은 규칙: 고객 귀책 재제작이 있으면 그 새 예상 납기, 아니면 주문일 + 리드타임 영업일, 취소·반려·출고면 `null`. 희망 납기를 비우고 주문한 주문은 07·운영 목록·상세·주문서 PDF가 이 날짜를 '(기본 납기)'로 보인다. 정렬·`due` 필터는 고객이 고른 희망 납기만 쓴다(5차 QA)
- `items[]` — 제작 지시: 재질, 수량, 레이어 두께, 후공정, 출력 방향, 희망 납기, `remakeCount`, `acknowledgedWarnRules` (단위 mm)
- `items[].fileId`·`fileName` — 품목 파일(고객·직원 상세. MES에는 없다). 고객은 주문한 뒤에도 `PATCH /files/{fileId}`로 이름을 바꿀 수 있고, 상세 · 문서는 늘 지금 이름을 읽는다 (4차 QA 8번). 운영자 화면은 `GET /files/{fileId}/download-url?purpose=PREVIEW`로 품목 모델을 열어 본다 (S15P31D110-391)
- 구매한 견적의 `quoteNo`·`revisionNo`, 공급가·부가세·`chargeAmount`, 진행 시각·희망 납기 등은 OpenAPI의 응답 스키마를 따른다. 조회에서 가격을 다시 산정하지 않는다.
- 고객 이름·이메일·전화번호는 직원 상세의 `customer`에만 제공한다. 고객 본인 응답에는 해당 키가 없으며 MES에는 개인정보·금액·작업자 식별자를 주지 않는다.
- `shipping: { recipientName, phone, postalCode, address1, address2, note } | null` — 05-3 받는 분·배송지(고객·직원 상세). 주문 때 보내지 않았거나 탈퇴로 지워졌으면 `null`. `phone`은 숫자만 (S15P31D110-287)
- `consents: { shippingPrivacyAgreedAt, statusNotifications }` — 배송 개인정보 동의 시각(없으면 `null`)과 진행 알림 수신 여부. MES 상세·목록에는 `shipping`·`consents`가 없다

### `GET /orders/{orderNo}/status-events` — 상태 이력

반영되지 않은 이벤트도 사유와 함께 보여 준다. MES에는 제작 단계 이후 이벤트만 주고 사유는 마스킹한다.

- `page=1`, `size=20` 기본, 최대 100건. `{ items, page, size, total }` 응답.
- 오래된 기록부터 주문별 `seq` 오름차순. 외부 이벤트의 실제 `occurredAt`과 서버의 `recordedAt`을 구분한다. 늦게 도착한 이벤트도 기록 순번을 유지한다.
- `applied=false` 이벤트는 현재 상태에 적용하지 않는다. 처리 주체는 `actorType`·`source`로 제공하고 개인 작업자 UUID는 내보내지 않는다.
- MES는 최초 **적용된** `QUEUED` 기록부터 조회하며 `reason=null`로 마스킹하고 귀책·추가 청구액·작업자 정보를 제외한다.

### `POST /orders/{orderNo}/status-events` — 상태 바꾸기

**구현 현황**: 사람 사용자 경로(운영자·관리자의 전이·반려·취소·되돌림, 고객 취소)와 MES 서비스 토큰 경로(S15P31D110-130)가 모두 있다. 사람 사용자는 `Idempotency-Key` 선택이고 시각은 서버 시각, MES는 `Idempotency-Key`·`occurredAt` 필수이고 아래 판정표대로 `DUPLICATE`·`LATE`를 가린다. 시연은 아래 [스텁](#mes-스텁으로-시연).

주문 상태를 바꾸는 요청은 모두 이것으로 보낸다. 상태는 주문 단위다.

| 호출자 | 보낼 수 있는 전이 |
|---|---|
| 고객 | `RECEIVED`·`REVIEWING` → `CANCELLED` |
| 운영자 | `RECEIVED` → `REVIEWING` → `QUEUED`(`PAID`일 때만, `production_started_at` 기록) → `PRINTING` → `COMPLETED` → `SHIPPED` |
| | `REVIEWING` → `REJECTED` (사유 필수) |
| | `RECEIVED`·`REVIEWING`·`QUEUED` → `CANCELLED` (출력을 시작한 적 없을 때만) |
| | 되돌림: `PRINTING`·`COMPLETED` → `QUEUED` (사유·귀책 필수) |
| MES | `QUEUED` → `PRINTING` → `COMPLETED` → `SHIPPED` (`scopes`에 따라, 되돌림 불가) |
| 시스템 | (P1) `ORDER.auto_queue_on_paid`: 결제 확인 때 `REVIEWING` → `QUEUED` |

- 모든 주문은 `REVIEWING`(결제 확인·파일 최종 점검)을 거친다. (P1) 자동 전이는 `ORDER.auto_queue_on_paid`가 켜져 있고 `reviewFlags`가 없고 견적이(어느 리비전에서도) 검토를 거치지 않은 자동 견적 주문만, `RECEIVED`면 `REVIEWING`을 거쳐 `actorType: SYSTEM`으로
- 처음 `PRINTING`이 되면 `printing_started_at` 기록 → 이후 누구도 취소 불가 (재제작으로 돌아가도)
- `SHIPPED`·`CANCELLED`·`REJECTED`에서는 더 바뀌지 않는다

| 요청 필드 | 타입 | 누가 | 설명 |
|---|---|---|---|
| `toStatus` | enum | 모두 | 바꿀 상태 |
| `reason` | string | 모두 | 반려·되돌림이면 필수 |
| `occurredAt` | datetime | MES만 | 실제 일어난 시각(MES는 **필수**, 시간대 표기 포함). 서버 시각 + 5분보다 미래면 `400`. 적용되면 주문의 마지막 적용 시각, 처음 `PRINTING`이면 출력 시작 시각도 이 값. 다른 호출자는 보내도 무시하고 서버 시각 |
| `source` | string | MES | 보내도 무시. 출처는 서비스 토큰으로 서버가 정함 |
| `itemNos` | string[] | 운영자 되돌림 | 재제작할 품목 전체 번호. 생략하면 전 품목 |
| `fault` | enum | 운영자 되돌림 | `COMPANY` `CUSTOMER` (필수) |
| `remakeChargeKrw` | int | 운영자 되돌림 | 고객 귀책일 때만, 선택. 공급가 0 이상 정수. 생략하면 재제작 품목 합계 |

예: `{ "toStatus": "PRINTING", "reason": "빌드 투입", "occurredAt": "2026-10-20T01:30:00Z", "source": "MES" }` → `201 { "seq": 4, "fromStatus": "QUEUED", "toStatus": "PRINTING", "applied": true, "recordedAt": "…" }`

**처리 순서** — 5번까지 걸리면 이력 없이 거부
1. 인증·허용 범위: 고객은 `CANCELLED`만, MES는 `PRINTING`·`COMPLETED`·`SHIPPED`만. 아니면 `403` (단 MES의 `RECEIVED`·`REVIEWING`·`QUEUED`는 5번에서 `409`)
2. 소유·관계: 범위 밖 주문 `404`, `itemNos`가 다른 주문 것이면 `400`
3. 멱등성 키 (MES 필수). 같은 키 재전송은 처음 응답
4. 요청 형식: 미래 `occurredAt`, 사유·귀책 누락, 회사 귀책에 청구액 → `400`
5. 주문 잠금 후 상태 검사 → `409`
   - `REVIEWING → QUEUED`인데 `UNPAID`, 또는 `QUEUED → PRINTING`인데 재제작 청구 미납 → `PAYMENT_REQUIRED` (미납 청구는 `details.reason: REMAKE_CHARGE`)
   - MES의 되돌림(`RECEIVED`·`REVIEWING`·`QUEUED`)·뒤로 가기 → `INVALID_STATUS_TRANSITION` (시각과 상관없이)
   - 끝난 상태(`SHIPPED`·`CANCELLED`·`REJECTED`)에서 다른 상태 요청(호출자 무관) → `INVALID_STATUS_TRANSITION` (시각과 상관없이)
6. 이미 그 상태 → `200 DUPLICATE` (기록만)
7. MES 보고가 마지막 적용 시각보다 이르면 → `200 LATE` (기록만, 상태 유지)
8. 허용된 전이 → 적용 `201`. 되돌림이면 `remakeCount`·`fault`, 고객 귀책이면 청구액·`remakeDueDate`도 기록하고 청구 누계 갱신·안내 알림
9. 그 밖 → `409 INVALID_STATUS_TRANSITION` (중간 상태를 끼워 넣지 않음)

- 상태에 따라 달라지는 `409`는 멱등성 키에 저장하지 않는다 → 같은 키로 재시도하면 다시 판단

**MES 요청 판정표** (`occurredAt`이 마지막 적용 시각보다 이른가)

| MES 요청 | 이름 | 이르지 않음 |
|---|---|---|
| `RECEIVED`·`REVIEWING`·`QUEUED` (되돌림) | `409` | `409` |
| 현재보다 앞 상태 (예: `COMPLETED`에서 `PRINTING`) | `409` | `409` |
| 끝난 상태에서 다른 상태 | `409` | `409` |
| 현재와 같은 상태 | `200 DUPLICATE` | `200 DUPLICATE` |
| 다음 상태 (예: `QUEUED`에서 `PRINTING`) | `200 LATE` | `201` |
| 건너뛰기 (예: `QUEUED`에서 `COMPLETED`) | `200 LATE` | `409` |

- 예: 되돌림 뒤 1차 출력의 `PRINTING`·`COMPLETED`가 늦게 오면 `LATE`로 기록만 해서 2차 제작 상태를 바꾸지 않는다

**되돌림(재제작)**

| | `COMPANY` | `CUSTOMER` |
|---|---|---|
| 청구 | 없음 | `remakeChargeKrw` 또는 재제작 품목 합계 |
| 새 예상 납기 | 계산 안 함 | 되돌린 날 기준으로 다시 계산 (ERD 6장) |
| 알림 | 없음 | 청구액·부가세·새 납기 메일 |
| 다음 `PRINTING` | 이전 청구가 미납이 아니면 바로 | 재제작 입금 확인(`purpose: REMAKE`) 후 |

- 주문 `remakeCount` +1, `itemNos` 품목의 `remakeCount` +1
- 운영자 화면에 품목별 `acknowledgedWarnRules`를 보여 준다. 그 경고가 실패 원인이면 `CUSTOMER` (서버는 강제하지 않음)

**에러**: `400 VALIDATION_FAILED` · `400 IDEMPOTENCY_KEY_REQUIRED` · `401` · `403 FORBIDDEN` · `404 NOT_FOUND` · `409 PAYMENT_REQUIRED` · `409 INVALID_STATUS_TRANSITION` · `409 IDEMPOTENCY_KEY_REUSED` (언제인지는 위 처리 순서)

**MES가 지킬 것**
- 앞 이벤트가 성공 응답을 받은 뒤 다음을 보낸다
- `PRINTING`이 `201` 또는 `200 DUPLICATE`일 때만 실제 출력을 시작한다. `LATE`면 출력하지 않는다 (`applied`·`notAppliedReason`으로 판단)
- 시계를 서버와 맞춘다(NTP). 늦어도 앞서도 안 된다. 서버 시각 + 5분까지 받는 것은 `400` 기준일 뿐, 그 안의 오차에서 `LATE` 판정이 맞는다는 뜻이 아니다
  - 늦으면: `occurredAt`이 주문의 마지막 적용 시각보다 이르면 `LATE`라서, 운영자가 방금 바꾼 상태 바로 뒤의 보고(예: `QUEUED` 직후 `PRINTING`)도 `LATE`가 되어 출력하지 못한다
  - 앞서면: 운영자 전이·되돌림은 마지막 적용 시각을 서버 시각으로 다시 정한다. 앞선 시각으로 보고한 뒤 운영자가 되돌리면 마지막 적용 시각이 그 보고들보다 이르게 되어, 1차 출력의 늦은 `PRINTING`이 `LATE`가 아니라 `201`로 적용되고 늦은 `COMPLETED`는 `409`를 받는다
- 재전송 응답(`Idempotent-Replayed: true`)이면 출력 전에 `GET /orders/{orderNo}`로 상태·`remakeCount`를 다시 본다
- 재제작은 주문이 `GET /orders?status=QUEUED`에 다시 나타나는 것으로 알고, 품목별 `remakeCount`로 어떤 품목인지 본다

**MES 허용 범위**: `PRINTING`·`COMPLETED`는 `PRODUCTION_EVENT_WRITE`, `SHIPPED`는 `SHIPMENT_WRITE`. 되돌림 요청(`RECEIVED`·`REVIEWING`·`QUEUED`)은 쓰기 범위가 있으면 판정표대로 `409`, 없으면 `403`. 그 밖의 상태(`CANCELLED`·`REJECTED`·모르는 값)는 `403`. 이력은 `actorType: EXTERNAL`·`source: MES`(본문의 `source`는 무시)·외부 시스템 ID로 남는다. 알림은 사람 경로와 같다(첫 `PRINTING`·첫 `COMPLETED`·출고만, `DUPLICATE`·`LATE`는 보내지 않음).

#### MES 스텁으로 시연

`backend/tools/mes-stub.ts`는 실제 MES가 아니라 MES가 부를 순서를 보여 주는 스크립트다. 관리자가 [외부 시스템 토큰](#외부-시스템-토큰--adminservice-clients)을 `PRODUCTION_READ`·`PRODUCTION_EVENT_WRITE`·`SHIPMENT_WRITE`로 발급하고, backend 폴더에서 실행한다(토큰은 셸 기록에 남기지 않게 `read -rs MES_TOKEN && export MES_TOKEN`으로 넣는다).

```bash
export MES_API_BASE_URL=http://localhost:3000/api/v1
node -r ts-node/register tools/mes-stub.ts queued                       # 제작 대기 목록
node -r ts-node/register tools/mes-stub.ts report <주문번호> PRINTING     # 상태 하나 보고
node -r ts-node/register tools/mes-stub.ts run <주문번호>                 # 출력 파일 확인 → PRINTING → COMPLETED → SHIPPED
```

- `report`는 쓴 멱등성 키와 시각을 `[--key … --occurred-at …]`로 함께 보여 준다. 재전송은 그 두 값을 그대로 넣으면 처음 응답(`(재전송 응답)`)을 받는다. 시각만 바꾸면 `409 IDEMPOTENCY_KEY_REUSED`
- 늦은 보고는 `--occurred-at`에 되돌림 이전 시각을 넣어 새 키로 보낸다 → `200 … 기록만 LATE`
- 토큰·서명 URL은 출력하지 않는다. 종료 코드 0 성공, 1 API 거절·늦은 보고, 2 사용법·설정 오류
- 통합 시나리오 9: ① 운영자 결제 확인·`QUEUED` ② `queued` ③ `report … PRINTING`·`report … COMPLETED` ④ ③의 `COMPLETED`를 출력된 키·시각 그대로 재전송 ⑤ 운영자 되돌림 ⑥ `report … COMPLETED --occurred-at <되돌림 이전>` ⑦ `report … PRINTING`·`COMPLETED` ⑧ `report … SHIPPED`

**알림**: 주문 접수, 결제 확인, 첫 `PRINTING`, 첫 `COMPLETED`, 출고, 취소·반려, 환불 완료, 고객 귀책 되돌림의 재제작 안내(추가 청구·새 납기)와 그 추가 청구 입금 확인. 회사 귀책 되돌림·중복·늦은 이벤트로는 보내지 않는다 ([ERD 설계서](./erd.md) 6.9)

### `GET /orders/{orderNo}/items/{itemNo}/production-file` — 출력용 파일

서명 GET URL(5분) + `unit: "MM"`. 품목에 기록된 분석 결과의 mm 출력용 파일이 있으면 그것, 없으면 불변 원본(단위가 `MM`일 때만). 주문이 `QUEUED`·`PRINTING`·`COMPLETED`일 때만 주고, 취소·반려·출고된 주문이면 `409 ORDER_NOT_IN_PRODUCTION`(`details.orderStatus`) → MES는 이것으로 취소를 안다.

```json
200 OK
{ "url": "https://…/analyses/…/output.stl?X-Amz-…", "expiresAt": "2026-10-27T06:05:00Z", "unit": "MM" }
```

- 직원(O A)과 `PRODUCTION_READ` 범위의 MES만. 고객은 자기 주문이어도 `403`. MES는 한 번도 제작 대기가 되지 않은 주문을 `404`로 본다(MES 조회 범위)
- 판정 순서: 인증·권한 → 주문·품목(`404`) → 주문 상태(`409 ORDER_NOT_IN_PRODUCTION`) → 파일(`410`·`409 UNIT_CONVERSION_REQUIRED`)
- 응답 헤더는 `Content-Disposition: attachment`이고 내려받는 이름은 품목 번호(`ORD-261020-0003-01.stl`)다 → MES에 고객 파일 이름을 주지 않는다. `Content-Type`은 원본이면 형식별 값, mm 출력용 파일이면 binary STL이며 `application/octet-stream`(확장자는 저장 키를 따름). 출력용 파일은 바운딩 박스 중심을 원점으로 옮겨 저장해 원본과 좌표가 다르다(치수·형상은 같음, 위 `download-url` 참고)

**에러**: `403 FORBIDDEN` · `404 NOT_FOUND` · `409 ORDER_NOT_IN_PRODUCTION` · `409 UNIT_CONVERSION_REQUIRED` (단위가 `INCH`인데 mm 출력용 파일 없음) · `410 FILE_DELETED` (원본 삭제. 출력용 파일이 남아 있어도) · `503 STORAGE_UNAVAILABLE`

### `POST /orders/{orderNo}/reorder` — 다시 견적 (P1)

구현: S15P31D110-193 (정의서 F3-06 재주문 시 현재 단가정책으로 재견적). 회원 고객만, 내 주문만. 주문 상태와 상관없이(취소·반려 포함) 쓸 수 있다.

`{ itemNos? }`로 고른 품목을 같은 파일로 새 `DRAFT` 견적 1장에 담고, 원래 옵션을 `draftOptions`로 돌려준다. 가격은 견적 받기 때 현재 정책으로 계산. `DRAFT` 상한 대신 하루 생성 한도만 적용.

| 요청 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `itemNos` | string[] |  | 주문 품목 전체 번호(`ORD-261020-0003-01`) 1~99개, 중복 불가. 생략하면(본문 없음 포함) 전 품목 |

- 새 견적: 품목은 주문 품목 번호 순으로 1번부터, 파일은 원래 품목과 같은 파일. `quotes.source_order_id` = 원래 주문. 요청 글·메모·희망 납기·사양서는 옮기지 않는다
- 품목 옵션(`options`): 원래 주문 옵션 중 **지금 정책에서 고를 수 있는 값만** 넣는다. 재질이 비활성·없음이면 재질·후공정·두께를 비우고 수량만, 후공정은 그 재질에서 고를 수 있는 것(활성·허용·필수 아님)만, 두께는 재질 지원 ∩ 기본 장비 두께일 때만(아니면 기본값 `null`). 필수 후공정은 계산 때 서버가 넣는다
- `draftOptions`: 원래 주문 품목에 쓴 재질·수량·후공정(필수 포함)·두께 그대로 (참고용, 고객이 옵션 화면에서 비교)
- 원래 주문·견적은 바뀌지 않는다. 같은 요청을 다시 보내면 견적이 하나 더 생긴다(멱등성 키 없음, `POST /quotes`와 같음)
- 하루 생성 한도는 `POST /quotes`와 같은 카운터를 쓰고, 견적이 만들어진 요청만 센다(파일 오류 등으로 실패하면 세지 않음)

**응답 `201`**: `POST /quotes`와 같은 접수용 형식

**에러** (이 순서로 판정): `401 LOGIN_REQUIRED`·`UNAUTHORIZED` (비회원 세션으로는 안 됨) · `403 FORBIDDEN` (운영자·관리자) · `404 NOT_FOUND` (남의 주문·없는 주문. 본문이 틀려도 404) · `400 VALIDATION_FAILED` (`itemNos` 형식·중복·이 주문에 없는 번호 `details.fields[path: itemNos]`) · `410 FILE_DELETED`·`422 FILE_INVALID` (`details.itemNo` = 주문 품목 번호. 그 품목을 빼고 다시 요청) · `503 AI_POLICY_NOT_CONFIGURED` · `429 RATE_LIMITED` (`details.reason: DAILY_QUOTE_LIMIT`)

### `GET /orders/{orderNo}/pdf` — 주문서 PDF (P1)

고객 본인·운영자·관리자. 모든 상태(취소·반려 포함). 파일 이름 `order-{orderNo}.pdf`. 표 위에 상태·결제 상태·주문일·출력일·견적번호(리비전)·희망 납기·제작 기간, 재제작 추가 청구가 있으면 그 금액(부가세 포함)과 입금 여부. 재제작 추가 청구는 아래 합계(청구 금액)에 넣지 않는다.

**PDF 공통**(견적서·주문서): `200 application/pdf`, `Content-Disposition: attachment`, `Cache-Control: no-store`. A4, 나눔고딕. 요청할 때마다 만들고 저장하지 않는다. 표 위 첫 줄에 공급자(견적서만. 주문서는 5차 QA로 뺐다. `.env`의 `SUPPLIER_NAME`·`SUPPLIER_BUSINESS_NUMBER`·`SUPPLIER_ADDRESS`. 기업에서 실제 값을 받기 전까지 더미값이고 비우면 그 줄을 뺀다)와 받는 분(견적서는 구매자 회원의 이름·연락처를 받는 분에 표시한다. 주문서는 구매자 회원의 이름·연락처를 구매자 행에, 배송지 수령인의 이름·연락처를 그 아래 받는 분 행에, 배송지(`(우편번호) 주소 상세 주소`)를 그 아래 받는 곳 행에 표시한다(5차 QA). 연락처는 하이픈 형식이며, 연락처가 없으면 이름만, 해당 인물 정보가 없으면 `-`로 표시한다. 회사명은 쓰지 않는다), 오른쪽 위에 직인(`SUPPLIER_SEAL_IMAGE` PNG·JPEG 파일 경로. 비우거나 파일이 없거나 이미지가 아니면 직인만 생략). 품목마다 파일 이름·재질 이름·레이어 두께·후공정 이름·수량·단가·수량 할인·후공정비·품목 합계, 아래에 공급가(100원 단위로 반올림한 값이지만 표에는 '공급가'로만 쓴다, 2차 QA 13) / 부가세 / 합계. 반올림 전 품목 합계 줄은 두지 않는다(4차 QA 11번). 직원이 받아도 고객 문서와 같다(원가·마진·RAG 계수 없음, 고객정보는 구매자와 주문서 배송 수령인의 이름·연락처·배송지, [ERD](./erd.md) 마진 노출). 품목이 많으면 여러 쪽에 나뉘고 쪽마다 표 제목을 다시 그린다. 한 품목이 한 쪽보다 길면(긴 파일 이름·후공정이 많음) 번호·금액은 첫 쪽에 두고 품목·조건 칸을 줄 단위로 다음 쪽에 이어 그린다(번호는 다시 씀). 수량 할인은 `1 − quantityDiscountRate`(화면과 같음)

**에러**: `401 LOGIN_REQUIRED`·`UNAUTHORIZED` (외부 시스템 토큰도 `401`) · `403 FORBIDDEN` · `404 NOT_FOUND` (남의 주문)

## 8. 결제·외부 연동·알림

| 메서드 | 경로 | 하는 일 | 권한 |
|---|---|---|---|
| GET | `/orders?status=QUEUED` | MES가 제작 대기 주문을 주기적으로 조회 | S |
| GET | `/orders/{orderNo}/payments` | 결제·환불 내역 | C O A |
| POST | `/orders/{orderNo}/payments/confirm` | 결제 확인 | O A |
| POST | `/orders/{orderNo}/payments/refund-complete` | 환불 완료 기록 | O A |
| POST | `/admin/service-clients` | 외부 시스템 토큰 발급 | A |
| GET | `/admin/service-clients` | 외부 시스템 목록 | A |
| POST | `/admin/service-clients/{clientId}/revoke` | 토큰 폐기 | A |
| POST | `/webhooks/payments/{provider}` | 실제 PG 웹훅 (P2) | 서명 검증 |

### `GET /orders?status=QUEUED` — MES 제작 대기 조회

MES가 주기적으로 호출한다. 되돌림으로 다시 `QUEUED`가 된 주문도 포함하고 주문 단위 `remakeCount`를 보여 준다. 품목별 `remakeCount`는 `GET /orders/{orderNo}`의 `items[].remakeCount`로 본다. **미정**: MES 수신 방식은 MES가 주기적으로 조회(pull)하는 것을 기본값으로 둔다.

### `GET /orders/{orderNo}/payments` — 결제·환불 내역

구현: S15P31D110-100. 주문의 결제·환불 기록을 발생 시각 최신순(같은 시각은 기록 시각·내부 ID 순)으로 보여 준다. 고객은 내 주문만(남의 주문은 `404`), 운영자·관리자는 전체.

| 쿼리 | 설명 |
|---|---|
| `page`·`size` | 기본 1·20, `size` 최대 100 |

```json
200 OK
{ "items": [ { "kind": "PAYMENT", "purpose": "ORDER", "status": "SUCCEEDED", "method": "계좌이체", "amountKrw": 1821160, "currency": "KRW", "occurredAt": "2026-10-21T02:10:00Z", "createdAt": "2026-10-21T02:12:30Z", "memo": "입금자명 확인" } ],
  "page": 1, "size": 20, "total": 1 }
```

- `kind`: `PAYMENT`·`REFUND`. `purpose`: `ORDER`(주문 대금)·`REMAKE`(고객 귀책 재제작 추가 청구). `status`: `SUCCEEDED`·`FAILED`. `method`는 기록이 없으면 `null`
- `occurredAt`은 운영자가 입력한 입금·환불 시각(`confirm`의 `paidAt`, `refund-complete`의 `refundedAt`), `createdAt`은 서버 기록 시각
- `memo`는 운영자·관리자 응답에만 있다. 고객 응답에는 키 자체가 없다. 내부 ID·작업자·PG 거래 식별자는 내보내지 않는다

**에러**: `400 VALIDATION_FAILED` · `401 LOGIN_REQUIRED` (토큰 없음) · `401 UNAUTHORIZED` (토큰 만료·무효) · `403 FORBIDDEN` · `404 NOT_FOUND`

### `POST /orders/{orderNo}/payments/confirm` — 결제 확인

운영자가 입금을 확인하고 기록한다.

| 요청 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `amountKrw` | int | O | 확인한 금액 |
| `method` | string | O | 결제 수단 |
| `paidAt` | datetime | O | 입금 시각. UTC ISO 8601(`Z`로 끝남)만 받는다. `+09:00` 같은 오프셋은 `400` |
| `purpose` | enum |  | `ORDER`(기본) `REMAKE` |
| `memo` | string |  | 메모 |

- `ORDER`(주문 대금): `UNPAID`이고 취소·반려되지 않은 주문만. `amountKrw`는 청구 금액(주문 합계 + 부가세 = `chargeAmount`)과 같아야 한다. 성공하면 `PAID`. (P1) `ORDER.auto_queue_on_paid`가 켜진 자동 견적 주문(`reviewFlags` 없음, 견적이 어느 리비전에서도 검토를 거치지 않음, `RECEIVED`·`REVIEWING`)은 이 트랜잭션에서 시스템이 `QUEUED`까지 전이하고 응답 `status`도 `QUEUED` (7장, S15P31D110-282)
- `REMAKE`(고객 귀책 재제작 추가 청구): `amountKrw`는 미납 추가 청구(공급가 + 부가세)와 같아야 한다. 확인되면 다음 `PRINTING`이 가능해진다 (7장)

**에러**: `400 PAYMENT_AMOUNT_MISMATCH` (`ORDER`: 청구 금액과 다름 / `REMAKE`: 미납 추가 청구와 다름) · `409 PAYMENT_ALREADY_CONFIRMED` (`ORDER`: 이미 확인됨 / `REMAKE`: 미납 추가 청구 없음) · `409 INVALID_STATUS_TRANSITION` (취소·반려된 주문)

### `POST /orders/{orderNo}/payments/refund-complete` — 환불 완료 기록

운영자가 외부에서 환불한 뒤 기록한다. 환불 대기는 주문이 `PAID` 상태로 취소·반려될 때 생긴다 (7장).

| 요청 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `amountKrw` | int | O | 환불한 금액. 결제 금액과 같아야 함 (MVP는 전액 환불만) |
| `method` | string | O | 환불 수단 |
| `refundedAt` | datetime | O | 환불 시각 |
| `memo` | string |  | 메모 |

처리: `payments`에 `REFUND` 행 추가, `paymentStatus`를 `REFUNDED`로, 환불 완료 알림.

**구현 계약 (S15P31D110-148)**: OPERATOR·ADMIN만 기록한다. 실제 성공한 `ORDER` 대금(부가세 포함)과 비교하며, `payments`의 `REFUND / ORDER / MANUAL / SUCCEEDED` 행·주문의 결제 상태·알림 대기를 한 트랜잭션으로 저장한다. 주문의 취소·반려 상태와 상태 이력은 유지한다. 실제 계좌 환불이나 이메일 발송을 이 요청에서 수행하지 않는다.

`method`는 앞뒤 공백 제거 후 1~40자, `amountKrw`는 양의 안전한 정수, `refundedAt`은 UTC ISO 시각이다. `memo`는 선택 문자열이다. 결제 기록이 없거나 중복·통화 불일치·안전하지 않은 금액 등으로 실제 결제액을 확인할 수 없으면 변경 없이 `500 INTERNAL_ERROR`로 중단한다.

**응답 `201`**: `orderNo`, `status`(기존 주문 상태), `paymentStatus: REFUNDED`, `currency`, `amountKrw`, `method`, `refundedAt`(운영자 입력 환불 시각), `confirmedAt`(서버 기록 시각).

`Idempotency-Key`는 선택이지만 재시도에 권장한다. 같은 사용자·키·본문은 최초 응답을 재생하고 `Idempotent-Replayed: true`를 반환한다. 같은 키의 다른 본문은 `409 IDEMPOTENCY_KEY_REUSED`다. 다른 키·다른 운영자·키 생략 요청도 주문 행 잠금과 최신 결제 상태 검사로 중복 환불 기록을 방지한다. 저장 중 실패하면 환불 기록·결제 상태·알림을 함께 롤백한다.

**에러**: `409 REFUND_NOT_PENDING` (`REFUND_REQUESTED`가 아님) · `400 PAYMENT_AMOUNT_MISMATCH` (결제 금액과 다름)

### 외부 시스템 토큰 — `/admin/service-clients`

구현: S15P31D110-44. 관리자(A)만. 같은 동작을 운영자 CLI(`backend/tools/service-token.ts`, [173 문서](./ai/173-nl3d-gpu-worker.md))로도 할 수 있다(같은 함수).

`POST`는 `{ name, scopes }`를 받고 토큰을 이 응답에서 1번만 보여 준다. `GET`은 토큰 값을 뺀 목록, `POST /{clientId}/revoke`는 토큰 폐기.

| 요청 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `name` | string | O | 구분용 이름(예: `MES`). 앞뒤 공백을 뺀 1~100자, 제어 문자 없이. 같은 이름도 된다 |
| `scopes` | enum[] | O | 아래 범위 1개 이상, 중복 불가 |

| scope | 할 수 있는 일 |
|---|---|
| `PRODUCTION_READ` | 조회, 출력용 파일 |
| `PRODUCTION_EVENT_WRITE` | 제작 이벤트 `PRINTING`·`COMPLETED` |
| `SHIPMENT_WRITE` | 출고 `SHIPPED` |
| `GPU_WORKER` | 자연어 3D GPU 워커 내부 API (14장) |

범위 밖 요청은 `403`.

```json
201 Created  (Cache-Control: no-store)
{ "clientId": "svc_8Kd2xQaP1z", "name": "MES", "scopes": ["PRODUCTION_READ", "PRODUCTION_EVENT_WRITE", "SHIPMENT_WRITE"], "revokedAt": null, "token": "svc_…(43자)" }

GET 200
{ "items": [ { "clientId": "svc_8Kd2xQaP1z", "name": "MES", "scopes": ["PRODUCTION_READ"], "revokedAt": null } ] }

POST /svc_8Kd2xQaP1z/revoke → 200
{ "clientId": "svc_8Kd2xQaP1z", "name": "MES", "scopes": ["PRODUCTION_READ"], "revokedAt": "2026-11-05T07:10:00.000Z" }
```

- 토큰은 `svc_` + 무작위 32바이트(base64url). DB에는 SHA-256만 저장하고, 잃어버리면 다시 볼 수 없으니 폐기하고 새로 발급한다
- 같은 발급 요청을 다시 보내면 토큰이 하나 더 생긴다(멱등성 키를 쓰지 않음: 응답을 저장하면 토큰 원문이 DB에 남는다)
- 목록은 폐기한 것까지 만든 순서로 보여 준다. 토큰·해시는 없다
- 폐기하면 그 토큰은 다음 요청부터 `401`. 이미 폐기한 것을 다시 폐기하면 처음 폐기 시각을 그대로 돌려준다
- 폐기 주소에는 **토큰이 아니라 `clientId`**를 쓴다. 둘 다 `svc_`로 시작하지만 토큰을 주소에 넣으면 접근 로그에 남을 수 있다(서버는 `404`)

**에러**: `400 VALIDATION_FAILED` (발급 본문) · `401 LOGIN_REQUIRED`·`UNAUTHORIZED` (서비스 토큰으로는 안 됨) · `403 FORBIDDEN` (고객·운영자) · `404 NOT_FOUND` (없는 `clientId`)

**MES(S) 조회 범위**: 서버가 쿼리와 상관없이 **한 번이라도 제작 대기가 된 주문(취소 포함)**으로 고정한다. `GET /orders`, `GET /orders/{orderNo}`, `status-events`, `production-file` 모두 같은 범위다.
- 응답은 제작 지시 필드만. 고객 개인정보(이름·연락처·회사·이메일)와 작업자 식별자는 뺀다
- 상태 이력은 제작 단계 이후 이벤트만 주고 사유는 마스킹한다
- 검색어(`q`)는 주문·품목 번호로만 찾는다

### 알림

이메일만 보낸다. 알림 행은 업무 트랜잭션 안에서 만든다. 발송기가 알림을 점유해 동시 발송을 막고, 알림당 최대 5번 시도한다. 보낸 직후 장애가 나면 드물게 중복 발송될 수 있다. 대상: 주문 접수, 고객에게 의미 있는 주문 전이(7장. 주문의 진행 알림 동의가 `false`면 출력 시작·제작 완료·출고는 보내지 않음, S15P31D110-287), 결제·추가 청구 입금 확인, 환불 완료, 견적 검토 결과(승인·조정·반려), 고객 귀책 재제작 안내(`ORDER_REMAKE_CHARGE`). 실패하면 1·5·15·60분 간격으로 다시 보내고, `SMTP_URL`이 없으면 보내지 않고 쌓아 둔다. 견적 검토 승인·조정 메일에는 견적서 PDF, 주문 접수 메일에는 주문서 PDF를 붙이고, 보낸 파일은 30일 동안 DB에 보관한다(재시도는 저장본 그대로, 탈퇴하면 바로 삭제, S15P31D110-362). 자세한 규칙: [ERD 설계서](./erd.md) 7.4.

### `POST /webhooks/payments/{provider}` — PG 웹훅 (P2)

실제 PG 연동 때 쓴다. 서명을 검증한다. **미구현**: 지금은 운영자가 입금을 확인해 [결제 확인](#post-ordersordernopaymentsconfirm--결제-확인)으로 기록한다(`provider = MANUAL`).

## 9. 마스터·정책·통계·사용자

| 메서드 | 경로 | 하는 일 | 권한 |
|---|---|---|---|
| GET | `/admin/policy` | 현재 정책 전체 (비활성 재질 포함) | O A |
| PATCH | `/admin/policy` | 재질·후공정·장비·설정을 한 번에 수정 → 새 정책 버전 1개 | A |
| PATCH | `/admin/materials` | 재질 일괄 수정·비활성화 → 새 버전 1개 | A |
| POST | `/admin/materials` | 재질 추가 (가능한 후공정 포함) → 새 버전 | A |
| PATCH·POST | `/admin/finishes` | 후공정 일괄 수정·추가 → 새 버전 | A |
| PATCH·POST | `/admin/machine-profiles[/{code}]` | 장비 수정·추가 → 새 버전 | A |
| PATCH | `/admin/settings/{key}` | 설정 수정 → 새 버전 (`REVIEW` 검토 조건은 P1) | A |
| GET | `/admin/pricing-policies[/{version}]` | 정책 버전 이력·스냅샷 | O A |
| GET | `/admin/stats/summary` | 상태별 건수, 기간 매출 (P1) | O A |
| GET | `/admin/stats/timeseries` | 일·주·월 건수·매출 (P1) | O A |
| GET | `/admin/users` | 사용자 목록 | A |
| POST | `/admin/users/invite` | 운영자 계정 초대 | A |
| POST | `/admin/users/{userId}/reinvite` | 초대 재발송 | A |
| PATCH | `/admin/users/{userId}` | 역할 변경·비활성화·재활성화 | A |
| POST | `/admin/stats/ask` | 자연어 통계 조회 (P2) | O A |

### 정책 수정 — 모든 정책 수정 요청 공통

저장 요청 1번 = 정책 버전 1개. 모든 수정 요청에 `baseVersion` 필수, 현재 버전과 다르면 `409 POLICY_VERSION_CONFLICT`. 삭제 API는 두지 않고 재질·후공정·장비는 `active: false`로 비활성화만 한다.

- 본문: `{ baseVersion, changeNote?, ... }`. 항목은 `code`로 찾는다
  - `POST`(추가)는 전체 필드, 이미 있는 `code`면 400. `active`를 생략하면 `true`
  - `PATCH`(수정)는 `code` + 바꿀 필드만, 없는 `code`면 400. `PATCH /admin/policy`도 수정만 한다
  - 같은 요청 안에 같은 `code`가 두 번 나오면 400
- 응답: 저장된 새 정책 전체 (`GET /admin/policy`와 같은 형식). 응답의 `version`이 다음 수정의 `baseVersion`
- 버전 이름은 저장 시각(UTC ISO 8601, 예 `2026-10-21T05:12:33.123Z`)
- 멱등성 키는 쓰지 않는다. 같은 저장을 다시 보내면 `baseVersion`이 달라져 409

**저장 시 검증** (어기면 `400 VALIDATION_FAILED`)
- 모든 활성 재질의 허용 후공정에 필수 후공정이 들어 있는지
- 재질의 허용 후공정(`finishesAllowed`)에 정책에 없는 후공정 코드가 없는지
- 필수 후공정이 활성인지 (필수 후공정은 비활성화 불가)
- 활성 재질·활성 장비가 각각 1개 이상인지
- `PRICING.default_machine_code`가 활성 장비이고, 그 장비의 `defaultLayerHeightMm`이 `layerHeightsMm`에 있는지
- `RAG.default_when_no_match`가 `clamp_min` 이상 `clamp_max` 이하인지 (`details.fields[].path` = `settings.RAG.default_when_no_match`, `PATCH /admin/settings/RAG`도 같음)

**비활성화의 영향**: 재질·후공정을 비활성화해도 이미 확정된 견적은 유효기간 동안 구매할 수 있다. 새 미리보기·견적 받기·옵션 변경에서는 고를 수 없다 (`400 VALIDATION_FAILED`).

### `PATCH /admin/settings/{key}` — 설정 수정

본문 `{ baseVersion, changeNote?, value }`. `value`는 그 키의 값 **전체**로 교체한다(부분 병합 없음). `REVIEW.ai_clarification_max_rounds`는 자연어 견적 해석이 읽는 1~10만 저장된다(범위 밖은 형식 오류 `400`, `PATCH /admin/policy`의 `settings`도 같음. 조회는 옛 버전 값도 그대로 보여 준다). `key`: `PRICING` `RAG` `DFM` `REVIEW` `CALENDAR` `ORDER`. 키별 항목은 [ERD 설계서](./erd.md) 8 마스터·정책. `REVIEW`(검토 조건 설정)는 P1, 나머지는 P0.

### 통계 — `/admin/stats/summary`, `/admin/stats/timeseries` (P1)

운영자·관리자. 날짜는 KST 달력의 `YYYY-MM-DD`이고 `from`·`to` 모두 포함한다. 없는 날짜, 2000-01-01 이전, `from > to`는 `400 VALIDATION_FAILED`(`details.fields[].path`).

**`GET /admin/stats/summary?from&to`** — 기본 `to` = 오늘, `from` = `to`가 속한 달 1일

```json
{
  "from": "2026-11-01", "to": "2026-11-03",
  "statusCounts": { "RECEIVED": 3, "REVIEWING": 1, "QUEUED": 2, "PRINTING": 1, "COMPLETED": 0, "SHIPPED": 5, "CANCELLED": 1, "REJECTED": 0 },
  "orderCount": 7,
  "revenue": { "orderKrw": 540000, "remakeKrw": 12000, "refundKrw": 27000, "netKrw": 525000 }
}
```

- `statusCounts`: 지금 상태별 주문 수. 기간과 상관없고 8개 상태가 모두 온다
- `orderCount`: 기간 안에 접수된(`orders.created_at`) 주문 수. 취소·반려 포함
- `revenue`: 아래 매출의 세 항목과 순매출(`netKrw`). 모두 공급가

**`GET /admin/stats/timeseries?metric&granularity&from&to`**

- `metric`(필수): `ORDERS` 접수 건수 · `REVENUE` 순매출. `granularity`: `DAY`(기본) · `WEEK`(월요일 시작) · `MONTH`
- 기본 기간: `to`(기본 오늘)까지 구간 30개(일)·12개(주·월). 구간이 366개를 넘으면 `400`
- 응답 `{ metric, granularity, from, to, points: [{ start, value }] }`. `points`는 오래된 순, 빈 구간은 `0`. 첫·끝 구간은 `from`~`to` 안의 값만 세므로 같은 범위의 합은 요약과 같다

**매출**(공급가)은 결제일·환불일 기준으로 아래처럼 계산한다.

```text
매출 = 결제 확인된 주문의 orders.total_krw 합
     + 입금 확인된 재제작 추가 청구 remake_charge_krw 합 (purpose = REMAKE 결제 기준)
     − 환불 완료된 주문의 orders.total_krw 합
```

- `payments.amount_krw`는 부가세가 포함된 청구 금액이라 집계에 직접 쓰지 않는다
- 재제작 입금 행에는 공급가가 없어 주문별 n번째 고객 귀책 청구(0원 제외)와 n번째 재제작 입금(기록 순)을 짝짓는다. 미납 청구가 있으면 다시 출력할 수 없어 청구와 입금이 번갈아 생기므로 정확하다. 미납 청구는 매출이 아니다
- 환불 요청(`REFUND_REQUESTED`)만 된 주문은 아직 빼지 않는다
- 인덱스 없이 주문·결제 전체를 읽는다. 데이터가 커지면 `orders.created_at`·`payments.occurred_at` 인덱스를 둔다

### `POST /admin/stats/ask` — 자연어 통계 조회 (P2)

자연어를 SQL로 바꿔 통계를 조회한다. 읽기 전용 DB 역할로 집계용 뷰만 조회할 수 있다.

구현: S15P31D110-197. 운영자·관리자, 성공 `200`.

- 요청 `{ question }`(앞뒤 공백 제거 후 1~500자). 응답 `{ question, sql, columns, rows, truncated }`
  - `rows`는 최대 200행(넘으면 잘라 `truncated: true`), 행 하나는 글자로 64KB 이하. 숫자는 number(안전 정수 밖·NaN이면 `422 INVALID`), 참거짓은 boolean, 날짜·시각·배열은 DB 글자 그대로(시각은 KST)
- 처리: Qwen(다른 AI 호출과 같은 대기열, `AI_MVP_MODEL_TIMEOUT_MS`)이 SQL 한 문장 또는 답할 수 없는 이유를 낸다 → 사전 검사(`SELECT`·`WITH`로 시작, `;`·주석 없음, 4,000자 이하, 문자열 밖 괄호 균형, `E'…'`·`$`·`\` 없음) → 읽기 전용 로그인(`STATS_DATABASE_URL`)으로 `SELECT * FROM (<sql>) WHERE <행 64KB 넘으면 오류> LIMIT 201`을 한 문장(확장 프로토콜)으로 실행. 문장 3초, 항상 롤백하는 읽기 전용 트랜잭션(문장 안의 `pg_notify`가 앱이 듣는 신호로 나가지 않게), 요청마다 새 접속
  - 행 크기는 DB에서 막는다: 아주 큰 칸이 Node로 오면 드라이버가 문자열 최대 길이를 넘겨 잡을 수 없는 예외로 백엔드 프로세스가 죽는다. 괄호 균형 검사는 감싼 괄호를 닫고 `UNION`으로 이 검사를 피하지 못하게 한다
- 볼 수 있는 것: `stats` 스키마 뷰 `orders`·`order_items`·`quotes`·`revenue`만(마이그레이션 0021). 개인정보·고객이 쓴 글·소유자 id는 넣지 않는다. `stats.revenue`는 위 매출 규칙의 원장이며 `/admin/stats/*`도 이 뷰를 읽는다
- 읽기 로그인은 `orinu_stats_reader` 역할의 멤버이고 다른 권한이 없어야 한다. 앱 계정에서 `SET ROLE`로 바꾸는 방식은 쓰지 않는다(문장 안의 `set_config('role', …)`·`query_to_xml`로 앱 권한을 되찾을 수 있음). 앱 계정·슈퍼유저이거나, 다른 역할의 멤버이거나, 역할·DB를 만들 수 있는 계정으로 설정돼 있으면 실행하지 않고 `503`. 만드는 법: backend/README.md
- 호출 제한 사용자별 1분 10번. 호출 제한을 통과한 호출을 `ai_call_logs`(`STATS_ASK`)에 남긴다(`429`·형식 `400`은 남기지 않음). 질문·원출력·SQL·이유는 개인정보를 가린 글

**판정 순서**: `401`·`403` → 형식 `400` → 호출 제한 `429` → 모델(`503`, 답할 수 없음 `422`) → 사전 검사 `422` → 실행(접속·설정·실행 중 끊김 `503`, 권한·시간·크기·SQL 오류 `422`)

**에러**: `400 VALIDATION_FAILED` · `422 STATS_QUESTION_UNSUPPORTED` (`details.reason`: 모델이 쓴 이유) · `422 STATS_QUERY_REJECTED` (`details.reason`: `LENGTH`·`NOT_SELECT`·`MULTIPLE_OR_COMMENT`·`UNBALANCED`·`UNSUPPORTED_QUOTING`) · `422 STATS_QUERY_FAILED` (`details.reason`: `PERMISSION`·`TIMEOUT`·`TOO_LARGE`·`INVALID`, DB 오류 글은 주지 않음) · `429 RATE_LIMITED` · `503 STATS_ASK_UNAVAILABLE` (`details.reason`: `NOT_CONFIGURED`·`MODEL_FAILED`·`MODEL_TIMEOUT`·`DB_UNAVAILABLE`)

### `POST /admin/users/invite` — 운영자 초대

초대 메일을 보내고 계정을 `INVITED`로 만든다. 이미 있는 이메일이면 `409 EMAIL_ALREADY_EXISTS`.

- 요청 `{ email, name?, role? }`. `role`은 `OPERATOR`(기본)·`ADMIN`. 응답 `201` + 사용자
- 메일 링크 `{프론트}/accept-invite?token=…`, 7일 동안 유효. 발송이 실패해도 `201`이고 관리자가 재초대한다
- 첫 관리자는 서버에서 `admin:invite` 스크립트로 초대한다 (backend/README.md)

### `GET /admin/users` — 사용자 목록

`role`·`status`로 거를 수 있다. 탈퇴 계정은 빼고 최신순. 항목 `{ publicId, email, name, role, status, createdAt }`.

### `POST /admin/users/{userId}/reinvite` — 초대 재발송

`INVITED`일 때만, 아니면 `409 INVALID_STATUS_TRANSITION`. 기존 초대 토큰을 폐기하고 새로 발급해 커밋 후 바로 메일을 보낸다. 응답 `204`.

### `PATCH /admin/users/{userId}` — 역할·상태 변경

| 변경 | 규칙 |
|---|---|
| 역할 변경 | `OPERATOR` ↔ `ADMIN` 사이만. 고객 ↔ 직원 변경은 `409 ROLE_CHANGE_NOT_ALLOWED` |
| 비활성화 | → `DISABLED` |
| 재활성화 | `DISABLED` → `ACTIVE`. 비밀번호가 없는 초대 계정은 `INVITED`로 돌아가 재초대 |

- 바뀌면 `tokenVersion` +1, refresh 토큰과 쓰지 않은 초대·재설정 토큰을 전부 폐기. 예외: 수락 전 `INVITED` 계정의 역할만 바꿀 때는 초대 토큰 유지
- 자기 자신이나 마지막 활성 관리자는 바꿀 수 없다 (`409 LAST_ADMIN`). 확인 전에 활성 관리자 행 전체를 잠가 두 관리자의 동시 변경도 막는다
- 요청 `{ role?, status? }` (하나 이상, `status`는 `ACTIVE`·`DISABLED`). 응답 `200` + 사용자. 지금과 같은 값이면 아무것도 바꾸지 않는다
- `INVITED` 계정을 `ACTIVE`로 바로 바꿀 수 없다 (`409 INVALID_STATUS_TRANSITION`, 초대 수락으로만)

## 10. 기타

| 메서드 | 경로 | 하는 일 | 권한 |
|---|---|---|---|
| GET | `/health` | 헬스체크 (DB, Object Storage, Pub/Sub 연결) | 공개 |

**구현 현황**: 지금은 `db`·`storage`만 검사한다. 응답 `{ status: "ok" | "degraded", checks: { db: "ok" | "error", storage: "ok" | "error" | "not_configured" } }`이고 하나라도 `error`면 `503`. `storage`가 `not_configured`면 저장소 설정 없이 띄운 로컬로 보고 `ok` 취급. Pub/Sub 검사는 형상 분석 연동 때 추가한다.

## 11. 에러 코드

| 코드 | 언제 | `details`·대응 |
|---|---|---|
| `400 VALIDATION_FAILED` | 요청 형식 오류. 품목 번호 99 초과(뺀 품목 포함 발급 순서), 0개 확정, 수량 범위, 비활성 재질 선택, 미래 `occurredAt`, 되돌림 `itemNos`가 그 주문의 품목이 아님, 정책 저장 검증 실패 포함 | 필드별 사유. 품목 오류는 `itemNo`, `POST /quotes`의 `items[]` 오류는 `itemIndex` |
| `400 UNSUPPORTED_FILE_FORMAT` | `MODEL`은 STL·OBJ, `SPEC_DOC`은 PDF·PNG·JPG 외 형식 | |
| `400 MATERIAL_FINISH_INCOMPATIBLE` | 재질에서 허용하지 않는 후공정 | |
| `400 IDEMPOTENCY_KEY_REQUIRED` | 필수인 요청에 키 없음 | |
| `400 PAYMENT_AMOUNT_MISMATCH` | 결제 확인 금액 ≠ 청구 금액(공급가 + 부가세), 재제작 추가 청구 입금액 ≠ 미납액, 환불 완료 금액 ≠ 결제 금액 | |
| `400 TOKEN_INVALID` | 초대·비밀번호 재설정 토큰이 무효·만료·사용됨, 또는 계정 상태가 맞지 않음 | |
| `401 UNAUTHORIZED` | Authorization 헤더 토큰 만료·폐기·무효, 비활성 계정, `tokenVersion` 불일치(refresh 토큰의 발급 시점 버전 포함), refresh 토큰 탈취 감지 | 프론트는 갱신 시도, 실패하면 로그인 화면 |
| `401 REFRESH_TOKEN_ROTATED` | 다른 탭이 방금 refresh 토큰을 교체함 | 한 번 다시 시도 |
| `401 INVALID_CREDENTIALS` | 로그인 실패(계정이 있든 없든 같은 응답), 탈퇴(`DELETE /me`)의 비밀번호 확인 실패 | |
| `401 LOGIN_REQUIRED` | Authorization 헤더 없이(비회원 포함) 회원 전용 API·로그인 필요 행위 요청. 예: 구매, 검토 대상 견적 받기·옵션 변경 | 프론트는 로그인 안내 |
| `401 GUEST_SESSION_REQUIRED` | 로그인도 유효한 비회원 세션도 없이 비회원 가능 API(업로드 URL 발급·견적 API 등) 요청 | `POST /guest-session` 후 다시 요청 |
| `402 PAYMENT_FAILED` | 결제 실패 (실제 PG 연동 때, P2. 미구현) | |
| `403 FORBIDDEN` | 역할 권한 없음, 외부 시스템 허용 범위(`scopes`) 밖, `X-Requested-With` 헤더 없음 ([CSRF](#인증)) | |
| `403 FILE_DOWNLOAD_NOT_ALLOWED` | 고객이 직접 올리지 않은 파일(말로 만든 결과 · 작품 복사본)의 원본을 받으려 함 (`GET /files/{fileId}/download-url`, `purpose=PREVIEW`는 허용, S15P31D110-452) | |
| `403 WRONG_LOGIN_AUDIENCE` | 로그인 창(`X-Auth-Audience`)과 계정 쪽이 다름. 고객 창에 운영자 · 관리자, 관리자 창에 고객. 쿠키를 주지 않는다 | `role` |
| `404 NOT_FOUND` | 리소스 없음. 남의 리소스, 외부 시스템 조회 범위 밖도 항상 `404` | |
| `409 EMAIL_ALREADY_EXISTS` | 이미 가입된 이메일 | |
| `409 ADDRESS_LIMIT_REACHED` | 저장한 배송지가 이미 10개인데 추가 | `limit`. 쓰지 않는 배송지를 지운 뒤 다시 |
| `409 EXHIBIT_NUMBER_TAKEN` | 작품 등록·수정에서 이미 쓰는 작품 번호(숨긴 작품 포함) | |
| `409 GUEST_SESSION_NOT_CLAIMABLE` | 가져오기인데 비회원 쿠키가 없거나 모르는 토큰, 만료·닫힌 세션 | |
| `409 LAST_ADMIN` | 관리자가 자기 자신의 역할·상태를 바꾸려 함(활성 관리자 수는 세지 않고 자기 변경을 막아 1명 이상 남김) | |
| `409 ROLE_CHANGE_NOT_ALLOWED` | 고객 ↔ 직원 역할 변경 | |
| `409 FILE_NOT_READY` | 업로드 완료(`complete`) 전 파일로 품목 추가·사양서 지정·다운로드 URL, 그런 품목 파일이 있는 견적의 미리보기·견적 받기·옵션 변경·구매, 검토 승인·조정 | |
| `409 PREVIEW_UNAVAILABLE` | 고객이 직접 올리지 않은 파일(말로 만든 결과 · 작품 복사본)의 화면용 미리보기 메시가 없고 분석도 끝남 (`GET /files/{fileId}/download-url?purpose=PREVIEW`, 원본으로 넘어가지 않는다, S15P31D110-452) | |
| `409 UPLOAD_NOT_FOUND` | `complete` 때 임시 객체 없음 (PUT이 안 끝남) | 서명 URL이 유효하면 같은 URL로 다시 PUT, 지났으면 새로 업로드 |
| `409 ANALYSIS_IN_PROGRESS` | 분석 진행 중에 재분석 요청 | |
| `409 ANALYSIS_NOT_RETRYABLE` | 재분석 대상이 아닌 상태. 고객: 이미 결과가 있거나 파싱 실패 / 운영자: 업로드가 끝나지 않아 원본 키 없음 | |
| `409 INTERPRET_IN_PROGRESS` | 같은 견적의 AI 해석이 진행 중(20분 안에 시작한 미완료 회차)인데 다시 해석 요청 | 잠시 후 다시 |
| `409 INVALID_STATUS_TRANSITION` | 상태 전이 규칙 위반. 외부 시스템의 뒤로 가는 전이·중간 단계 건너뛰기, 끝난 상태에서 다른 상태로, 취소·반려 주문의 결제 확인, `REVIEWING`이 아닌 주문의 반려 포함 | |
| `409 ORDER_NOT_IN_PRODUCTION` | 제작 단계가 아닌 주문(취소·반려·출고 등)의 출력용 파일 요청 | `orderStatus` |
| `409 MODEL_JOB_IN_PROGRESS` | 진행 중인 자연어 3D 작업이 있는데 새로 접수 (고객당 1건) | 끝나거나 취소한 뒤 다시 |
| `409 MODEL_JOB_FINISHED` | 이미 끝난(`SUCCEEDED`·`FAILED`·`CANCELED`) 자연어 3D 작업 취소 | `status` |
| `409 MODEL_JOB_NOT_SUCCEEDED` | 다 만들지 않았거나 실패·취소한 자연어 3D 작업의 결과 등록·미리보기 요청, 또는 그런 작업을 원본(`sourceJobId`)으로 고치려 함 | `status` |
| `410 MODEL_JOB_RESULT_GONE` | 자연어 3D 작업(또는 원본 작업)의 결과 파일이 저장소에 없거나 저장된 결과에 그 파일이 없음 | 같은 문장으로 다시 만들기 |
| `409 ATTEMPT_STALE` | GPU 워커 내부 API: 보낸 `attemptId`가 현재 점유가 아님(점유 만료로 다른 실행이 가져감, 취소, 대기열로 되돌린 뒤 `fail` 재전송 등) | `status`. 워커는 그 작업을 버림 |
| `409 GPU_OUTPUT_MISSING` | GPU 워커 `complete` 때 NestJS가 정한 결과 키(`baked.glb`·`concept.png`)가 저장소에 없거나 비어 있음 | 업로드 후 같은 `attemptId`로 다시 |
| `409 QUOTE_NOT_EDITABLE` | `DRAFT`가 아닌 견적에 품목 추가·수정·빼기·확정, `IN_REVIEW`·`ACCEPTED` 견적 버리기, 또는 다른 요청이 먼저 확정함 | |
| `409 QUOTE_NOT_READY` | 계산 가능한 분석 결과가 없고 분석 대기·처리 중인 품목이 있는데 견적 받기·옵션 변경·검토 조정(미리보기는 그 품목만 `price: null`), 또는 계산하는 동안 품목이 바뀜 | `itemNos` |
| `409 QUOTE_REVISION_CHANGED` | 구매·옵션 변경의 기준 리비전이 최신이 아님 | 화면 새로고침 |
| `409 REVIEW_CONFIRMATION_REQUIRED` | 견적 받기·옵션 변경 결과가 검토 대상인데 `acceptReview` 없음 | `reviewNotice`·`reviewItemNos`·`reviewReasons` |
| `409 QUOTE_PDF_UNAVAILABLE` | 가격이 확정되지 않은 견적(`DRAFT`·`IN_REVIEW`·`REJECTED`)의 견적서 PDF | `status` |
| `409 QUOTE_PRICE_REQUIRED` | 가격 없는 품목이 있는 리비전을 그대로 승인 (조정 필요) | `itemNos` |
| `409 UNIT_CONVERSION_REQUIRED` | 출력용 mm 파일이 없는 INCH 품목이 있는 견적의 검토 조정(수동 단가 여부와 상관없이 조정 전체를 거절)이나 구매, 출력용 파일 요청 | 재분석 필요 |
| `409 PAYMENT_REQUIRED` | `UNPAID` 주문을 `QUEUED`로, 또는 고객 귀책 재제작 추가 청구 미납 주문을 `PRINTING`으로 | 재제작 미납이면 `reason: REMAKE_CHARGE` |
| `409 PAYMENT_ALREADY_CONFIRMED` | 이미 결제 확인된 주문, 또는 `REMAKE` 입금인데 미납 추가 청구가 없음 | |
| `409 REFUND_NOT_PENDING` | 환불 대기(`REFUND_REQUESTED`)가 아닌 주문에 환불 완료 기록 | |
| `409 MINIMUM_ORDER_NOT_MET` | 견적서 부가세 포함 합계가 그 리비전 정책의 최소 주문 금액(부가세 포함 2만 2천 원) 미만인데 구매 | `total`(공급가), `totalWithVat`, `shortfallKrw`(부가세 포함) |
| `409 QUOTE_NOT_PURCHASABLE` | 내 견적이지만 `QUOTED`가 아니거나 이미 구매됨 | |
| `409 REVIEW_ALREADY_RESOLVED` | 다른 운영자가 먼저 처리한 검토 건 | |
| `409 PROHIBITED_KEYWORD_REJECT_ONLY` | 사유에 `PROHIBITED_KEYWORD`가 있는 검토 건을 승인·조정 (반려만 가능) | |
| `409 ACCOUNT_HAS_ACTIVE_ITEMS` | 끝나지 않은 주문, 환불 대기 주문, 검토 중 견적이 있어 탈퇴 불가 | `reason` |
| `409 IDEMPOTENCY_KEY_REUSED` | 같은 키인데 메서드·경로·본문 중 하나가 다름 | |
| `409 IDEMPOTENCY_KEY_IN_PROGRESS` | 같은 키의 요청이 아직 처리 중 | |
| `409 POLICY_VERSION_CONFLICT` | 정책 수정 중 다른 관리자가 먼저 저장함 | |
| `410 QUOTE_EXPIRED` | 주문 기한이 지난 견적의 미리보기·옵션 변경·구매 | |
| `410 FILE_DELETED` | 원본 파일이 정리돼 없음. 파일 오류 중 가장 먼저 판단 | |
| `413 FILE_TOO_LARGE` | 100MB 초과 | |
| `422 DFM_WARN_NOT_ACKNOWLEDGED` | 동의가 필요한 DFM WARN(`ackRequired`)이 있는 견적서를 `acknowledgeDfmWarnings: true` 없이 구매 | `items: [{ itemNo, ruleCodes }]` |
| `422 FILE_INVALID` | 해석할 수 없는(`INVALID`) STL/OBJ로 품목 추가·미리보기·확정·옵션 변경·구매, 검토 승인·조정 | `itemNo` |
| `429 RATE_LIMITED` | 호출 한도·하루 생성 한도·`DRAFT`·비회원 상한·재분석 횟수 초과. 로그인 실패가 많아 잠시 거부 (그 IP, 또는 이메일 단위 한도 초과 시 신뢰 기기가 아닌 시도) | `reason`으로 구분. `RATE_LIMIT`·`LOGIN_THROTTLED`: 잠시 후 다시 / `GUEST_FILE_LIMIT`·`GUEST_DRAFT_LIMIT`: 로그인 안내 / `DRAFT_LIMIT`·`DAILY_QUOTE_LIMIT`·`REANALYZE_LIMIT` / `QUEUE_FULL`: 자연어 3D GPU 대기열이 가득 참(`queued`), 잠시 후 다시 |
| `500 INTERNAL_ERROR` | 예상하지 못한 서버 오류. 내부 내용은 응답에 담지 않음 | 재시도 |
| `503 STORAGE_UNAVAILABLE` | `complete`의 저장소 호출(HEAD 5초·복사 30초) 시간 초과 또는 저장소 오류(5xx·연결 실패). 업로드·다운로드 URL은 저장소 설정이 없을 때 | 롤백했으므로 `Retry-After` 뒤 같은 요청을 다시 호출 |
| `503 POLICY_UNAVAILABLE` | 활성(`ACTIVE`) 단가 정책이 없거나 정책에 활성 재질이 없어 미리보기·견적 받기·검토 조정을 계산할 수 없음 | 관리자가 정책을 저장한 뒤 다시 |
| `503 AI_POLICY_NOT_CONFIGURED` | AI 해석·견적 생성·품목 추가·품목 옵션 수정·다시 견적에 필요한 설정이 없음(`REVIEW` 설정, `PRICING`의 기본 장비, 활성 재질 중 하나라도 없음) | 관리자가 정책·설정을 저장한 뒤 다시 |
| `503 AI_UNAVAILABLE` | 자연어 3D 해석(`POST /model-jobs/interpret`)에서 모델 연결 실패·시간 초과, 또는 형식 오류가 다시 물어도 남음. 모델 꺼짐(`AI_MVP_ENABLE_MODEL`)·`QWEN_*` 없음·누적 호출 상한(`AI_MVP_MAX_MODEL_CALLS`) 도달도 같은 응답인데, 이때는 `Retry-After` 뒤 다시 보내도 풀리지 않는다(상한은 서버 재시작 전까지) | `Retry-After: 5` 뒤 다시 ([14장](#14-자연어-3d-작업)) |

## 12. 내부 계약

### 12.1 형상 분석 — NestJS ↔ Pub/Sub ↔ Python 워커

- **미정**: 토픽·구독 이름과 권한은 인프라 담당과 정한다. NestJS 발행기는 `PUBSUB_TOPIC_ID`·`PUBSUB_ENDPOINT`·`PUBSUB_ACCESS_KEY`·`PUBSUB_SECRET_KEY`(그 토픽 발행 권한)로 KakaoCloud Pub/Sub v2 `POST /v2/topics/{토픽 ID}/publish`를 부른다. 토픽 ID가 없으면 발행기를 켜지 않는다
- Python 워커는 **측정과 출력용 파일 생성만** 한다. DFM 판정·단가 계산·임베딩은 NestJS(TypeScript)에서 한다
- 워커는 별도 VM에서 실행하고 외부로 열린 HTTP 주소가 없다 (Pull만 사용)
- Python 실행 골격은 BE160, NestJS 발행기·감시기·완료 후처리는 BE155, 실제 측정 함수·파생 파일 생성·정확도 검증은 AI112가 담당한다. 실행·환경·함수 연결 방법은 [워커 안내](../backend/worker/README.md)를 따른다. GPU Qwen HTTP 호출은 12.2의 별도 경로다.

**분석 요청 메시지** (NestJS 발행기 → Pub/Sub)

```json
{
  "jobId": "0192f3a1-...",
  "fileId": "0192f39e-...",
  "storageKey": "files/7c1d4e2a9b3f41c8.stl",
  "unit": "MM",
  "analyzerVersion": "0.2.6",
  "settings": { "repair": true, "wallPercentile": 1, "overhangAngleDeg": 45 },
  "settingsHash": "a1b2c3"
}
```

- **`settings.displayPreview`** (S15P31D110-452): 고객이 직접 올리지 않은 파일(`upload_key`가 `uploads/`가 아닌 말로 만든 결과·시연 원본·작품 복사본)만 `true`로 넣는다. 그 밖에는 키 자체가 없어 요청·`settingsHash`가 예전과 같다. `true`면 원본 크기와 상관없이 화면용 미리보기 메시(`PREVIEW_FACES` 2만 면)를 만들고, 없으면 `PREVIEW_ARTIFACT_REQUIRED`로 실패한다. 작품 견적 복사본·작품 기부 견적용 복사본(`upload_key`가 `exhibits/`·`exhibit-estimate:`)은 `displayPreviewFaces: 100000`도 넣어 10만 면으로 만든다(촉각 부조의 결을 남기려고, 2026-11-25 팀장 결정). `displayPreviewFaces`는 `displayPreview`와 함께만, 1,000~200,000 정수만 받는다. 설정이 달라 `analysis_key`도 달라지므로 미리보기 없는 결과를 재사용하지 않는다. 값은 BE `analysisRequested`가 파일 행에서 정하고, 감시기 재발행은 저장된 payload를 그대로 쓴다.
- **배포 순서**: AI·워커(`AI/mesh_measurement`의 선택 키 받기)를 먼저, BE(`displayPreview`를 보냄)를 나중에 배포한다. 옛 워커는 모르는 키를 `Unsupported analyzer settings`로 거절하고 분석 시도는 1번뿐이라, BE가 먼저 뜨면 그 사이 요청은 실패로 끝난다. 배포 하위 파이프라인은 앱 배포가 끝난 뒤에만 워커 배포(수동)를 돌리므로(`infra/scripts/create-rollout.py`, `infra/WORKER.md`), 두 변경을 한 MR로 내보내면 늘 BE가 먼저 뜬다 → AI·워커 변경은 별도 MR로 먼저 머지하고 워커 배포(교체)까지 끝낸 뒤 BE MR을 머지한다. 새 워커는 키 없는 옛 요청도 그대로 받는다. 그래도 사이에 실패한 파일은 아래 SQL에 잡히므로 워커 배포 뒤 함께 다시 분석한다.
- **이미 있는 파일**: 배포 전에 분석한 말로 만든 결과·작품 복사본·시연 원본에는 화면용 미리보기가 없어, 다시 분석하기 전까지 고객 뷰어는 `409 PREVIEW_UNAVAILABLE`, 공개 작품은 `modelUrl: null`이다. 배포 뒤 아래로 대상을 찾아 운영자 다시 분석(`POST /admin/files/{fileId}/reanalyze`, 시연 원본은 마스터 모드 화면의 다시 분석)을 부른다. 작품은 운영 화면에서 작품을 다시 저장해도 된다: 작품 분석용 파일의 성공 결과 설정 해시가 지금 보낼 설정과 다르면 다시 분석한다(면 수를 바꿀 때도 같다). 기본 조건이 없던 작품은 지금까지 작품 분석용 파일(`exhibit-estimate:`) 자체가 없어 아래 SQL에 잡히지 않으므로, 배포 뒤 한 번 저장해야 3D가 나온다. 이미 끝난 말로 만들기 작업의 `preview.glb`는 다시 만들지 않는다(출력 형상 그대로 남음).

```sql
-- 고객이 직접 올리지 않은 MODEL 파일 중 화면용 미리보기가 있는 성공 분석이 없는 것
SELECT f.public_id, f.upload_key
  FROM uploaded_files f
 WHERE f.kind = 'MODEL' AND f.deleted_at IS NULL AND f.storage_key IS NOT NULL
   AND f.upload_key NOT LIKE 'uploads/%'
   AND NOT EXISTS (
     SELECT 1 FROM analysis_jobs j JOIN mesh_analyses m ON m.id = j.mesh_analysis_id
      WHERE j.file_id = f.id AND j.status = 'SUCCEEDED' AND m.preview_storage_key IS NOT NULL);
```

**워커 처리 순서** — DB가 작업 상태의 기준이고 메시지는 깨우는 신호일 뿐이다. SQL은 [ERD 설계서](./erd.md) 3 파일·분석.

1. Pull로 받은 뒤 메시지의 `analyzerVersion`이 워커 버전과 다르면 점유도 ACK도 하지 않고 예외로 끝내며, 워커는 5초 뒤 다시 Pull한다(그 작업의 기한은 감시기가 처리). 같으면 **작업 점유를 한 문장으로 시도**한다. 대상은 재시도 대기 시간이 지난 `QUEUED`(첫 시도는 첫 대기 기한 안) 또는 점유가 만료된 `RUNNING`(시도 한도·작업 전체 기한 안)이고, 파일이 삭제되지 않았고 `storage_key`·`unit`·`analyzer_version`과 outbox `ANALYSIS_REQUESTED`의 payload가 메시지와 같아야 한다. `RUNNING`, 새 `attempt_id`, `attempt_started_at`, `attempt_deadline_at`(시작 + 15분, 전체 기한 이하), `lease_until`(실제 시각 + 3분, 전체 기한 이하), `attempts + 1`을 설정하고 결과로 `attempt_id`·남은 시간(시도 기한까지)·파일 형식·크기를 받는다
2. 점유 실패(이미 끝남, 다른 실행이 유효하게 점유 중, 재시도 대기 전, 한도·기한 초과)면 처리하지 않고 ACK
3. 점유 문장이 **커밋된 뒤 ACK**한다 (Pub/Sub ACK 기한 연장에 기대지 않음). 분석은 DB 트랜잭션 밖 별도 프로세스로 실행하고, 점유가 유효하고 시도 기한 안일 때만 1분마다 `lease_until`을 연장한다. 연장이 0행이거나 시도 기한이 되면 분석 프로세스를 강제 종료하고 아무것도 쓰지 않는다. 시도 기한은 점유 결과의 남은 시간을 워커의 단조 시계로 잰다
4. **불변 키**에서 파일을 읽으며 sha256 계산. 같은 `analysis_key`의 성공 결과가 있으면 측정 없이 연결, 없으면 측정. 측정 마감 시각은 min(시도 기한 − 업로드·저장 여유 60초, 시작 + 240초)이고(마감 + 30초에 강제 종료, `MODEL_TOO_COMPLEX`), 측정 함수를 부르기 직전에 잰 남은 초를 `remaining_seconds`로 넘긴다(그 인자를 선언한 함수만. 자식 프로세스 시작 시간이 빠짐). 이 값이 60초보다 적으면(자식을 띄우기 전과 측정 함수 호출 직전에 확인) 측정하지 않고 일시 오류 `ANALYSIS_TIME_EXHAUSTED`로 끝낸다 → 짧은 시간에 잰 미측정 결과가 성공으로 저장돼 같은 파일에 재사용되지 않게 (S15P31D110-221)
5. 출력용 파일 저장: 입력 단위가 `INCH`이거나 수리했으면 **mm 기준 출력용 파일**, 원본이 10MiB를 넘거나 `settings.displayPreview`면 **간략화한 미리보기 메시**(2만 면 이하, `displayPreviewFaces`가 있으면 그 수 이하). 경로는 `analyses/{analysisKey}/{attemptId}/`(시도마다 다름)이고 결과 저장 때 그 키를 `outputStorageKey`·`previewStorageKey`로 기록. DB 커밋에 실패한 시도의 객체는 고아 객체 정리 대상
6. **모든 쓰기는 짧은 한 트랜잭션**으로, 조건 `status = RUNNING AND attempt_id = 내 것 AND lease_until > 실제 시각 AND 실제 시각 < attempt_deadline_at`을 건다 (실제 시각 = `clock_timestamp()`). 갱신이 0행이면 트랜잭션 전체를 버린다

   | 결과 | 쓰는 내용 |
   |---|---|
   | 성공 | `mesh_analyses` 저장 + `SUCCEEDED` + 파일이 `INVALID`였으면 `UPLOADED`로 복구 + `pg_notify('analysis_events', jobId)` |
   | 일시 오류 | `QUEUED` + `next_attempt_at` + `last_error` |
   | 시도 한도 초과 | `FAILED`(`WORKER_ERROR`) + `pg_notify` |
   | 파일 결함 | `FAILED`(`PARSE_ERROR`) + 그 파일에 성공 결과가 한 번도 없으면 파일 `INVALID` + `pg_notify` |

7. 재발행·기한 초과 처리는 NestJS 감시기가 한다. 재발행 때 `last_published_at`을 같은 문장에서 갱신해 중복 발행을 막는다. 워커는 outbox에 쓰지 않는다

**감시기 기한 처리** (상세는 [ERD 설계서](./erd.md) 3 파일·분석)

| 대상 | 처리 |
|---|---|
| 작업 전체 기한(기본 90분)이 지난 `QUEUED`·점유 만료 `RUNNING` | `FAILED`. 시도한 적 없으면 `QUEUE_TIMEOUT`, 있으면 `WORKER_ERROR`. 워커가 점유한 채 죽고 VM이 계속 내려가 있어도 반드시 끝남 |
| 한 번도 시도하지 않은 `QUEUED`가 30분 지남 | `QUEUE_TIMEOUT`. 재시도 대기 중인 작업은 이 조건으로 끝내지 않음 |
| 점유 만료 `RUNNING` | 시도 한도가 남았으면 재발행, 다 썼으면 `WORKER_ERROR` |

**완료 알림과 화면 갱신**
- 모든 API 인스턴스가 `LISTEN analysis_events`로 받는다. 후처리는 `post_process_started_at`을 조건부로 찍는 데 **이긴 한 인스턴스만** 한다: 임베딩 생성, 그 파일을 쓰는 견적마다 `pg_notify('quote_events', quoteNo)`, 다 끝나면 `post_process_completed_at` 기록
- 각 API 인스턴스는 `quote_events`를 받아 **자기에게 연결된 SSE에만** `QUOTE_UPDATED`를 보낸다
- `NOTIFY`는 커밋된 뒤에만 전달되지만 **저장되지 않는 신호**라 그 순간 LISTEN 중인 인스턴스가 없으면 사라진다. 그래서 프론트는 분석 중 3초 간격으로 다시 조회하고, 후처리를 끝내지 못한 작업(`post_process_completed_at` 없음)은 감시기가 다시 처리한다 ([ERD 설계서](./erd.md) 3 파일·분석의 감시기 5)
- 별도 완료 토픽이 없으므로 인프라는 **환경별 분석 요청 토픽·구독 1개**만 둔다

**측정 결과** (워커가 DB에 저장하는 값)

```json
{
  "analyzerVersion": "0.2.6",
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
  "wallLocalMinMm": 0.8,
  "minFeatureMm": 0.8,
  "measurementStatus": {
    "schemaVersion": 2,
    "minFeatureMm": {
      "state": "MEASURED",
      "method": "example-protrusion-method",
      "reasonCode": null,
      "evidence": null
    },
    "wallLocalMinMm": {
      "state": "PROBED",
      "method": "example-opposing-wall-method",
      "reasonCode": null,
      "witness": { "sourceFaceId": 12, "hitFaceIds": [34], "pointMm": [0, 0, 1], "direction": [0, 0, -1], "hitPointMm": [0, 0, 0.8] },
      "excludedObservation": null
    }
  },
  "hasEnclosedCavity": false,
  "previewStorageKey": null,
  "features": { "...": "RAG용 특징값 (AI 담당과 협의)" }
}
```

**`orientations`**: 축 정렬 6방향을 모두 넣는다 (위 예시는 일부). 리비전의 출력 방향으로 옮기는 규칙 (바닥 평면 안의 회전은 같은 방향으로 봄):

| 원래 위를 향한 축 | 측정 코드 | 출력 방향 |
|---|---|---|
| Z (위·아래) | `ORIGINAL`·`ROT_X_180` 등 | `ORIGINAL` |
| Y | `ROT_X_90`·`ROT_X_270` | `Y_UP` |
| X | `ROT_Y_90`·`ROT_Y_270` | `X_UP` |

- 6방향은 **후보 방향**이고 모든 회전을 검사한 것이 아니다. 6방향 모두 안 들어가도 "출력 불가"로 단정하지 않고 `BUILD_VOLUME = FAIL` → 검토 큐
- 회전해야 들어가면 WARN + 회전 권고. 출력시간은 회전 후 Z로 계산한다

**축 정렬 bbox 전달 규칙 (DFM 연동)**
- 원본 bbox를 mm로 정규화한 뒤, 회전 bbox는 원본의 세 값을 **순서만 바꿔서** 전달한다. 메시를 실수 회전 행렬로 다시 돌려 bbox를 재측정하지 않는다. 예를 들어 원본 `(40, 20, 30)`이면 `ROT_X_90`은 `(40, 30, 20)`이며 `30.000000000000004`로 보내지 않는다.
- `ORIGINAL`·`ROT_X_180`은 `(x,y,z)`, `ROT_X_90`·`ROT_X_270`은 `(x,z,y)`, `ROT_Y_90`·`ROT_Y_270`은 `(z,y,x)`를 기준으로 한다. 바닥 평면의 x/y 교환은 동등하게 보되 `ORIGINAL` 후보는 원본 bbox와 축별로 일치해야 한다.
- 방향별 오버행은 해당 실제 방향을 기준으로 측정한다. 원본 `overhangRatio`와 `orientations[ORIGINAL].overhangRatio`는 같은 값이어야 한다. bbox·오버행 등의 DFM 측정 열은 자릿수 제한 없는 PostgreSQL `numeric`으로 저장하며 저장 전에 임의로 반올림하지 않는다.
- 원본 또는 회전 bbox가 맞지 않으면 DFM은 `incompleteMeasurements`에 불일치 사유를 남기고 `ANALYSIS_FAILED` 검토 근거를 반환한다. 회전 치수 불일치를 500 예외로 전파하거나 허용 오차로 통과시키지 않는다.

**방향 선택·비용 적용 규칙 (이번 DFM 연동 MR의 구현 규칙)**
- 원본이 적합하면 원본을 사용한다. 아니면 적합 후보 중 Z가 낮은 방향을 선택하고, 동률이면 `ORIGINAL → X_UP → Y_UP`, 같은 축에서는 측정 코드 `ORIGINAL → ROT_X_180 → ROT_X_90 → ROT_X_270 → ROT_Y_90 → ROT_Y_270` 순서로 결정한다. 오버행이 더 작다는 이유로 동률 방향을 바꾸지 않는다.
- 선택한 실제 방향의 오버행 비율을 DFM `OVERHANG`과 서포트 제거비에 동일하게 적용한다. 원본 방향의 DB 열은 그대로 보존한다. 상세 계산은 [계산 공식 2장 8번](./pricing-formula.md#2-계산-순서)을 따른다.
- 기존 계산 엔진의 `orientations` 없는 호출만 원본 오버행으로 계산하는 호환 동작을 유지한다. 새 DFM 판정 경로에서는 6방향 측정 누락을 미완료로 처리하며 원본 값으로 자동 대체하지 않는다.

**측정값 정의**
- `overhangRatio`: 하향 45° 초과 면적 / 전체 표면적 (바닥면 제외)
- `wallThicknessP01Mm`: 벽 두께 분포의 하위 1% 값. 실제 최솟값이 아니다
- P01이 null이고 v2 `wallLocalMinMm` 상태가 `FAILED`·`NUMERIC_RANGE_UNSUPPORTED`이면 공통 정밀도 한계로 저장·재사용한다. 크기·부피·표면적은 표시하며 DFM은 P01·국소 벽 미측정으로 `ANALYSIS_FAILED` 검토에 연결한다. 다른 필수 측정과 상태 형식 검증은 적용한다 (4차 QA 6).
- 수리에 실패하면 `repairStatus: FAILED`, `volumeMm3: null` → 계산하지 않고 검토 (`MESH_ERROR = FAIL`)

**DFM 측정 상태 v1 — BE 소비 계약 (DFM-05, 2026-10-26)**

`measurementStatus`는 워커가 `mesh_analyses.measurement_status`에 저장하는 별도 JSONB다. 공개 HTTP 요청 필드가 아니다. v1은 `schemaVersion: 1`과 `minFeatureMm` 상태 객체만 정의하며, 기존 수치 열·RAG `features`·DFM 판정 결과는 유지한다. 위 `method`는 형식 예시이며 실제 알고리즘의 승인 기록이 아니다. 110·112 구현은 이 계약에 맞춰 연결하고 실제 측정 정확도 검증은 별도로 수행한다.

모든 상태 객체는 `state`, `method`, `reasonCode`, `evidence` 키가 필요하다. 생략·미지원 버전·미등록 상태·정의되지 않은 키는 `INVALID_STATUS_JSON`으로 미완료 처리하며 기존 수치 호환 경로로 우회하지 않는다.

| 상태 | 기존 `min_feature_mm` | `method` | `reasonCode` | `evidence` | 소비 |
| --- | --- | --- | --- | --- | --- |
| `MEASURED` | 유한한 양수 mm | 필수 | null | null | 기존 0.3mm 기본 정책과 비교. 분석기 0.2.6부터 모든 면 광선 두께·핀 폭·검출기 관측 중 최솟값(S15P31D110-441) |
| `NONE_DETECTED` | null | 필수 | null | 아래 근거 필수 | 검증 성공 시 MIN_FEATURE만 PASS |
| `FAILED` | null | 식별자 또는 null | 필수 | null | 워커는 `SUCCEEDED`로 저장(재시도 안 함). 미완료·자동 견적 금지 |
| `NOT_RUN` | null | 식별자 또는 null | 필수 | null | 워커는 `SUCCEEDED`로 저장(재시도 안 함). MIN_FEATURE **WARN**(측정값 null)으로 판정 완료 — 0.3mm 미만도 WARN뿐이므로 (DFM-10). 문구·주문 동의는 아래 핀 분리 요약으로 나눈다(DFM-11) |

- `method`·`profileId`는 공백을 정리한 1~128자 식별자다. `reasonCode`는 대문자로 시작하는 대문자·숫자·밑줄 1~64자로 제한하고 줄바꿈·오류 원문을 허용하지 않는다.
- 부재 `evidence`의 정확한 키는 `{ profileId, inspectionCompleted, scopeSupported, detectedCount }`다. 완료·지원 여부가 모두 true이고 검출 개수가 정수 0이어야 한다.
- 위 값만으로는 부재를 인정하지 않는다. BE 승인 목록(`verifiedFeatureProfiles`)의 `profileId`·`method`와 분석 행의 `analyzerVersion`·`settingsHash`가 모두 일치하고, 검토 근거 `validationRef`가 있어야 한다. 이 목록은 워커 JSON에서 받지 않는다. 승인 목록은 `backend/src/dfm/verified-feature-profiles.ts` 코드 상수이고 지금은 비어 있으며(결정 DFM-09) AI 110의 지원 범위·완료/실패 조건·돌출부/부재/손상/경계 시험을 검토한 뒤 등록한다. 프로파일 식별자·방법은 1~128자, 분석기 버전은 1~32자, 설정 해시는 1~64자, 검토 근거는 공백 정리 후 1~512자다.
- 신규 `MEASURED`의 0·음수·비유한 값·null은 `INVALID_MEASURED_VALUE`다. 나머지 상태에 잔여 수치가 있으면 0도 포함해 `STATE_VALUE_CONFLICT`로 보류한다. 수치를 0으로 덮어쓰거나 부재로 바꾸지 않는다.
- 상태 없는 기존 행(SQL NULL 또는 이전 호출의 필드 누락)은 기존 수치 판정을 유지한다(0mm → WARN 포함). 기존 `min_feature_mm=null`은 미완료이며 부재로 일괄 보정하지 않는다.
- 부재 PASS도 다른 규칙의 FAIL·필수 측정 누락을 덮어쓰지 않는다. 미완료면 `canCalculate=false`(완전한 결과 우선 선택·출력 이력 검색·임베딩에 쓰지 않음), `autoQuoteAllowed=false`, `ANALYSIS_FAILED` 근거를 반환하고, 확인한 FAIL은 `DFM_FAIL`과 함께 보존한다. `geometry`는 형상·출력 파일·방향이 온전하고 빠진 것이 제작 검사 측정(P01·미세 피처·내부 빈 공간·측정 상태, 닫힌 다양체의 자기 교차 미확인)뿐이면 채워 가격을 먼저 계산한다(2026-11-17).
- 내부 판정 결과의 `measurementIssues`는 `{ field: 'minFeatureMm' | 'wallLocalMinMm', code, reasonCode }[]`다 (`wallLocalMinMm`은 아래 v2). 코드: `INVALID_STATUS_JSON`, `INVALID_MEASURED_VALUE`, `STATE_VALUE_CONFLICT`, `MEASUREMENT_FAILED`, `MEASUREMENT_NOT_RUN`(국소 벽 두께만. 미세 피처 `NOT_RUN`은 미완료가 아니라 여기 없다), `ABSENCE_EVIDENCE_INCOMPLETE`, `UNAPPROVED_ABSENCE_PROFILE`. 검증 실패는 500 예외로 전파하지 않고 미완료 근거로 반환한다. 원본 근거는 DB 행에 보존한다.
- `evaluateDfm(policy, input, options?)`, `evaluateMeshAnalysis(policy, item, row, options?)`는 `options.verifiedFeatureProfiles`를 주지 않으면 위 승인 목록을 쓴다 → 견적 미리보기·확정·운영자 조정이 모두 같은 목록으로 판정한다. 등록은 그 파일을 바꾸는 MR 리뷰로 한다: `profileId`·`method`는 `-provisional` 없이 고정, `analyzerVersion`·`settingsHash`는 BE 요청 값(`analysis-request.ts`)을 문자열 그대로(AI 내부 버전·해시 금지), `validationRef`에 AI 검증 근거. 통합 버전·설정이 바뀌면 시험이 실패해 다시 승인한다. 시험용 프로파일을 운영에 등록하지 않는다.
- 견적 소비 경계는 DFM-06으로 확정했다. 156은 가장 최근의 **완전한 기존 결과**를 선택하며, 새 부분 결과를 계산·임베딩에 사용하지 않는다. 완전한 결과가 없으면 분석 중에는 대기하고, 최종 종료 후 `finalize`에서 `IN_REVIEW`·검토 건·사유·대상 품목을 원자적으로 저장한다. 완료 후처리·자동 호출은 112·155에서 별도 검증한다. 정의서 7·11장의 실패 검토 요구는 유지한다.
- **워커 성공 저장 경계(2026-10-27 BE 담당 결정)**: 신규 워커는 완전한 최종 측정 결과와 명시적인 수리 실패 근거만 `SUCCEEDED`로 저장한다. 기본 측정만 완료된 결과·필수 측정 실패/미실행/누락은 부분 성공으로 저장하지 않고 `FAILED/WORKER_ERROR`로 종료한다(분석 작업은 1번만 시도, 2026-11-17). 0·false·부재로 대신하지 않는다. 기존 부분 행은 수정하지 않고 DFM-06의 선택 규칙을 유지한다. `NONE_DETECTED`의 근거 저장과 BE 승인 프로파일에 따른 PASS 여부는 분리한다. 예외: 미세 피처 `minFeatureMm`과 v2 국소 벽 두께의 `NOT_RUN`·`FAILED`는 형식이 맞으면 재시도 없이 `SUCCEEDED`로 저장한다 (재시도해도 같은 결과이고 다른 측정값·RAG 특징값을 버리게 되므로. S15P31D110-219, MR !121 110 BE 협의안 6번). 판정은 위 표대로(미세 피처 `NOT_RUN`은 MIN_FEATURE WARN, 그 밖은 미완료 → `ANALYSIS_FAILED` 검토)이고, 분석 조회 `computable`은 true다. 형식 오류(`INVALID_MEASUREMENT_STATUS`)·프로세스 예외·외부 기한 초과는 재시도한다. 112는 110 결과의 최상위 `quoteReady: false`·관측 JSON을 옮기지 않고 `minFeatureMm` 상태 객체만 넣는다.

**핀 분리 요약 — 미측정 미세 피처의 문구·동의 (S15P31D110-331, 2026-11-11)**

워커는 분석 결과의 `analysisDiagnostics.pinSplit` 중 세 값만 `mesh_analyses.pin_split`에 저장한다. 뜻과 한계는 [AI 318](./ai/318-pinsplit-contract.md)이 정한다. 진단값이라 모양이 다르면(문자열·null이 아닌 상태, 양수가 아닌 굵기) 분석을 실패시키지 않고 null로 저장한다. 처음 보는 상태 이름은 그대로 저장하고 BE가 해석한다.

```json
{ "state": "APPLIED", "p01State": "APPLIED", "minimumPinWidthMm": 0.145 }
```

`minFeatureMm`이 `NOT_RUN`일 때만 쓴다. 판정은 모두 MIN_FEATURE WARN(측정값 null)이고 품목 `dfmVerdict`도 그대로다. 분석기 0.2.6부터 `NOT_RUN`은 국소 벽 미완료·핀 굵기 미확정·검출기 미완료일 때만 남고, 핀 폭이 있으면 `MEASURED`(값 = 핀 폭 이하)로 와서 일반 MIN_FEATURE 규칙(0.3mm 미만 WARN, 동의 필요)으로 판정한다.

| `state` · `p01State` | 문구 | `ackRequired` |
| --- | --- | --- |
| 둘 다 `NOT_NEEDED`·`NO_PIN`·`ABANDONED`·`NOT_APPLIED` | 가는 부분은 벽 두께 검사에서 함께 확인했다는 안내(핀을 벽 값에서 빼지 않았으므로) | `false` |
| 하나라도 `APPLIED`, 굵기 < 정책 `min_feature_warn_mm` | "약 N mm 이하로 가는 부분이 있어요"(0.1mm 올림) | `true` |
| 하나라도 `APPLIED`, 굵기 null·기준 이상 | "가는 핀이 있어요. 굵기를 다 재지 못해 확인이 필요해요." | `true` |
| 값 없음(저장 전 분석)·null·처음 보는 값 | DFM-10 미측정 문구 그대로 | `true` |

- 핀 분리 문구는 AI 설명으로 바꾸지 않는다(그 항목만 AI에 보내지 않음)
- 저장 전에 분석한 파일(`pin_split` null)을 같은 분석기 버전으로 다시 처리하면 워커가 분석을 한 번 더 돌려 그 칸만 채운다. 벽 두께 P01·국소 최솟값·미세 피처 값·측정 상태가 저장 값과 모두 같을 때만 채우고(핀 분리는 기한 때문에 결과가 달라질 수 있음), 다르거나 실패하면 null로 두고 그대로 재사용한다(지금처럼 동의). 다른 측정값은 바꾸지 않는다. 이미 낸 견적은 바뀌지 않고, 새 견적·리비전부터 반영된다

**DFM 측정 상태 v2 — 국소 벽 두께 (S15P31D110-208, 2026-10-30)**

v2는 v1의 `minFeatureMm`에 국소 벽 두께 `wallLocalMinMm` 상태를 더한다. 합의 근거는 [108 BE 회신](./ai/108-BE-reply-20261030.md)·[AI 보완 회신](./ai/108-BE-second-response-20261030.md)이다. 측정 결과 최상위에는 수치 `wallLocalMinMm`(인정 국소 최솟값, mm)을 넣고, 워커가 `mesh_analyses.wall_local_min_mm`에 저장한다. 워커와 BE는 v1·v2를 모두 받는다. 분석기 0.2.4부터 v2로 출력한다(BE를 먼저 배포한 뒤 112가 바꿈, 끝난 일). 112는 AI `wall_contract.wall_local_fields`의 `wall_local_min_mm`을 최상위 `wallLocalMinMm`에 넣는다.

```json
{
  "wallLocalMinMm": 0.8,
  "measurementStatus": {
    "schemaVersion": 2,
    "minFeatureMm": { "state": "MEASURED", "method": "example-protrusion-method", "reasonCode": null, "evidence": null },
    "wallLocalMinMm": {
      "state": "PROBED",
      "method": "example-opposing-wall-method",
      "reasonCode": null,
      "witness": { "sourceFaceId": 12, "hitFaceIds": [34], "pointMm": [0, 0, 1], "direction": [0, 0, -1], "hitPointMm": [0, 0, 0.8] },
      "excludedObservation": null
    }
  }
}
```

위 수치·면 번호는 형식 예시이며 실제 측정값이 아니다.

| 상태 | 최상위 `wallLocalMinMm` | `method` | `reasonCode` | `witness` | 워커 저장 | BE 판정 |
| --- | --- | --- | --- | --- | --- | --- |
| `PROBED` | 유한한 양수 mm | 필수 | null | 필수 | `SUCCEEDED` | `MIN_WALL` = `min(P01, 이 값)` |
| `NOT_RUN`·`FAILED` | null | 식별자 또는 null | 필수 | null | `SUCCEEDED` (재시도 안 함) | 미완료 → `ANALYSIS_FAILED`. P01이 FAIL이면 `DFM_FAIL`도 |

- `excludedObservation` 키는 필수이고 값만 null을 허용한다. 객체면 `{ minimumMm, reasonCode, witness }` 세 키가 모두 필요하다
  - `minimumMm`은 유한한 양수 mm이다
  - `reasonCode`는 `NON_OPPOSING_NORMAL`만 받는다
  - `NOT_RUN`·`FAILED`에서도 저장하지만 판정에는 쓰지 않는다
- `witness`의 키는 다음 다섯 개뿐이다. 면 번호는 선택한 정규화·수리 메시 기준이다
  - `sourceFaceId`: 0 이상 정수
  - `hitFaceIds`: 0 이상 정수 1개 이상, 상한 없음
  - `pointMm`·`direction`·`hitPointMm`: 유한한 숫자 3개
  - 정의되지 않은 키(`normalDotRange` 등)와 NaN·Infinity는 거절한다
- `reasonCode` 형식은 v1과 같다. `FLOAT32_GEOMETRY_COLLAPSE`처럼 숫자를 넣어도 된다. 모르는 코드도 안전이나 PASS로 해석하지 않는다
- 워커는 형식이 틀리면 `INVALID_MEASUREMENT_STATUS`(최상위 수치 키가 없으면 `INCOMPLETE_MEASUREMENTS`)로 기존 재시도 경로를 탄다. v1 결과에 국소 수치가 있어도 거절한다
- BE는 상태와 `wall_local_min_mm`이 맞지 않으면 미완료로 처리하고 `measurementIssues`에 `{ field: 'wallLocalMinMm', code }`를 남긴다
  - PROBED인데 값이 없거나 0 이하: `INVALID_MEASURED_VALUE`
  - 미측정인데 값이 있음, 또는 v1·상태 없는 행에 값이 있음: `STATE_VALUE_CONFLICT`
  - 미측정 사유: `MEASUREMENT_NOT_RUN`·`MEASUREMENT_FAILED` + `reasonCode`
  - 상태 JSON 자체가 틀리면 v1과 같이 `minFeatureMm` 쪽 `INVALID_STATUS_JSON` 하나로 알린다
- 인정값 판정이 PASS인데 제외 관측의 최솟값을 넣어 다시 판정한 결과가 더 나쁘면 `MIN_WALL`을 동의 없는 안내로 바꾼다: `verdict: WARN`, `ackRequired: false`, 측정값·기준은 인정값 판정 그대로, 문구 '벽 두께는 선택한 재질 기준을 충족해요. 다만 뾰족한 끝이나 접힌 모서리처럼 가는 곳은 출력할 때 조금 둥글게 나올 수 있어요.'(AI 설명으로 바꾸지 않음). 검토 사유는 붙이지 않고 자동 견적한다(2026-11-20, [AI 문서](./ai/min-wall-excluded-notice.md)). 인정값이 이미 WARN·FAIL이거나 다시 판정해도 같으면 그대로 둔다
  - 2026-11-20 전에는 검토 사유 `MIN_WALL_UNCERTAIN`(`autoQuoteAllowed=false`)을 붙였다. 실측에서 이런 곳이 모두 몸통 겉면의 주름·모서리·뾰족한 끝(얇은 영역 폭 0.2mm 안팎)이라 운영자 검토가 거짓 경보였다
- **옛 결과 대체 금지**: 견적과 파일 분석 응답은 BE의 현재 요청 분석기 버전(`ANALYZER_VERSION`)의 결과만 쓴다. 112가 v2로 바꿀 때 분석기 버전을 올리면 v1 결과는 완전해도 쓰지 않는다. 고객은 `reanalyze`로 다시 분석할 수 있다 ([ERD 3.6·3.12](./erd.md))

### 12.2 AI 모듈

- 아래는 처음 제안한 계약을 지금 코드에 맞춘 것이다. 구현하지 않은 부분은 그 자리에 **미구현**으로 적는다
- AI 기능은 백엔드 저장소 안의 NestJS 모듈(TypeScript)로 두고 AI 담당이 소유한다. 필수 스택이 TypeScript이고, Python은 3D 메시 연산 모듈(trimesh)에만 허용되기 때문이다
- 모델: 기본은 오리누 GPU 서버의 Qwen 계열 LLM·VLM (OpenAI 호환 API). SSAFY GMS 등 외부 API는 비교 기준선·백업 용도로만 쓴다(백업 경로는 미구현. 코드는 `QWEN_*` 내부 서버만 부른다)
- 평가: 요청문 테스트셋 30건 이상으로 필드 단위 정확도 90% 이상. 테스트셋·방법·결과는 AI 담당 문서에 둔다

**외부 API를 백업으로 쓸 때** (**미구현**, 계획): **마스킹한 글만** 보낸다. 사양서 파일(PDF·이미지)과 그 서명 URL은 외부로 보내지 않는다. 그래서 내부 서버 장애 중에는 글만 외부로 해석하고 사양서는 미확인으로 남긴다 (로그의 `input_file_id`는 null → 견적 받기 때 "사양서 미확인"으로 검토). 백업이 글 해석에 성공하면 정상 회차, 백업도 실패하면 실패 회차로 센다. 고객 안내: "사양서는 지금 확인할 수 없어 운영자가 검토합니다. 요청을 글로 적거나 옵션을 직접 입력할 수 있어요"

```ts
interface AiService {
  // F1-03, F1-04: 요청문·사양서 → 주문 폼 제안
  parseOrderRequest(input: {
    text?: string;
    specPages?: { page: number; text: string }[]; // 사양서 쪽별 전사(개인정보를 가린 글). 쪽 이미지는 앞의 전사(SPEC_READ)에서만 내부 AI 서버로 보낸다
    today: string; // 날짜 해석 기준일 (KST, YYYY-MM-DD). "다음 주 금요일" 같은 상대 날짜는 이 날 기준
    items: {
      itemNo: number;
      fileName: string;
      bboxMm?: { x: number; y: number; z: number }; // 분석 전이면 없음
      current: { materialCode?: string; quantity?: number; finishCodes: string[]; layerHeightMm?: number }; // 지금 저장된 옵션 (고객이 고친 값 포함)
    }[];
    history: { round: number; questions: string[]; answer: string }[]; // 이전 회차의 질문과 고객 답변 (되물음 답변 해석용)
    materials: { code: string; name: string; layerHeightsMm: number[] }[]; // 재질마다 고를 수 있는 레이어 두께 (0.05 = 고정밀)
    finishes: { code: string; name: string }[];
    keywords: { caution: string[]; prohibited: string[] }; // 정책 설정의 키워드 목록 → flaggedKeywords는 이 목록에서만
  }): Promise<{
    items: {
      itemNo: number; // input.items의 번호만
      fields: { quantity?: number; materialCode?: string; finishCodes?: string[]; layerHeightMm?: number };
      // layerHeightMm: "고정밀"·"정밀" 요청이면 0.05, 그 재질의 layerHeightsMm에 있을 때만. 없으면 conflicts로 안내
      evidence: Record<string, { page?: number; quote: string }>; // 필드별 근거
    }[];
    common: { requestedDueDate?: string; evidence: Record<string, { page?: number; quote: string }> }; // 견적 공통 (납기, today 기준으로 YYYY-MM-DD)
    // 사양서의 치수는 읽거나 파일 크기와 비교하지 않는다(2차 QA 41). 크기는 올린 파일 측정값만 쓴다
    // evidence: 사양서 추출 근거 = 페이지 번호 + 원문 인용. 글 해석이면 page 없이 인용만
    missing: { itemNo: number; field: 'quantity' | 'materialCode' }[]; // 현재 옵션과 제안을 합쳐도 비는 필수 필드
    conflicts: { itemNo?: number; field: string; message: string; options: string[]; choices: { label: string; fields: { materialCode?: string | null; quantity?: number | null; finishCodes?: string[]; layerHeightMm?: number | null } }[] }[]; // itemNo 없음 = 견적 공통. choices는 고르면 그 fields를 품목 옵션 수정으로 보냄
    questions: string[];
    flaggedKeywords: string[];
    unboundCandidates: { candidateRef: string; fileRef: string | null; fields: { quantity?: number; materialCode?: string; finishCodes?: string[]; layerHeightMm?: number }; evidence: Record<string, { page?: number; quote: string }> }[]; // 찾았지만 어느 품목인지 정하지 못한 후보
    rawOutput: string; // 로그 저장용 원출력
  }>;

  // F2-04: DFM 결과 → 고객 언어 설명 (확정 후 비동기 호출, 시간 제한)
  // 연결: 견적 받기·옵션 변경·운영자 조정이 커밋된 뒤 품목별로 WARN·FAIL만 보낸다(DFM_EXPLAIN_ENABLE_MODEL=1, 서버마다 한 번에 1개씩 차례로, 기한은 자기 차례부터 15초, 재시도 없음, 밀린 설명 50개를 넘으면 기본 문구).
  // 실패·시간 초과·꺼짐이면 기본 문구 그대로. 내부 입력은 리비전·품목·분석·재질·정책 버전과 숫자 원문(문자열)이다 (docs/ai/113-BE-explanation-contract.md)
  explainDfm(input: {
    checks: { ruleCode: string; verdict: string; measured?: number; threshold?: number }[];
    materialCode: string;
  }): Promise<{ ruleCode: string; explanation: string }[]>;

  // F2-05: 특징값 → 임베딩 벡터 (분석 성공 후처리·미리보기·견적 때 호출). 결과는 mesh_analyses.embedding / print_history.embedding 컬럼에 저장
  // embeddingVersion = 이 배포의 활성 버전(코드 상수). 같은 인스턴스의 생성·검색은 이 버전만 씀
  readonly embeddingVersion: string; // 이 배포의 활성 버전 (컬럼의 embedding_version과 비교)
  embedShape(features: Record<string, number>): Promise<{ vector: number[]; embeddingVersion: string }>; // 반환 버전이 위 값과 다르면 저장하지 않고 실패
}
```

**호출 규칙**: 스키마 검증에 실패하면 1번 재시도하고, 그래도 실패하면 수동 입력으로 유도한다. 모델이 답하지 못한 실패(`MODEL_TIMEOUT` 제한 시간 초과·`MODEL_QUEUE_TIMEOUT`·`MODEL_CALL_LIMIT`·`MODEL_NOT_CONFIGURED`·`MODEL_DISABLED`)는 같은 입력으로 다시 불러도 같으므로 재시도하지 않고 그 코드를 `ai_call_logs.error`에 남긴다. 제한 시간은 `AI_MVP_MODEL_TIMEOUT_MS`(기본 60초, QA-001에서 사양서 2쪽+품목 4개 해석이 약 26초 걸려 25초에서 올림). 내부 Qwen API는 JSON Schema structured output을 지원한다. 동시 요청은 4~8 이내로, AI 모듈 안에서 세마포어로 제한하고 넘치면 기다린다.

**호출 로그 (`ai_call_logs`)**: AI 호출을 기록한다(임베딩은 백필·매일 복구만, 통계 질문은 호출 제한을 통과한 것만. [ERD 4.1](./erd.md#41-테이블)). 종류(`INTERPRET`·`DFM_EXPLAIN`·`EMBED`·`SPEC_READ`·`NL3D_INTERPRET`·`STATS_ASK`), 대상(견적 또는 분석 결과), 회차·시도 순번, 모델·프롬프트 버전, 지연시간, 입력·원출력. 입력과 원출력은 **둘 다 개인정보를 마스킹한 뒤 저장**한다. 14장 자연어 3D 해석은 별도 `NL3D_INTERPRET`로 기록하며 모델 원출력은 저장하지 않고 result에 추적 ID·결과 분류만 둔다.

**RAG 검색**
- pgvector top-k 검색은 백엔드 리포지토리 계층, 보정계수 계산은 단가 엔진이 맡는다
- 대상 메시와 이력 모두 **활성 버전으로 만든 `embedding` 컬럼끼리만** 비교한다 (`embedding_version` 필터). 이력이 적은 동안은 인덱스 없이 정확 검색한다
- 버전을 바꿀 때는 백필 스크립트로 컬럼을 새 버전으로 갱신한 뒤 배포한다 ([ERD 설계서](./erd.md) 3 파일·분석의 임베딩)
- 대상 메시에 활성 버전 임베딩이 없으면 5초 안에 한 번 더 만들어 본다. 그래도 없거나, 같은 재질 이력이 있는데 활성 버전 후보가 0건이거나 검색이 실패하면 보정계수 1.0으로 계산하고 검토로 보내지 않는다(서버 경고 로그 `RAG_UNAVAILABLE`·`RAG_SEARCH_FAILED`). 보정계수가 경계(0.8·1.5)에 닿아도 자른 값으로 계산하고 검토로 보내지 않는다(2026-11-19 결정. 이전에는 `RAG_UNAVAILABLE`·`RAG_BOUNDARY` 검토 사유)

### 12.3 단가 엔진

외부 의존 없는 순수 함수로 작성해 단위 테스트를 쉽게 한다.

```ts
calculateQuote(policy: PolicySnapshot, input: QuoteInput): { lines, ...합계, reviewReasons, reviewReasonCodes }
evaluateDfm(policy, input, options?): { verdict, checks, reviewReasons, canCalculate, autoQuoteAllowed, geometry, ... }
```

**기준 세트**: 구현 전에 "계산 공식 한 세트"를 먼저 정한다: [계산 공식](./pricing-formula.md)(v1.0) + 기대 결과 [pricing-fixtures.json](./pricing-fixtures.json). 개발자마다 다르게 구현하지 않도록 이 세트를 단위 테스트 기준으로 쓴다. 금액은 Decimal로 계산한다 (JS `number` 금지).

**금액 정수화**: 단계마다 원 단위 반올림(0.5 이상 올림)하고 다음 단계는 저장된 정수로 계산한다. 재료비·장비비는 보정 후 값이다. 100원 단위 반올림은 견적서 합계에서 1번만 한다 ([ERD 설계서](./erd.md) 4 견적). 예 (계산 공식 샘플 P03):

| 단계 | 계산 | 값 |
|---|---|---|
| 재료비 | 10.294 × 1.15 × 350 × 1.2836 | 5,318 |
| 장비비 | 3판 × 1,360초 × 12,000 ÷ 3,600 ÷ 20 × 1.2048 (판당 적재 수 ⌊25,000 ÷ (55 × 55)⌋ = 8) | 819 |
| 개당 후공정 | | 3,691 |
| 개당 원가 | | 9,828 |
| 마진 | × 0.35 | 3,440 |
| 단가 | | 13,268 |
| 수량 | 20개 × 0.95 | 252,092 |
| 품목 합계(공급가) | + 품목당 기본 후처리 2,000 | 254,092 |

견적서 합계 (샘플 Q02 = P02 + P03 + P04): 1,655,621 → 100원 반올림 1,655,600, 부가세 165,560, 청구 1,821,160

**함수 규칙**
- `calculateQuote`는 견적서 전체(품목 목록)를 받아 품목별 결과와 합계(`itemsTotal`·`total`·`vat`·`minimumOrderMet`·`shortfallKrw`)를 돌려준다
- 계산한 품목의 사유(`itemNo` 포함)와 견적 사유(`HIGH_AMOUNT`·`DUE_DATE_TOO_SHORT`)는 `calculateQuote`가 `reviewReasons`로 돌려준다. 견적 단위로 모으는 것은 `calculateQuoteResult`(`ANALYSIS_FAILED`·`COMPLEX_MODEL`·`UNKNOWN_MATERIAL_OR_FINISH`·`AI_UNRESOLVED` 추가)와 `QuoteService`의 키워드 판정(`KEYWORD`)이다
- 필수 후공정은 입력에 없어도 엔진이 넣는다. 기본 후처리는 품목당 1번
- 서포트 제거비 = 15 × 표면적(cm²) × (1 + 오버행 비율 × (2.0 − 1))
- RAG 재료 보정계수는 `print_history`의 실제/예측 재료량(mm³), 시간 계수는 실제/예측 출력시간(초)으로 낸다. 불량 이력과 유사도 0 이하 이력은 계수에서 빼고 운영자 화면에 표시한다(`excluded`)
- `shapes_metadata.csv`의 `expected_dfm` 100건을 `evaluateDfm` 회귀 테스트로 쓴다
- 계산에 쓴 정책 버전·장비 코드·임베딩 버전은 리비전에 기록한다
- 상태 전이의 순수 함수 판정표는 MES용 `mesDecision`(현재 상태 × `toStatus` × 늦은 보고 여부 → `APPLY`·`DUPLICATE`·`LATE`·`INVALID`)뿐이고 단위 테스트로 확인한다. 검토 전이·첫 제작 대기 전이는 개별 검사 함수로 단위 테스트한다. 호출자 축과 `403`은 e2e(`test/order-transitions.e2e-spec.ts`)에서 확인한다

## 13. 구현 검증 시나리오

**단위 테스트** (필수): 견적 계산은 [pricing-fixtures.json](./pricing-fixtures.json), DFM은 더미 형상 100종의 `expected_dfm`, 상태 전이는 MES용 순수 함수 `mesDecision`의 판정표(`APPLY`·`DUPLICATE`·`LATE`·`INVALID`). 호출자 축과 `403`은 e2e(`test/order-transitions.e2e-spec.ts`)에서 확인한다.

**통합 테스트**: 문서의 동시성·복구 규칙이 실제로 작동하는지 P0 구현과 함께 실제 PostgreSQL(테스트 컨테이너)로 확인한다.

| # | 시나리오 | 기대 결과 |
|---|---|---|
| 1 | 작업을 점유한 워커 프로세스 강제 종료 | 점유 만료 뒤 감시기 재발행 → 다른 워커가 처리. 시도 한도를 넘으면 `FAILED` |
| 2 | 시도 기한(15분)을 넘긴 워커가 결과 저장 / 다른 워커가 다시 점유한 뒤 이전 워커가 저장 | 둘 다 갱신 0행 → 저장 안 됨. 새 시도 결과만 남음 |
| 3 | 같은 견적서로 `POST /orders` 동시 2번 (같은 키·다른 키) | 주문 1건만. 같은 키: 처리 중이면 `409 IDEMPOTENCY_KEY_IN_PROGRESS`, 끝난 뒤 재전송은 처음 응답(`201` + `Idempotent-Replayed: true`). 다른 키: `409 QUOTE_NOT_PURCHASABLE` |
| 4 | 오래된 `baseRevisionNo`로 옵션 변경 | `409 QUOTE_REVISION_CHANGED`, 리비전 추가 없음 |
| 5 | 되돌림(재제작) 뒤 MES가 이전 출력의 `PRINTING`·`COMPLETED`를 뒤늦게 보냄 (둘 다 `occurredAt`이 되돌림 이전) | 둘 다 `200`, `applied: false`, `LATE`. 주문 `QUEUED` 그대로. 허용 전이인 `QUEUED → PRINTING`도 적용 안 됨 |
| 6 | LISTEN 중인 인스턴스 없이 분석 완료 / 후처리 도중 인스턴스 종료 | 프론트 재조회로 화면 갱신. 감시기 5가 후처리를 다시 해 `post_process_completed_at` 기록 |
| 7 | 발송기 A가 멈춘 사이 B가 같은 알림을 다시 집고, A가 뒤늦게 결과 기록 | A의 갱신 0행, B의 결과만 반영 |
| 8 | 빈 비회원 세션에서 업로드 URL 동시 30번 요청 (호출 제한 한도는 30 이상) | 20개까지만 발급, 나머지 `429` (`details.reason: GUEST_FILE_LIMIT`) |
| 9 | MES 스텁 시연: ① 운영자 결제 확인·주문 `QUEUED` ② 스텁 `GET /orders?status=QUEUED` ③ `PRINTING` → `COMPLETED` ④ 같은 키로 `COMPLETED` 재전송 ⑤ 운영자 `COMPLETED → QUEUED` 되돌림(품목 01, 사유 필수, `fault: COMPANY`) ⑥ 스텁이 새 키로 `occurredAt`이 되돌림 이전인 `COMPLETED` 전송 ⑦ `PRINTING` → `COMPLETED` ⑧ `SHIPPED` | ② `200`(되돌아온 주문 포함), ③·⑦·⑧ `201`, ④ 처음 응답(`Idempotent-Replayed: true`), ⑥ `200`·`applied: false`·`LATE`, 주문·품목 01 `remakeCount` 1 |
| 10 | `PAID` 주문을 고객이 `REVIEWING`에서 취소 → 운영자 `refund-complete` | 취소 트랜잭션에서 `paymentStatus: REFUND_REQUESTED`, 환불 대기 목록에 표시. 완료 뒤 `REFUNDED` + `payments`에 `REFUND` 행 + 환불 완료 알림. 금액이 다르면 `400` |
| 11 | 품목 3개 견적서에서 한 품목만 수량 100개 (`QUANTITY_LIMIT`) | 견적 전체 `IN_REVIEW`, `review.reviewItemNos = [그 품목]`, 검토 건 `reasons`에 `itemNo` 포함. 운영자 승인 후 `QUOTED`, 유효기간 새로 시작 |
| 12 | 견적서 합계 7,200원(부가세 포함 7,920원, 샘플 Q01)으로 `POST /orders` | `409 MINIMUM_ORDER_NOT_MET`, `details.shortfallKrw = 14080`, 견적 `QUOTED` 유지 |
| 13 | 운영자 되돌림(`fault: CUSTOMER`, `remakeChargeKrw: 30000`) → MES `PRINTING` → 운영자 `purpose: REMAKE` 33,000원 입금 확인 → MES 다시 `PRINTING` | 되돌림 `201` + 재견적 안내 알림(새 예상 납기 포함). 첫 `PRINTING` `409 PAYMENT_REQUIRED`(`REMAKE_CHARGE`). 입금 확인 뒤 `PRINTING` `201`, `remakeCharge.pending = false` |
| 14 | DFM WARN 품목(샘플 P09, `BUILD_VOLUME` 회전 권고)이 있는 견적서를 `acknowledgeDfmWarnings` 없이 `POST /orders` → 새 키로 `true`를 보내 다시 구매 | 첫 요청 `422 DFM_WARN_NOT_ACKNOWLEDGED`(`details.items`에 그 품목과 `BUILD_VOLUME`), 견적 `QUOTED` 유지. 두 번째 `201`, 그 품목 `acknowledgedWarnRules = [BUILD_VOLUME]`, 나머지 품목은 빈 배열 |
| 15 | 품목 2개 주문(품목 합계 12,593·254,092)에서 `fault: CUSTOMER`, `itemNos: [두 번째 품목]`, `remakeChargeKrw` 생략으로 되돌림 / `fault: COMPANY`에 `remakeChargeKrw` 보냄 | 첫째 `201`, 청구액 254,092(부가세 25,409), `remakeCharge.dueDate` = 되돌림 일자 기준 그 품목 납기. 둘째 `400 VALIDATION_FAILED` |
| 16 | `PRINTING` 주문에 MES가 `QUEUED`(되돌림) 전송 / `COMPLETED` 주문에 `occurredAt`이 과거인 `PRINTING` 전송 | 둘 다 `409 INVALID_STATUS_TRANSITION`, 이력 없음, 상태 그대로 (되돌림·뒤로 가기는 시각과 상관없이 거부) |

### 시나리오별 시험 위치 (S15P31D110-195)

BE e2e는 실제 PostgreSQL 일회용 DB로 돈다. 워커 시험은 `backend/worker/tests`(저장소 시험은 실제 PostgreSQL, `test_execution.py`는 가짜 저장소 단위 시험). 시험 이름이 `시나리오 N`으로 시작하는 것은 그 이름으로 찾는다.

| # | 시험 위치 | 담당 |
|---|---|---|
| 1 | 감시기: `backend/test/analysis-queue.e2e-spec.ts` 「16: 점유 만료 + 시도 남음 …」·「15: 점유가 만료됐고 시도를 다 썼으면 WORKER_ERROR」 / 워커: `backend/worker/tests/test_local.py` `test_running_work_is_skipped_and_expired_lease_is_reclaimed`, `test_repository.py` `test_retry_backoff_and_total_three_attempts` | BE(감시기 -155), 워커 이종원(-160·-163) |
| 2 | `backend/worker/tests/test_repository.py` `test_old_owner_loses_all_write_permissions`·`test_deadline_blocks_heartbeat_and_late_success_even_without_replacement`, `test_execution.py` `test_lost_lease_never_stores_failure_or_success`. 「새 시도 결과만 남음」(새 점유자의 저장)은 아직 시험 없음 | 워커 이종원(-160) |
| 3 | `backend/test/order-creation.e2e-spec.ts` 「시나리오 3」 3건 | BE |
| 4 | `backend/test/quote-revisions.e2e-spec.ts` 「오래된 baseRevisionNo는 409 …」 | BE |
| 5 | `backend/test/order-mes-status.e2e-spec.ts` 「시나리오 5」 | BE |
| 6 | 후처리 재시도: `backend/test/analysis-events.e2e-spec.ts` 「감시기 5」 12번 / 화면 재조회: `frontend/src/features/files/hooks/use-file-analyses.test.ts` 「3초마다 분석을 조회하고 …」 | BE, FE |
| 7 | `backend/test/notifications.e2e-spec.ts` 「시나리오 7」 | BE |
| 8 | `backend/test/files.e2e-spec.ts` 「비회원 20개 상한: 동시에 30번 …」 | BE |
| 9 | `backend/test/order-mes-status.e2e-spec.ts` 「시나리오 9」(API로 같은 순서) / 스텁 명령: `backend/test/mes-stub.e2e-spec.ts` | BE |
| 10 | `backend/test/order-refund.e2e-spec.ts` 「시나리오 10」 2건 | BE |
| 11 | `backend/test/quote-calculation.e2e-spec.ts` 「시나리오 11」 | BE |
| 12 | `backend/test/order-creation.e2e-spec.ts` 「시나리오 12」 | BE |
| 13 | `backend/test/order-mes-status.e2e-spec.ts` 「시나리오 13」 | BE |
| 14 | `backend/test/quote-calculation.e2e-spec.ts` 「시나리오 14」 | BE |
| 15 | `backend/test/order-transitions.e2e-spec.ts` 「시나리오 15」 | BE |
| 16 | `backend/test/order-mes-status.e2e-spec.ts` 「시나리오 16」 | BE |

## 14. 자연어 3D 작업

구현: S15P31D110-174(접수·조회·취소·진행 중 조회·변경 신호 SSE, GPU 워커 내부 API 14.2, 점유·마감 감시기), 177·227(고객 문장 해석·요청 안전 검사), 212(CPU 단계 발행·워커), 173(GPU Pull 워커), 175(결과 등록·미리보기 URL). 각 구성의 경계와 결과 형식은 [자연어 3D 연동 계약](./ai/213-nl3d-contract.md)을 따른다.

- 회원 **고객**만 쓴다(`401 LOGIN_REQUIRED` · `403 FORBIDDEN`). 비회원 허용은 시연 뒤 정한다.
- 긴 추론은 요청에 붙잡아 두지 않는다. 접수는 `202`로 바로 돌려주고, 화면은 변경 신호 SSE(`GET /model-jobs/{jobId}/events`)를 받을 때 조회한다. 고정 간격 조회는 하지 않는다(계약 8.1).
- 남용 방지(잠정, 계약 C4): 고객당 진행 중 작업 1건(`409 MODEL_JOB_IN_PROGRESS`), 시간당 접수 10건(`429 RATE_LIMITED`, `details.reason: RATE_LIMIT`. 실제로 만들어진 작업만 센다: 거절된 요청과 같은 `Idempotency-Key` 재요청은 세지 않는다), GPU 대기열 10건(`WAITING_GPU`+`GPU_RUNNING`, 생성·형태 편집만, `429 RATE_LIMITED`, `details.reason: QUEUE_FULL`). GPU는 1건씩 약 1.5~3분이라 10건이면 30분 마감에 닿는다. 동시 접수로 한두 건 넘을 수 있다.

### `POST /model-jobs/interpret` — 고객 문장 해석 (177·227)

회원 고객만 사용한다. FastAPI를 거치지 않고 NestJS가 기업 Qwen을 직접 호출한다. 해석은 작업 접수와 별개이며 `model_jobs`를 만들지 않는다.

| 요청 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `text` | string | O | 앞뒤 공백 제거 후 1~500자 |
| `previousTexts` | string[] | X | 앞서 보낸 고객 문장. 각 1~500자, 최대 39개. 현재 `text`와 분리해 전달하며 순서대로 이어 안전 검사·해석한다. 현재 문장 포함 최대 40개. |
| `sourceFileId` | string 또는 null | O | 편집할 본인 MODEL 파일의 공개 ID. 새로 만들기·원본 작업으로 고치기는 null |
| `sourceJobId` | string 또는 null |  | 다 만든 결과를 다시 고칠 때 원본으로 쓸 본인 `SUCCEEDED` 작업(178, 계약 8.2). `sourceFileId`와 함께 보내면 400. 원본 크기는 그 작업 결과의 `mesh.bboxMm`(mm, STL). 원본이 무엇인지(대상)도 함께 해석에 넘긴다(아래) |

추가 필드는 400이다. 요청에 고객이 단위·bbox·파일 소유자를 직접 넣지 않는다. 서버가 파일 소유·상태를 확인하고 성공한 분석 결과의 mm 크기를 읽는다. 재분석 실패 시 이전 성공 결과의 크기를 사용할 수 있으나 유효한 양수·유한 bbox가 없으면 409다. inch 원본도 bbox는 이미 mm이므로 다시 변환하지 않는다.

말로 만든 결과(`sourceJobId`)를 고칠 때는 원본이 무엇인지도 서버가 찾아 AI 해석 입력(`source.subject`)에 넘긴다. 그래서 "귀를 조금 더 크게 해줘"처럼 부위만 말해도 되묻지 않고 형태 편집으로 해석한다. 대상은 원본 작업부터 그 원본(`sourceJobId`)으로 처음 생성까지 거슬러 올라가 그 생성 계획의 `subject`(예: `baby cat`)이고, 없으면 그 생성 문장이다. 형태 편집의 `subject`·그림 문장은 쓰지 않는다(바꾼 부위가 적혀 있기도 하다). 최대 8개 작업까지 읽고, 거슬러 올라간 작업은 계획만 읽는다(상태·결과 파일은 보지 않는다). 올린 파일(`sourceFileId`)이나 올린 파일에서 시작한 사슬은 대상 없이 지금처럼 해석한다. 요청·응답 형식은 바뀌지 않는다.

**응답 200**: `{ interpretationId, kind, subjectKo?, summaryKo, plan, questionsKo, warnings }`. `interpretationId`는 서버가 만든 64자 이하 ID(`int_번호.서명`)로, 기록 추적과 작업 접수 때 계획 대조에 쓴다. 내부 안전 분류·주소·AI 원문은 반환하지 않는다.

| kind | plan·후속 행동 |
|---|---|
| `GENERATE` | generative.mode=GENERATE, 원본 없음. 크기는 RESIZE LONGEST 최대 1개(5~200mm), 화면이 output.maxDimensionMm으로 옮기고 연산에서는 뺀다. 크기 지정이 없을 때 기본 40mm는 FE가 정한다 |
| `SHAPE_EDIT` | generative.mode=SHAPE_EDIT, 본인 원본 필요 |
| `PRECISE_EDIT` | generative=null, 연산 1~5개, 본인 원본 필요 |
| `NEEDS_CLARIFICATION` | plan=null, 질문 1~3개. 원본 없이 편집으로 해석되면 이 형태로 파일을 올리라고 묻는다 |
| `UNSUPPORTED` | plan=null. 첫 warning은 COLOR_IS_MATERIAL·ORDER_OPTION·OUT_OF_SCOPE·CONTENT_REJECTED·NEW_MODEL_NEEDS_RESET 중 하나 |

생성·형태 편집은 DIMENSIONS_APPROXIMATE 경고를 포함한다. 같은 `planSchema`로 검증하므로 해석과 작업 접수의 구조·수치 범위는 같다. 실제 형상 연산과 표면 적합성은 CPU 워커가 다시 확인한다. 유해 요청은 `200 UNSUPPORTED`, 실행 계획 없이 `CONTENT_REJECTED`와 분류별 고정 안내를 준다. Qwen 판단 불가는 503이며 성공 계획으로 대체하지 않는다.

반영하지 못한 이유는 `warnings[].message`로 알린다(S15P31D110-299). 문구는 서버가 정한 고정 문장이고 Qwen이 쓴 문장을 그대로 내보내지 않는다.

| code | 계획이 있을 때(생성·편집은 진행) | 계획이 없을 때(`UNSUPPORTED`) |
|---|---|---|
| `COLOR_IS_MATERIAL` | 색은 모델에 반영하지 못했어요. 출력물은 고른 레진 색으로 나오고, 원하는 색은 제작 조건의 도색(단색)으로 한 가지 색을 칠할 수 있어요. | 출력물은 레진 색(그레이 · 화이트 · 투명)으로 나와요. 다른 색은 제작 조건의 도색(단색)으로 한 가지 색만 칠할 수 있어요. |
| `ORDER_OPTION` | 수량 · 재질 · 후가공 · 납기는 모델에 넣지 않았어요. 제작 조건에서 정해요. | 수량 · 재질 · 후가공 · 납기는 모델이 아니라 제작 조건에서 정해요. |
| `CONTENT_REJECTED` | (없음) | 분류별: 성적인 표현을 담은 모형 · 폭력이나 혐오를 드러내는 모형 · 실제로 쓸 수 있는 무기나 무기 부품 · 연예인 · 정치인 같은 실존 유명인을 닮게 만드는 것 · 저작권이 있는 캐릭터나 상표는 만들 수 없어요. 다른 모양을 적어주세요. |
| `NEW_MODEL_NEEDS_RESET` | (없음) | 원본을 고치는 중에 새로 만들기로 해석됨(S15P31D110-369). 만든 결과(`sourceJobId`)면 "새로 만들려면 지금 모양을 뺀 뒤 다시 적어 주세요.", 올린 파일(`sourceFileId`)이면 "새로 만들려면 올린 파일을 뺀 뒤 다시 적어 주세요." 서버만 내는 코드(Qwen 형식에는 없음)이고, 화면은 '새로운 모델 만들기' 버튼을 붙인다. 되묻지 않는 이유: 답에 같은 원본이 다시 붙어 같은 질문이 반복됐다 |

- 모양과 색이 섞인 요청("누워 있는 곰돌이, 배와 얼굴은 베이지색")은 `UNSUPPORTED`가 아니라 생성·형태 편집으로 답한다. 그림 문장(`promptEn`)은 색을 빼고 흰색으로 쓰고 `COLOR_IS_MATERIAL` 경고를 붙인다. 흰색은 그림 생성용 내부 지시일 뿐이고, 미리보기는 회색으로 그리며 출력물은 고객이 고른 레진 색으로 나온다. 그래서 고객 안내에는 흰색을 쓰지 않는다. 색·무늬만 바꾸는 요청은 지금처럼 `UNSUPPORTED`다.
- 안전 거절 안내는 분류의 이유만 말한다. 분류 코드와 고객 글(캐릭터·인물 이름 등)은 되풀이하지 않는다. `OUT_OF_SCOPE`는 Qwen이 쓴 이유 문장을 그대로 준다. 다만 그 문장이 시스템 오류처럼 말하면(오류·에러·장애·문제가 발생·실패했) "이 요청은 모델로 만들거나 고칠 수 없어요. 만들거나 고칠 모양을 적어 주세요."로 바꾼다(11/11: 머그컵에 "꼬리를 위로 올려 줘"를 보내면 "오류가 발생했어요"라고 썼다). `UNSUPPORTED`의 `summaryKo`는 첫 경고 문구와 같다. Qwen이 범위 밖 미지원에 질문을 함께 내면 `NEEDS_CLARIFICATION`(그 질문, 범위 밖 경고 없음)으로 바꾸고, 색·주문 조건 미지원에 섞인 질문은 버린다(11/12: 고양이 결과에 "좀 더 귀엽게 다시 만들어줘"가 형식 오류 두 번으로 503이었다).

- 제한: 고객당 시간당 30회(잠정 상수 `MODEL_INTERPRET_HOURLY_LIMIT`). 유효한 요청으로 파일 확인까지 통과하면 실패·거절도 센다. 형식·권한·파일 오류는 세지 않는다. 접수 10회 한도와 별개다.
- 처리 순서: 20초 전체 기한 시작 → 인증·고객 확인 → 본문 검증 → 파일 소유·삭제·업로드 상태·분석 크기 → 해석 한도 → 안전 선검사 → 공용 대기열의 Qwen 호출·문맥 안전 검사 → `planSchema`·종류 관계 검증 → 필요 시 형식 오류 재질문 1회 → Qwen이 안전 거절이면 다시 판단 1회(S15P31D110-311) → 마스킹된 호출 기록 → 응답.
- 안전 선검사는 금지어 바로 뒤에 부정 표현(말고·없이·빼고·제외·아니라·아니고·대신)이 오거나 바로 앞에 영어 부정(without·not·no·instead of)이 오면 거절하지 않고 Qwen 문맥 분류에 맡긴다. 같은 금지어가 부정 없이 또 나오면 거절한다(S15P31D110-309).
- Qwen 문맥 안전 거절은 바로 내보내지 않고 같은 요청을 한 번 더 판단받는다(`SAFETY_RECHECK`). 두 번째도 거절이면 두 번째 분류로 거절하고, 정상이면 그 답을 쓴다. 두 번째 호출이 실패하면 처음 거절을 쓴다. 거절되는 요청만 Qwen 호출이 1회 늘어난다(실측 평균 2.6초 → 5.1초). 해석 문구(`summaryKo`·`questionsKo`·경고)는 해요체이고, 생성·형태 편집의 크기 안내(`DIMENSIONS_APPROXIMATE`)는 서버 고정 문구다(S15P31D110-311).
- Qwen 미설정이어도 앱은 뜬다. 실제 호출에는 기존 AI 활성화 설정이 필요하다. 호출 기록은 `NL3D_INTERPRET`, 안전 선검사가 거절했을 때만 attemptNo=0으로 남고, 모델 호출은 1·2다. 원본 모델 출력은 저장하지 않는다.
- 에러: 400 VALIDATION_FAILED · 401 LOGIN_REQUIRED/UNAUTHORIZED · 403 FORBIDDEN · 404 NOT_FOUND(없음·남의 파일·MODEL 아님·남의 작업) · 409 FILE_NOT_READY · 409 MODEL_JOB_NOT_SUCCEEDED(원본 작업) · 410 FILE_DELETED · 410 MODEL_JOB_RESULT_GONE(원본 작업 결과 없음) · 422 FILE_INVALID · 429 RATE_LIMITED(details.reason=RATE_LIMIT) · 503 AI_UNAVAILABLE(Retry-After: 5). 연결 실패·429/5xx·시간 초과는 재시도하지 않고, 출력 형식·검증 오류만 20초 안에서 한 번 다시 묻는다.
- 작업 접수는 생성형 단계가 이 해석이 낸 것과 같을 때만 받는다(아래 `POST /model-jobs`의 `interpretationId`). 문장을 바꾸려면 다시 해석한다.

### `POST /model-jobs` — 작업 접수

| 요청 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `plan` | object | O | 고객이 확인한 계획. `generative`(`null` 또는 `{ mode: GENERATE·SHAPE_EDIT, promptEn, subject?, openings? }`, `openings`는 생성의 원래 뚫린 면 `TOP`·`BOTTOM`·`SIDE`로 해석 그대로 보낸다. 형태 편집에 넣으면 400, [213 계약 5.4](ai/213-nl3d-contract.md))와 `operations`(최대 5개, `RESIZE`·`HOLE`·`KEYRING_HOLE`·`KEYRING_LOOP`). `KEYRING_HOLE`은 `op`만 있고 자리·종류(아이핀 막힌 구멍 · 납작하면 3mm 관통)는 CPU 단계가 고른다. `KEYRING_LOOP`는 예전 작업용이다(S15P31D110-371). 범위는 계약 5.4 |
| `sourceFileId` | string | 편집이면 이것 또는 `sourceJobId` | 본인 `MODEL` 파일(업로드 완료). 생성(`GENERATE`)이면 보내지 않는다 |
| `sourceJobId` | string | 편집이면 이것 또는 `sourceFileId` | 다 만든 결과를 다시 고칠 때 원본으로 쓸 본인 `SUCCEEDED` 작업(178). 형태 편집·정밀 편집 모두 그 작업의 `result.stl`(mm·수밀)을 원본으로 쓴다. 둘 다 보내거나 생성에 보내면 400 |
| `output.maxDimensionMm` | number | 생성이면 O | 결과 본체의 가장 긴 변 5~200mm (예전 키링 고리 `KEYRING_LOOP`는 그 밖에 붙는다) |
| `output.minWallMm` | number |  | 자동 보강 목표 0.4~2.0, 기본 0.6(표준 레진). 재질을 골랐으면 그 재질의 최소 두께 |
| `interpretationId` | string | 생성형 단계가 있으면 O | 해석 응답의 ID. 서버가 그 고객이 받은 해석의 생성형 단계(`mode`·`promptEn`·`subject`)와 같은지 확인한다. 연산·크기는 고쳐도 된다. 없으면 같은 생성형 단계로 접수했던 내 작업의 해석 ID를 쓴다(다시 만들기). 정밀 편집은 추적용 |

- 작업 종류는 계획으로 정한다: `generative.mode`가 `GENERATE`·`SHAPE_EDIT`, 없으면 `PRECISE_EDIT`.
- 상태는 생성형 단계가 있으면 `WAITING_GPU`, 정밀 편집만이면 `WAITING_CPU`로 시작한다. `WAITING_CPU`는 같은 트랜잭션에 outbox `MODEL_JOB_CPU_REQUESTED`를 남긴다(형상 분석 발행기는 `ANALYSIS_REQUESTED`만 보낸다).
- CPU 발행기는 `PUBSUB_MODEL_JOB_TOPIC_ID`로 위 이벤트를 발행한다. Python `nl3d_worker`는 별도 `PUBSUB_MODEL_JOB_SUBSCRIPTION_ID`를 Pull하고 DB에서 `WAITING_CPU`를 원자 점유한다. 형상 분석의 토픽·구독과 분리하며 새 HTTP API는 추가하지 않는다.
- CPU는 점유 90초/별도 하트비트 20초/총 3회/시도 최대 600초(작업 마감 우선)/잠정 RSS 7GiB다. 결과·계약 실패·일시 오류 재예약을 DB에 확정한 **뒤** ACK한다. 형상 분석(12.1)의 점유 후 ACK와 다르다. 일시 오류의 작업 재대기와 outbox 1분 뒤 발행은 같은 SQL 문장에서 저장한다. 결과·단계 변경은 `model_job_events`로 알린다. [상세 계약 6.2·6.3](./ai/213-nl3d-contract.md#62-cpu-단계-python-워커pubsub-pull-분석-워커-vm)
- `Idempotency-Key` 권장. 같은 키 재요청은 처음 응답(`Idempotent-Replayed: true`).
- 처리 순서: 인증·고객 확인 → (멱등 트랜잭션) 본문 검증 → 해석 대조(생성형 단계) → 계정 행 잠금 → 진행 중 작업 확인 → GPU 대기열 상한(생성·형태 편집) → 원본 파일 공유 잠금·소유·상태 확인 → 시간당 접수 한도(같은 트랜잭션에서 세므로 앞에서 거절되거나 롤백되면 세지 않음) → 작업(+ outbox) 생성. 같은 키 재요청은 처음 응답을 돌려주고 한도를 쓰지 않는다. 동시 접수의 마지막 방어는 부분 unique `model_jobs_active_customer_uq`.

**응답 `202`** (조회·취소와 같은 형식)

```json
{
  "jobId": "mjb_7Hk2QaP1xZ",
  "kind": "GENERATE",
  "status": "WAITING_GPU",
  "stage": null,
  "plan": { "generative": { "mode": "GENERATE", "promptEn": "A cute baby dragon figurine sitting." }, "operations": [{ "op": "KEYRING_HOLE" }] },
  "output": { "maxDimensionMm": 40, "minWallMm": 0.6 },
  "sourceFileId": null,
  "sourceJobId": null,
  "result": null,
  "failure": null,
  "resultFileId": null,
  "queueAhead": 2,
  "createdAt": "2026-11-02T00:00:00.000Z",
  "startedAt": null,
  "updatedAt": "2026-11-02T00:00:00.000Z",
  "finishedAt": null
}
```

**에러**: `400 VALIDATION_FAILED`(계획 범위, 생성인데 크기 없음·원본 있음, 편집인데 원본 없음, 원본 파일·원본 작업을 함께 보냄, 생성형 단계가 해석과 다르거나 해석 ID 없음 → `fields[].path`=`interpretationId`) · `404 NOT_FOUND`(없거나 남의 파일·작업) · `409 MODEL_JOB_IN_PROGRESS` · `409 MODEL_JOB_NOT_SUCCEEDED`(원본 작업이 다 만들어지지 않음, `details.status`) · `410 MODEL_JOB_RESULT_GONE`(원본 작업 결과 없음) · `409 IDEMPOTENCY_KEY_REUSED` · `409 IDEMPOTENCY_KEY_IN_PROGRESS` · `410 FILE_DELETED` · `422 FILE_INVALID`(업로드가 끝나지 않은 파일) · `429 RATE_LIMITED`(`RATE_LIMIT`·`QUEUE_FULL`. `QUEUE_FULL`이면 `details.queued`에 대기열 건수)

### `GET /model-jobs/{jobId}` — 상태·결과 조회

- 본인 작업만. 없는 작업과 남의 작업은 같은 `404 NOT_FOUND`.
- `status`: `WAITING_GPU` → `GPU_RUNNING` → `WAITING_CPU` → `CPU_RUNNING` → `SUCCEEDED` / `FAILED` / `CANCELED`. `stage`는 화면 진행 문구용(계약 4.2).
- `result`(성공): 파일 목록(`name`·`role`·`contentType`·`sizeBytes`), `mesh`, `dfmPreview`(규칙별 `verdict`·`autoFixed`, 측정 못 한 규칙은 `unmeasured`, 벽 안내 `MIN_WALL` WARN은 `wallNotice: EXCLUDED_SHORT`), `warnings`. **저장소 키·내부 경로·정리 보고서는 내보내지 않는다.** 미리보기는 `GET /model-jobs/{jobId}/preview-url`, 견적용 등록은 `POST /model-jobs/{jobId}/accept`(등록하면 `resultFileId`가 채워진다).
- `failure`(실패): `code`·`message`·`retryable`·`details`. 코드는 계약 7.2. `details`는 아는 키만 담고 없으면 `{}`다.
  - `reason: QUEUE`: `TIMEOUT` 중 GPU를 한 번도 쓰지 못하고 마감이 지난 경우(대기열이 밀림). 화면이 코드별 문구를 쓸 때 이 값으로 대기열 문구를 고른다.
  - `fields`(`PLAN_INVALID`, 어긴 계획 위치 `[{ path, reason }]`, `400 VALIDATION_FAILED`와 같은 모양)·`operationIndex`(`OPERATION_FAILED`, 실패한 연산 순서, 0부터): CPU 단계(212)가 채운다.
  - 워커가 보낸 원문, `attemptId`, 그 밖의 키는 내보내지 않는다. 모양이 틀린 키는 그 키만 빼고 실패는 그대로 보인다.
- `queueAhead`: `WAITING_GPU`일 때 내 앞에서 GPU를 쓸 작업 수(실행 중 + 먼저 접수되고 마감 전인 대기 작업). 그 밖의 상태는 `null`. 워커가 올라온 모델과 같은 종류를 먼저 집으므로(14.2 `claim`) 순서는 대략이다. 화면은 건당 약 2~3분으로 예상 시간을 계산한다(계약 9장).
- `sourceJobId`: 다 만든 결과를 고친 작업이면 그 원본 작업 번호, 아니면 `null`(178). 화면이 '다시 만들기'와 놓친 접수 되찾기에 쓴다.
- `startedAt`: 워커가 처음 점유한 시각(생성·형태 편집은 GPU, 정밀 편집은 CPU). 점유 전이면 `null`. 일시 실패로 대기열에 돌아갔다가 다시 점유해도 바뀌지 않는다. 화면의 경과 시간은 이 값부터, 없으면 `createdAt`부터 잰다.

### `GET /model-jobs/active` — 진행 중인 내 작업

- 끝나지 않은 내 작업을 조회와 같은 형식으로 돌려준다. 없으면 `204`.
- 접수 응답을 받지 못한 화면(네트워크 끊김 등)이 `409 MODEL_JOB_IN_PROGRESS`를 받았을 때 작업 번호를 되찾는 용도다. 접수 때는 `Idempotency-Key`를 항상 보낸다.

### `GET /model-jobs/{jobId}/events` — 변경 신호 (SSE)

- 본인 작업만(`404 NOT_FOUND`). `text/event-stream`.
- `data: {"type":"MODEL_JOB_UPDATED"}`: 상태·진행 단계가 바뀔 때, 서버의 DB 신호 연결이 다시 붙을 때(그사이 놓친 신호 보완). 받으면 `GET /model-jobs/{jobId}`로 다시 조회한다.
- `data: {"type":"PING"}`: 30초마다. 견적 SSE의 주석 줄(`: ping`)과 달리 **이벤트로** 보낸다. 브라우저 `EventSource`는 주석 줄을 알려 주지 않아 화면이 연결 상태를 감시할 수 없기 때문이다.
- 화면 규칙: ① 연결을 먼저 열고 그다음 조회한다. ② 연결이 열릴 때마다(자동 재연결 포함) 다시 조회한다. ③ 60초 동안 이벤트가 없으면 닫고 다시 연다. ④ 끝난 상태(`SUCCEEDED`·`FAILED`·`CANCELED`)를 받으면 닫는다.

### `POST /model-jobs/{jobId}/cancel` — 취소

- 끝나지 않은 작업만 `CANCELED`로 바꾸고 `200`으로 현재 작업을 돌려준다. 이미 끝났으면 `409 MODEL_JOB_FINISHED`(`details.status`).
- 실행 중인 워커는 점유 연장·결과 저장 때 취소를 보고 멈춘다(내부 API에서 확인). 취소하면 같은 고객이 바로 새 작업을 접수할 수 있다.

### `POST /model-jobs/{jobId}/accept` — 결과를 내 파일로 등록 (175)

고객이 '이 모양으로 진행'할 때 부른다. 받은 `fileId`를 견적 품목으로 넣는다(`POST /quotes` 또는 `POST /quotes/{quoteNo}/items`, 업로드한 파일과 같다). 고객이 버린 결과까지 파일로 만들고 형상 분석하지 않도록 등록은 이 시점에만 한다(계약 C4).

- 요청 본문(선택, S15P31D110-289): `{ fileName? }`. 본문 없이 보내도 된다
  - `fileName`: 등록할 파일 이름. 화면은 해석의 한국어 대상 이름(예: "아기 고양이 피규어")을 보낸다. 끝의 `.stl`은 있어도 없어도 되고(대소문자 무시) 서버가 `.stl`을 붙인다. 앞뒤 공백과 끝의 `.stl`을 뗀 이름이 1~100자여야 한다(`.stl`만 보내면 400, 보낸 값 전체는 104자까지)
  - 경로 구분(`/`·`\`)·Windows 예약 문자(`:*?"<>|`)·제어문자(업로드 `fileName`과 같은 판정)가 있거나 모르는 칸이 있으면 `400 VALIDATION_FAILED`(`details.fields`). 판정은 소유 확인(`404`) 뒤
- 본인 작업만(`404 NOT_FOUND`). `SUCCEEDED`가 아니면 `409 MODEL_JOB_NOT_SUCCEEDED`(`details.status`).
- CPU 단계가 만든 `result.stl`(역할 `PRINT`)을 **새 불변 키 `files/…`로 복사**해 본인 `MODEL` 파일로 등록한다. 작업 결과 키를 그대로 가리키지 않으므로, 고객이 이 파일을 지워도(원본 삭제) 작업 결과(미리보기·다시 고치기의 바탕)는 남는다.
  - 단위는 `MM`이다. 생성 모델 좌표를 mm로 맞추는 일(배율 `mmPerUnit`, 크기 지정)은 GPU·CPU 단계가 맡고, `result.stl`은 mm·수밀로 나온다(계약 7.1). 이 경계 밖에서 다시 단위를 바꾸지 않는다.
  - 업로드 완료와 같은 형상 분석(`trigger: UPLOAD`)을 같은 트랜잭션에 건다. 견적의 DFM·가격은 이 분석 결과를 쓰고, 결과의 `dfmPreview`는 미리 보기일 뿐이다.
  - `uploadKey`에는 출처인 작업 결과 키를 남긴다(서명 PUT을 거치지 않음).
  - `originalName`(02 파일 칩·05 견적서에 보이는 이름)은 `fileName`이 있으면 그 이름 + `.stl`. 없으면 서버가 정한다: 원본 파일을 고친 결과면 `{원본 이름}_수정.stl`(다 만든 작업을 원본으로 고쳤으면 그 작업의 등록 파일 이름 기준, `_수정`은 겹쳐 붙이지 않음) → 생성 계획의 대상 이름 `plan.generative.subject`(영어) → 작업 번호 `{jobId}.stl`. 서버가 정한 이름의 쓸 수 없는 글자는 `_`로 바꾸고 100자로 자른다. `{원본 이름}_수정`은 원본 이름 끝의 `_수정`을 먼저 떼고 97자로 자른 뒤 `_수정`을 붙인다
- 작업 행을 잠가 동시에 눌러도 한 번만 등록한다. 다시 부르면 같은 `fileId`(다른 `fileName`을 보내도 이름은 바꾸지 않는다). 등록한 파일을 고객이 지웠으면 새로 등록하고 `resultFileId`를 바꾼다(그 결과를 다시 견적에 쓸 수 있게).
- 등록하면 `model_jobs.result_file_id`를 채우고 변경 신호(`MODEL_JOB_UPDATED`)를 보낸다. 조회 응답의 `resultFileId`가 이 값이다.
- 결과 객체가 저장소에 없으면 `410 MODEL_JOB_RESULT_GONE`(파일을 만들지 않음). 복사본 크기가 다르거나 저장소 장애면 `503 STORAGE_UNAVAILABLE`로 롤백한다(다시 부르면 된다. 남은 복사본은 고아 정리가 지운다).

**응답 `200`**: `{ "fileId": "fil_8Kd2xQ" }`

**에러**: `400 VALIDATION_FAILED` (`fileName`) · `401 LOGIN_REQUIRED`·`UNAUTHORIZED` · `403 FORBIDDEN` (고객이 아님) · `404 NOT_FOUND` · `409 MODEL_JOB_NOT_SUCCEEDED` · `410 MODEL_JOB_RESULT_GONE` · `503 STORAGE_UNAVAILABLE`

### `GET /model-jobs/{jobId}/preview-url` — 결과 미리보기 서명 URL (175)

```json
{
  "previewGlbUrl": "https://…/model-jobs/mjb_…/…/preview.glb?…",
  "conceptImageUrl": "https://…/concept.png?…",
  "expiresAt": "2026-11-05T05:05:00.000Z"
}
```

- 본인의 `SUCCEEDED` 작업만(`404`·`409 MODEL_JOB_NOT_SUCCEEDED`). 5분짜리 서명 GET URL이며 `expiresAt` 전에 다시 받는다.
- `previewGlbUrl`: 출력될 모습(회색, 두께 보강·키링 구멍 반영). 고객 브라우저로 가므로 CPU 단계가 화면용으로 면 수를 2만 면 이하로 줄인 메시다(분석 미리보기와 같은 기준, `result.stl`은 그대로. 시연 결과는 시연 원본 분석의 화면용 미리보기로 만든다, S15P31D110-452). 이 변경 전에 끝난 작업의 `preview.glb`는 출력 형상 그대로다. 아이핀 구멍(지름 1.2mm)은 잘 보이지 않아 `result.warnings`의 `KEYRING_HOLE`이 자리를 글로 알린다. `conceptImageUrl`: AI가 먼저 그린 그림(GPU 단계). 정밀 편집은 GPU 단계가 없어 `null`이다. AI가 이해한 색 있는 모양(`baked.glb`)은 화면이 쓰지 않고 형상을 그대로 담고 있어 주지 않는다(S15P31D110-452, 예전 `bakedGlbUrl`).
- 서명만 하고 객체가 있는지는 확인하지 않는다. 저장된 결과에 미리보기 파일 항목이 없으면 `410 MODEL_JOB_RESULT_GONE`.
- 결과 객체(`model-jobs/…`)의 보관 기간은 아직 정하지 않았다. 지금은 지우지 않는다.

### 14.2 GPU 워커 내부 API

SSAFY GPU 서버는 NAT 뒤라 서버가 먼저 부를 수 없다. GPU 워커가 이 API로 작업을 가져가고 보고한다(계약 1.1·6.1·6.3).

- 인증: 서비스 토큰(`Bearer svc_…`) + 범위 `GPU_WORKER`. 없거나 폐기된 토큰 `401`, 범위 밖 `403`. 토큰은 MES와 같은 `service_clients`에 해시만 저장한다.
- 경로: `/api/v1/internal/gpu/jobs/...`. 주소는 도메인으로 쓴다(IP는 인증서 이름이 맞지 않음).
- **`attemptId`(펜싱 토큰)**: 점유할 때마다 새로 발급한다. 아래 API는 보낸 `attemptId`가 DB의 현재 값과 같고 상태가 `GPU_RUNNING`일 때만 받는다. 아니면 `409 ATTEMPT_STALE`(`details.status`)이고, 워커는 그 작업을 버린다. 점유가 만료돼 다른 실행이 가져간 뒤 도착한 옛 실행의 보고를 막는다.
- 점유 기한 90초, 워커는 20초마다 하트비트(별도 스레드). 단계별 최대 3회 실행.
- 워커는 **마지막으로 성공한 하트비트의 요청을 보낸 시각(처음엔 `claim` 요청을 보낸 시각)부터 자기 시계(monotonic)로** 90초를 재고, 그 안에 하트비트가 한 번도 성공하지 못하면 스스로 멈춘다. 서버 `leaseUntil`(서버 시계)과 비교하지 않는다.

| 메서드·경로 | 요청 | 응답 |
|---|---|---|
| `POST claim` | `{ workerId, loaded?: TRELLIS·ALCHEMY·null }` | `200 { jobId, attemptId, leaseSeconds, kind, generative, seed, source: { format, unit: MM·INCH } \| null }`. 대기 작업이 없으면 `204`(5초 뒤 다시) |
| `POST {jobId}/transfer-urls` | `{ attemptId, upload?: [{ name: baked.glb·concept.png, sizeBytes }] }` | `200 { sourceGetUrl \| null, uploads: [{ name, url, contentType }], expiresAt }`. 이름이 겹치거나 크기 상한(`baked.glb` 100MiB, `concept.png` 20MiB)을 넘으면 `400 VALIDATION_FAILED`(`details.fields: [{ path: upload.N.name·upload.N.sizeBytes, reason }]`). 서명 URL 5분, PUT은 형식·크기를 서명에 고정하므로 파일을 만든 뒤 요청한다. 키는 `model-jobs/{jobId}/{attemptId}/{name}`. 점유가 아니면 `409 ATTEMPT_STALE`, 원본 파일이 삭제됐으면 `410 FILE_DELETED`, 원본 작업의 결과 파일이 없으면 `410 MODEL_JOB_RESULT_GONE` |
| `POST {jobId}/heartbeat` | `{ attemptId, stage? }` | `200 { leaseUntil, canceled: false }`. 고객이 취소했으면 `{ leaseUntil: null, canceled: true }` → 멈추고 결과를 올리지 않는다 |
| `POST {jobId}/complete` | `{ attemptId, seed, mmPerUnit?(형태 편집 필수), timingSeconds? }` | `200 { jobId, status: WAITING_CPU }`. 파일 키는 받지 않는다: NestJS가 `model-jobs/{jobId}/{attemptId}/baked.glb`·`concept.png`를 직접 정해 HEAD로 확인하고(없으면 `409 GPU_OUTPUT_MISSING`), 같은 트랜잭션에 outbox `MODEL_JOB_CPU_REQUESTED`(`payload.jobPublicId`)를 쌓는다. 같은 `attemptId` 재전송은 처음 결과 그대로 |
| `POST {jobId}/fail` | `{ attemptId, code: GENERATION_FAILED·SOURCE_UNREADABLE·OUT_OF_MEMORY·CUDA_ERROR, message, transient }` | `200 { jobId, status }`. `transient`이고 시도가 남았으면 `WAITING_GPU`로, 아니면 `FAILED`. `SOURCE_UNREADABLE`은 `transient`여도 되돌리지 않고 `FAILED`. `FAILED`로 끝난 `fail`은 같은 `attemptId` 재전송에 처음 결과 그대로지만, 대기열로 되돌린 `fail`은 점유가 풀렸으므로 재전송하면 `409 ATTEMPT_STALE`(`details.status: WAITING_GPU` 등)이다. 워커는 `fail` 재전송의 409를 오류로 보지 않고 작업을 버린다. 고객에게는 `GENERATION_FAILED`(다시 시도 가능) 또는 `SOURCE_UNREADABLE`로 보이고 워커 원문은 내부에만 남는다 |

- `claim`은 가장 오래 기다린 `WAITING_GPU` 작업을 `FOR UPDATE SKIP LOCKED`로 점유하고, 처음 점유면 `startedAt`을 기록한다. `loaded`가 있으면 같은 종류(TRELLIS → 생성, ALCHEMY → 형태 편집)를 먼저 주되, 60초 넘게 기다린 다른 종류가 있으면 그것부터 준다.
- 진행 단계(`stage`): `DOWNLOADING_SOURCE`·`RENDERING_SOURCE`·`GENERATING_IMAGE`·`EDITING_IMAGE`·`REMOVING_BACKGROUND`·`BUILDING_3D`·`EDITING_3D`·`BAKING`·`UPLOADING_RESULT`. 바뀔 때만 고객 SSE에 신호를 보낸다.

**감시기** (15초마다, 인스턴스가 여러 대여도 조건부 한 문장씩)

| 조건 | 처리 |
|---|---|
| 접수 후 30분(`jobDeadlineAt`) 넘김 | `FAILED` `TIMEOUT`. GPU를 쓰기 전이면 "대기 중인 작업이 많아…" 문구와 `details.reason: QUEUE`. 자동으로 다시 접수하지 않는다 |
| 점유 기한 + 15초 지남 + 그 단계 3회 실행 | `FAILED` `WORKER_LOST` |
| 점유 기한 + 15초 지남 + 시도 남음 | GPU → `WAITING_GPU`, CPU → `WAITING_CPU` + outbox를 다시 `PENDING`(한 문장, 발행기가 다시 보낸다) |

- 15초 여유: 워커가 먼저 스스로 멈추고 서버가 그 뒤에 되돌리게 한다. 워커가 죽으면 기한 + 15~30초 안에 되돌린다.
- CPU 단계(212 2차)는 메시지의 `jobPublicId`로 DB에서 `WAITING_CPU`인 작업을 원자적으로 점유하며 새 `attemptId`를 받는다. 이미 점유됐거나 끝났으면 ACK만 한다. 메시지에는 `attemptId`를 싣지 않는다.

바뀐 작업마다 `pg_notify('model_job_events', jobId)`로 고객 SSE에 알린다.

### 14.3 마스터 모드 — 말로 만들기 시연 (관리자 전용)

본선 시연에서 말로 만들기가 오래 걸리지 않게, 관리자가 미리 올린 모델을 정한 시간 뒤 결과로 보인다. 관리 화면은 `/backoffice/mastermode`(ADMIN)이며 사이드바 메뉴에 두지 않고 주소로만 들어간다. 설정은 `master_mode_settings`(ERD 10.2) 한 줄이다.

| 메서드·경로 | 요청 | 응답 |
|---|---|---|
| `GET /admin/master-mode` | | `200 { enabled, dfmCheckEnabled, delaySeconds, subjectKo, customers: [{ email, name }], model: { fileName, bboxMm, triangleCount, analysisStatus } \| null, blockers, updatedAt }` |
| `PATCH /admin/master-mode` | `{ enabled?, dfmCheckEnabled?, delaySeconds?(5~600), subjectKo?(1~40자), customerEmails?(고객 계정, 20개까지) }` 보낸 값만 | 위와 같은 설정. 고객이 아닌 이메일은 `400 VALIDATION_FAILED`(`details.fields[].path: customerEmails.N`). 켤 수 없으면 `409 MASTER_MODE_NOT_READY`(`details.blockers`). `dfmCheckEnabled`만 보내면 시연 준비를 묻지 않는다 |
| `GET /admin/master-mode/dfm-check` (OPERATOR · ADMIN) | | `200 { dfmCheckEnabled, updatedAt }`. 백오피스 모든 화면 위의 'DFM 검증 꺼짐' 알림용. 바꾸기는 관리자 `PATCH`만 |
| `POST /admin/master-mode/model-url` | `{ sizeBytes }`(50MB 이하) | `200 { uploadKey: master-mode/<32hex>.stl, uploadUrl, contentType: model/stl, expiresAt }` 5분짜리 서명 PUT |
| `POST /admin/master-mode/model/complete` | `{ uploadKey, fileName }` | 위와 같은 설정. STL을 읽어 크기를 재고(가장 긴 변 5~200mm, 아니면 `422 FILE_INVALID`) 화면용 `preview.glb`(Y가 위)를 만들고, 관리자 소유 분석용 `MODEL` 파일로 복사해 형상 분석을 건다. 분석이 끝날 때까지 쓸 수 없으므로 **마스터 모드를 끈다** |
| `POST /admin/master-mode/model/reanalyze` | | 위와 같은 설정. 지금 시연 모델을 STL 없이 다시 분석한다(배포로 분석기 버전이 바뀌었거나 화면용 미리보기가 없는 옛 분석일 때). 이미 분석 중이면 그대로, 켜짐 · 꺼짐은 바꾸지 않는다. 올린 모델이 없으면 `409 MASTER_MODE_NO_MODEL` |

- `blockers`: `NO_MODEL`·`ANALYZING`·`ANALYSIS_OUTDATED`(옛 분석기 버전 결과뿐이거나 화면용 미리보기가 없는 옛 분석, 다시 분석 필요)·`ANALYSIS_FAILED`(끝까지 잰 결과가 없음)·`NO_NAME`·`NO_CUSTOMERS`. 비어 있어야 켤 수 있다. 켜진 채 까닭이 생기면(배포로 분석기 버전이 바뀌는 등) 지정 고객 요청도 평소대로 만들어지므로 관리 화면이 빨갛게 경고한다. **배포 뒤에는 관리 화면에서 시연 모델 상태를 확인한다.**
- 켜져 있고 지정한 고객이면
  - `POST /model-jobs/interpret`: 올린 파일 고치기(`sourceFileId`)가 아니면 어떤 문장이든 Qwen을 부르지 않고 `kind: GENERATE`, `subjectKo`(관리자가 정한 이름), `summaryKo`("{이름}을 새로 만들고, 가장 긴 변을 Nmm로 맞춰요."), 모델 크기의 `RESIZE`를 돌려준다. 해석 한도를 세지 않는다.
  - `POST /model-jobs`: 시연 해석의 계획이면 GPU 대기열에 넣지 않고 `GPU_RUNNING`(시도 수는 상한 이상)으로 만든다. 시간당 접수 한도·GPU 대기열 한도를 세지 않는다. 서버가 정한 시간 안에서 단계를 넘기고(GPU 단계 → `CPU_RUNNING`), 시간이 되면 모델을 `model-jobs/{jobId}/{attemptId}/result.stl`·`preview.glb`로 복사해 `SUCCEEDED`로 끝낸다. `output.maxDimensionMm`은 고객이 고친 값 대신 모델 크기다. 그 사이 마스터 모드가 꺼졌으면 실제 GPU로 보내지 않고 `400 VALIDATION_FAILED`(`interpretationId`, 다시 해석)로 거절한다.
  - `POST /model-jobs/{jobId}/accept`: 고객 파일(`uploadKey`가 `master-mode-result:`로 시작)에 미리 돌린 분석을 완료된 분석 작업(`reused: true`)으로 바로 붙인다. 쓸 수 있는 분석이 없으면 평소처럼 분석을 건다.
  - 견적 계산: 이 파일 품목 중 형상 분석을 끝까지 마친 것은 제작 검사를 모두 `PASS`(규칙별 통과 문구, 기준값 `null`)로 두어 견적서 · 주문 확정에 주의 · 불가와 경고 동의가 나오지 않는다(저장되는 `dfm_results`도 같다). 말로 만들기 결과 카드의 `result.dfmPreview`도 같다. 모델에서 나온 운영자 확인 사유(`DFM_FAIL`·`COMPLEX_MODEL`)도 더하지 않는다. 미리 돌린 분석을 붙이지 못해 일반 분석으로 넘어갔다가 실패 · 미완료가 되면 평소처럼 운영자 확인(`ANALYSIS_FAILED`·`COMPLEX_MODEL`)으로 보낸다. 고객 선택에서 나온 사유(고액·수량·납기·미등록 재질 등)는 그대로다. 주문 · 결제는 평소대로 이어진다.
- 화면의 예상 시간 안내("보통 2~3분")는 바꾸지 않는다.
- **DFM 검증 스위치**(`dfmCheckEnabled`, 기본 `true`, `master_mode_settings.dfm_check_enabled`): 마스터 모드 켜짐 · 지정 고객과 따로 동작하고 **모든 고객**에 적용된다. `false`면 견적 계산(미리보기 · 견적 받기 · 운영자 조정 · 전시 견적)의 제작 검사 6개(`MESH_ERROR`·`BUILD_VOLUME`·`MIN_WALL`·`MIN_FEATURE`·`ENCLOSED_CAVITY`·`OVERHANG`)를 측정값 · 기준값 없이 `PASS`("운영 설정으로 자동 제작 검사를 생략해 통과로 표시했어요.")로 두고, 경고 · 안내 · 경고 동의와 운영자 확인 사유 `DFM_FAIL`(금액 엔진의 장비 크기 판정 포함) · 측정 상한 `COMPLEX_MODEL`을 만들지 않는다. 부피 · 크기 · 면적 · 방향을 못 재거나 메시를 고치지 못해 **금액을 낼 수 없는 품목은 그대로 운영자 확인**(`ANALYSIS_FAILED`·`COMPLEX_MODEL`)으로 간다. 이미 계산해 저장한 견적(`dfm_results`)은 바뀌지 않고, 바꾼 뒤 새로 계산하는 견적부터 적용된다. 고객 선택에서 나온 사유(고액 · 수량 · 납기 등)는 그대로다. 관리 화면은 끌 때 확인 창으로 한 번 묻고(켜기는 바로), 꺼져 있는 동안 백오피스 모든 화면 위에 알림을 보인다(`GET /admin/master-mode/dfm-check`, 관리자에게는 마스터 모드로 가는 링크). 장비 크기(`BUILD_VOLUME`)도 끄면 통과로 두는 것은 시연용 결정이다(MR !480 리뷰).

## 15. 작품 안내·주문

구현: S15P31D110-304(음성 안내), S15P31D110-359(사진·3D 모델·주문하기), S15P31D110-374(작가). 정의서 밖 추가 기능이다. 작품마다 번호(1~9999)를 정해 두고, 방문자가 번호를 입력하거나 말하면 운영자가 올린 녹음(MP3)과 설명 글을 들려준다. 작품 사진 1장과 3D 모델을 보여주고, 회원 고객은 운영자가 정한 기본 조건으로 바로 견적을 만들 수 있다. 테이블은 [ERD 11장](./erd.md#11-작품-안내주문).

- 작품 파일(음성·사진·모델)은 우리 서버를 거치지 않는다. 올릴 때는 서명 PUT으로 저장소에 바로 올리고, 들을 때는 5분짜리 서명 GET 주소를 `<audio>`에 넣는다(3장 업로드와 같은 방식).
- 번호 음성 인식(예: "십이 번" → 12)은 FE가 브라우저 기능으로 한다. 서버는 숫자만 받는다.

### `GET /exhibits` — 작품 목록

로그인 없이 누구나 부른다. 숨긴 작품을 빼고 번호순으로 `{ items: [{ number, title, artist, imageUrl, orderable }] }`. `imageUrl`은 5분짜리 사진 주소(없으면 `null`), `orderable`은 아래 주문하기를 부를 수 있는지다. 쪽 나누기는 없다.

**에러**: `429 RATE_LIMITED` (번호 조회와 같은 IP당 1분 600회) · `503 STORAGE_UNAVAILABLE`

### `GET /exhibits/{number}` — 번호로 듣기·보기

로그인 없이 누구나 부른다. `number`는 1~9999 숫자(앞자리 0 허용: `007` = 7). `1e3`·`0x10`·소수·음수는 400.

**응답 200**: `{ number, title, artist, description, audioUrl, imageUrl, modelUrl, modelFormat, orderable }`. `artist`는 작가이며 작자 미상이면 `null`. `audioUrl`은 5분짜리 재생 주소이며, 음성을 아직 안 올렸으면 `null`(설명 글만 보여주고 화면 낭독기가 읽게 한다). `imageUrl`·`modelUrl`도 5분짜리 주소이고 없으면 `null`. `modelUrl`은 저작권 확인(`rightsConfirmedAt`)이 있을 때만 주고, 확인 전·취소 뒤에는 `null`이다. 로그인 없이 번호만으로 부르므로 **출력용 원본이 아니라 작품 분석이 만든 화면용 미리보기 메시**(10만 면 이하 binary STL, 약 5MB)를 주고, 분석이 아직 없거나 메시가 없으면 `null`이다(S15P31D110-452). 작품 분석은 운영자가 모델을 올리거나 작품을 저장할 때 모델과 저작권 확인이 있으면 돈다(기본 조건이 없어도). `modelFormat`은 지금 늘 `STL`(`modelUrl`이 `null`이면 `null`)이며 단위는 mm다. 미리보기 메시는 바운딩 박스 중심을 원점으로 옮겨 저장한다. 주소가 만료된 뒤 다시 받으려면 이 API를 다시 부른다.

**에러**: `400 VALIDATION_FAILED` · `404 NOT_FOUND` (없는 번호와 숨긴 작품은 같은 응답) · `429 RATE_LIMITED` (목록과 같은 IP당 1분 600회. 전시장 관람객은 같은 IP를 나눠 쓴다) · `503 STORAGE_UNAVAILABLE`

### `GET /exhibits/{number}/donation-estimate` — 기본 조건 기부 금액

로그인 없이 작품의 기본 제작 조건(재질·후공정·적층 높이), 수량 1개로 현재 견적 엔진을 계산한다. 일반 견적의 미리보기와 같은 현재 정책·DFM·RAG·반올림·부가세를 사용한다. 견적·주문·기부 접수는 생성하지 않는다.

**응답 200**은 다음 중 하나다.

- `{ status: "READY", amountKrw, quantity: 1, vatIncluded: true, materialName, finishNames, layerHeightMm }`: `amountKrw`는 부가세 포함 합계(원). 원가·파일/개인 견적 식별자·RAG 이력은 공개하지 않는다.
- `{ status: "PREPARING" }`: 모델 분석 중. 잠시 후 다시 조회한다.
- `{ status: "UNAVAILABLE", reason }`: `MODEL_MISSING`(모델 없음), `CONDITIONS_UNAVAILABLE`(기본 조건·저작권 확인이 없거나 현재 정책에 맞지 않음), `ANALYSIS_REQUIRED`(분석 준비·재분석 필요), `REVIEW_REQUIRED`(자동으로 금액을 정할 수 없어 검토 필요). 0원으로 대체하지 않는다.

운영자가 작품을 저장해 제작 가능한 상태가 되면, 모델을 운영자 소유의 별도 분석 파일로 복사해 기존 분석 큐에 넣는다. 동일 모델은 한 번만 준비하며 공개 조회는 분석 작업을 만들지 않는다. 기존 작품은 운영 화면에서 정보를 한 번 저장해 준비한다. 모델을 교체하면 새 모델을 분석하며 이전 모델 금액을 재사용하지 않는다.

**에러**: `400 VALIDATION_FAILED` · `404 NOT_FOUND`(없는 번호와 숨긴 작품은 같은 응답) · `429 RATE_LIMITED`(공개 목록·상세와 같은 IP 한도) · `503 POLICY_UNAVAILABLE`

### `POST /exhibits/{number}/quote` — 주문하기 (회원 고객)

본문 없음. 운영자 기본 조건(재질·후공정·적층 높이, 수량 1)으로 `DRAFT` 견적을 만든다. **응답 201**은 `POST /quotes`와 같다. 다음은 기존 흐름 그대로다: 품목 파일 분석이 끝나면 견적 받기(`POST /quotes/{quoteNo}/finalize`)를 부르고, 고객은 그 전에 `DRAFT` 옵션을 바꿀 수 있다.

- 작품 모델을 고객 본인의 `MODEL` 파일(단위 mm, 이름 `exhibit-{번호}.stl|obj`)로 복사하고 업로드 완료와 같은 형상 분석을 건다(3D 작업 결과 등록과 같은 방식). 같은 작품의 같은 모델을 복사해 둔 파일이 있으면 다시 쓴다(동시에 눌러도 하나). 운영자가 모델을 바꾸면 새로 복사한다.
- 출력 크기는 모델 파일 크기(mm) 그대로다. 견적에 크기 조절은 없다.
- 견적 생성은 `POST /quotes`와 같은 검사·한도를 거친다. 단가 정책이 바뀌어 기본 조건이 맞지 않으면 `400`(이때 복사한 파일은 남고 다음 요청이 다시 쓴다). 운영자가 기본 조건을 고쳐야 한다.

**에러**: `401 LOGIN_REQUIRED`·`UNAUTHORIZED` (비회원 불가) · `403 FORBIDDEN` (고객이 아님) · `400 VALIDATION_FAILED` (번호 모양·기본 조건이 지금 정책에 안 맞음) · `400 MATERIAL_FINISH_INCOMPATIBLE` · `404 NOT_FOUND` (없거나 숨긴 번호) · `409 EXHIBIT_NOT_ORDERABLE` (모델·기본 조건·저작권 확인이 없거나 저장소에 모델이 없음) · `429 RATE_LIMITED` (견적 한도) · `503 STORAGE_UNAVAILABLE`

### 운영자 작품 관리 (`OPERATOR`·`ADMIN`)

| API | 하는 일 |
|---|---|
| `GET /admin/exhibits` | 전체 목록(숨긴 작품 포함, 번호순). 항목은 `{ exhibitId, number, title, artist, description, hasAudio, hasImage, hasModel, quoteDefaults, rightsNote, rightsConfirmedAt, orderable, hidden, updatedAt }` |
| `POST /admin/exhibits` | 등록 `{ number, title, artist?, description }` → `201`. 제목 1~200자, 작가 1~100자(빼거나 `null`이면 작자 미상), 설명 1~5000자(앞뒤 공백 제거) |
| `PATCH /admin/exhibits/{exhibitId}` | 보낸 값만 수정 `{ number?, title?, artist?, description?, hidden?, quoteDefaults?, rightsNote? }`. `artist: null`이면 작가를 지운다. `hidden: true`면 숨김, `false`면 다시 보임. 빈 본문은 400 |
| `POST /admin/exhibits/{exhibitId}/audio-url` | `{ contentType: "audio/mpeg", sizeBytes }` → `201 { uploadKey, uploadUrl, contentType, expiresAt }`. 형식·크기를 서명에 고정한 5분짜리 PUT 주소 |
| `POST /admin/exhibits/{exhibitId}/audio/complete` | `{ uploadKey }` → `200`. 올라간 객체의 형식·크기를 확인하고 작품에 연결한다. 이전 음성은 바로 교체 |
| `POST /admin/exhibits/{exhibitId}/image-url` · `…/image/complete` | 사진 1장. 음성과 같은 방식. `image/jpeg`·`image/png`·`image/webp`, 10MB 이하 |
| `POST /admin/exhibits/{exhibitId}/model-url` · `…/model/complete` | 3D 모델. 음성과 같은 방식. `model/stl`·`model/obj`, 100MB 이하. **원하는 출력 크기(mm)로 만든 모델을 올린다** |

- 작품은 지우지 않고 숨긴다. 숨긴 작품의 번호도 다른 작품이 쓸 수 없다(`409 EXHIBIT_NUMBER_TAKEN`). 번호 중복은 DB unique로 막아 동시 등록도 하나만 성공한다.
- `quoteDefaults`: `{ materialCode, finishCodes?, layerHeightMm? }`(수량은 늘 1). 저장할 때 지금 단가 정책으로 검사한다(`POST /quotes` 품목 옵션과 같은 규칙: 안 맞으면 `400 VALIDATION_FAILED`·`MATERIAL_FINISH_INCOMPATIBLE`). 필수 후공정은 빼고 저장한다 → 응답의 `quoteDefaults.finishCodes`에는 보낸 필수 후공정이 없다(예: `['BASIC']`만 보내면 `[]`). 견적을 만들 때 다시 자동으로 붙는다. `layerHeightMm`을 빼면 장비 기본값. `null`이면 지운다.
- `rightsNote`: 저작권 확인 근거(작가·사망 연도, 사진·모델 출처와 라이선스 등, 1~2000자). 적으면 확인 시각(`rightsConfirmedAt`)을 기록하고, `null`이면 확인을 취소한다. 저작권이 끝났는지는 서버가 판단하지 않는다. 작품이 공공 영역이어도 사진·3D 스캔에는 따로 권리가 있을 수 있다.
- `orderable`: 숨기지 않았고 모델·기본 조건·저작권 확인이 모두 있으면 `true`. 이때만 주문하기가 열린다.
- 음성은 MP3만, 20MB 이하. `audio-url`에서 MP3가 아니면 `400 VALIDATION_FAILED`, 20MB를 넘으면 `413 FILE_TOO_LARGE`.
- `complete`: PUT이 안 끝났으면 `409 UPLOAD_NOT_FOUND`(같은 주소로 다시 PUT하거나 새로 받는다), 올라간 객체가 MP3가 아니면 `400 UNSUPPORTED_FILE_FORMAT`, 20MB를 넘으면 `413 FILE_TOO_LARGE`. 이때는 연결하지 않는다. `uploadKey`가 `exhibits/<32자리 16진수>.mp3` 모양이 아니면 `400 VALIDATION_FAILED`. 사진·모델도 같고, 키 확장자는 각각 `jpg|png|webp`·`stl|obj`다(다른 종류의 키는 연결할 수 없다).
- 연결하지 않은 업로드와 교체된 옛 작품 파일은 저장소에 남는다(고아 정리 대상 아님). 고객에게 복사한 모델은 고객 파일이라 따로 지워진다.

**에러 (공통)**: `401 LOGIN_REQUIRED`·`UNAUTHORIZED` · `403 FORBIDDEN` (고객) · `404 NOT_FOUND` (없는 `exhibitId`)
