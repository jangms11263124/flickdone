# 모듈 3. 주문 관리 — 결정 기록

> **이력 문서 (2026-10-19 `history/`로 이동)**: 본문은 당시 결정 과정이며 지금 설계와 반대인 곳이 많습니다. 구현 기준은 [ERD](../erd.md)·[API](../api.md)·[계산 공식](../pricing-formula.md)만 봅니다.

> 이 문서는 **결정 기록**입니다. 2026-10-15 팀 리뷰 반영 이후의 최신 설계는 [ERD](../erd.md)와 [API](../api.md) 문서를 기준으로 봅니다. 업무 규칙 결정(R1~R4)과 기업 승인 필요 항목은 [ERD 0장](../erd.md#0-결정-사항승인-필요-항목) 참고.

> **변경 (2026-10-19, 정의서 우선 재정렬)**: 회사가 팀 결정 32개에 피드백을 준 뒤, 회사 승인 없이 정의서와 다르게 했던 것을 정의서로 되돌렸습니다 — 견적서 1장 = 품목 여러 개(`quote_items`, 장바구니 = `DRAFT` 견적의 품목, `cart_items` 없음), 견적 상태는 8.1의 6개만, 제작 상태는 주문 단위(품목 상태·`productionAttemptNo` 없음), MES 계약은 9.4 그대로, 임베딩은 `print_history.embedding` 컬럼, 300만 원은 견적서 합계로 견적 단계 검토(R3 삭제). 아래 내용 중 이와 다른 부분은 이력일 뿐이며 최신 규칙은 [ERD 0장](../erd.md#0-결정-사항승인-필요-항목)을 봅니다.

- 범위: F3-01 ~ F3-08, 8장 상태 모델, 8.4 결제. 3-A 회원·주문·상태(확정), 3-B 결제 기록·외부 연동·알림(확정)
- 전제: 확정된 견적서를 골라 구매하면 주문 1건이 생성됨 ([모듈 1](./module-1-order-intake.md))

> **변경 (2026-10-15, R1)**: 결제 흐름을 정의서 8.4로 변경 — 주문 생성 시 `UNPAID` → 운영자 결제 확인 → `PAID`. 아래 결정 1(구매할 때 결제), 2(모의 결제), 5(자동 전액 환불)는 이 결정으로 대체됨

> **변경 (2026-10-15, R3)**: 300만 원 이상 합산 구매는 `review_flags` 표시만이 아니라, 운영자가 주문 검토를 시작한 뒤에만 결제 확인·제작 투입 가능

## 3-A. 회원·주문·상태

### 결정 사항

1. **결제는 구매할 때**. 결제가 완료되어야 주문이 생성됨 → 미결제 주문이 생기지 않음 (2026-10-14)
2. **MVP 결제는 모의 결제**: "결제하기"를 누르면 바로 결제 완료 처리. `PaymentProvider` 인터페이스로 분리해 P2에서 실제 PG 테스트 모드로 교체 (2026-10-14)
3. **구매 1번 = 주문 1건, 견적서 1장 = 주문 품목 1개** (2026-10-14)
   - 구매 API 하나(`POST /orders`)가 구매할 견적서 목록을 받음 → 바로 구매(1장), 장바구니 일부 구매(체크한 것), 장바구니 전체 구매를 모두 처리
   - 장바구니에 있던 견적서를 사면 장바구니에서 자동으로 빠짐 (`cart_items.purchased_at`)
   - 최소 주문 금액은 주문 1건 단위 → 2만 원 미만이면 구매 불가. 화면에서 미리 안내
4. **구매할 때 확인하는 주문 전체 규칙** (2026-10-14)
   - 견적서가 모두 `QUOTED`이고 만료되지 않았는지 확인
   - 최소 주문 금액 2만 원: 합계가 모자라면 **주문 불가** → `MINIMUM_ORDER_NOT_MET` (팀 결정)
   - 합계는 100원 단위로 1번만 반올림 (팀 결정)
   - 합계 300만 원 이상: 결제는 받고 `review_flags`에 표시 → 주문 검토(`REVIEWING`)에서 운영자가 반드시 확인
5. **취소·반려 시 환불: 회사 답변 대기 (C3)**. 답변 전 임시 기본값은 자동 전액 환불 (2026-10-14)
   - 고객 취소(`RECEIVED`·`REVIEWING`에서만, `PRINTING` 이후 취소 불가)와 운영자 반려 모두, 상태 전이와 같은 트랜잭션에서 전액 환불 처리 → `payment_status = REFUNDED`
   - MVP는 모의 결제라 즉시 환불 완료. 실제 PG 연동(P2) 시 `PaymentProvider.refund()` 호출로 교체
6. **상태 관리 단위는 단계별로 다름** (2026-10-14, 정의서는 주문 단위만 규정 → 멘토 공유 필요)

| 단계 | 관리 단위 | 상태 |
|---|---|---|
| 접수·검토 | 주문 | `RECEIVED` → `REVIEWING` |
| 제작 | **품목** | `QUEUED` → `PRINTING` → `COMPLETED`, 되돌림 `PRINTING/COMPLETED → QUEUED` |
| 출고 | 주문 | `SHIPPED` (모든 품목 `COMPLETED`일 때만) |
| 취소·반려 | 주문 | `CANCELLED`, `REJECTED` (부분 취소 없음) |

- 제작 단계의 주문 상태 요약 규칙: 품목이 모두 `QUEUED`면 `QUEUED`, 모두 `COMPLETED`면 `COMPLETED`(이때만 출고 가능), 섞여 있으면 `PRINTING`
- 비교 검토한 대안: 주문 단위만(정의서, 일부 품목 재제작 기록 불가), 전부 품목 단위(부분 취소·환불·배송까지 필요) → 혼합 방식 채택
- 재제작 횟수는 품목별로 기록. 재제작 비용·지연은 고객에게 전가하지 않음 (팀 결정)
- 주문 검토(`REVIEWING`)를 모든 주문에 필수로 둘지는 회사 답변 대기 (C1)
- **외부 시스템(MES) 호출 규칙** (팀 결정)
  - 되돌림과 규칙에 없는 전이는 모두 거부 → `INVALID_STATUS_TRANSITION`. 중간 단계를 자동으로 끼워 넣지 않음
  - 같은 `Idempotency-Key`로 다시 오면 처음 응답을 그대로 반환
  - `occurredAt`이 현재 상태보다 과거인 이벤트는 이력에는 기록하되 현재 상태는 바꾸지 않음

### 테이블

| 테이블 | 핵심 컬럼 |
|---|---|
| `users` | `public_id`, `email`, `password_hash`, `name`, `company_name`, `role`(CUSTOMER/OPERATOR/ADMIN), `deleted_at` |
| `refresh_tokens` | `user_id`, `token_hash`, `expires_at`, `revoked_at` |
| `orders` | `order_no`, `customer_id`, `status`(캐시), `payment_status`, `items_total_krw`, `total_krw`, `vat_krw`, `review_flags`(jsonb), `lead_time_business_days` |
| `order_items` | `item_no`, `order_id`, `quote_id`, `quote_revision_id`, `file_id`, `material_code`, `quantity`, `unit_price`, `line_total`, `status`, `remake_count`, `external_ref` |
| `order_status_events` | `order_id`, `order_item_id`(비어 있으면 주문 이벤트), `seq`, `from_status`, `to_status`, `is_rollback`, `reason`, `actor_type`, `actor_user_id`, `occurred_at`, `recorded_at` — append-only, UPDATE/DELETE는 DB 트리거로 차단 |

- `order_items`는 구매한 견적서의 리비전에서 값을 복사. 통계는 이 테이블 기준
- 주문의 예상 납기는 품목 중 가장 긴 값

### API (확정 2026-10-14)

**회원**

| 메서드 | 경로 | 설명 | 권한 | 우선 |
|---|---|---|---|---|
| POST | `/auth/signup` | 이메일·비밀번호·이름·회사명 가입. 역할은 CUSTOMER 고정 | 공개 | P0 |
| POST | `/auth/login` | accessToken 발급(15분), refresh 토큰은 httpOnly 쿠키 | 공개 | P0 |
| POST | `/auth/refresh` | accessToken 재발급 (refresh 토큰 교체) | 공개 | P0 |
| POST | `/auth/logout` | refresh 토큰 폐기 | 고객·운영자·관리자 | P0 |
| GET | `/me` | 내 정보 | 고객·운영자·관리자 | P0 |
| PATCH | `/me` | 정보 수정 | 고객·운영자·관리자 | P1 |
| DELETE | `/me` | 탈퇴 (개인정보 익명화, 주문 기록 유지) | 고객 | P1 |
| POST | `/auth/password-reset` | 비밀번호 재설정 | 공개 | P1 |

**구매·주문 조회**

| 메서드 | 경로 | 설명 | 권한 |
|---|---|---|---|
| POST | `/orders` | `{ quoteNos, paymentMethod: "MOCK" }` → 규칙 확인 → 모의 결제 → 주문 1건 생성. 바로 구매·장바구니 구매 공용 | 고객 |
| GET | `/orders` | 고객: 내 주문 / 운영자: 전체 (상태·기간 필터) | 고객·운영자 |
| GET | `/orders/{orderNo}` | 주문 상세 + 품목별 제작 상태 | 고객·운영자·외부 |
| GET | `/orders/{orderNo}/status-events` | 상태 이력 타임라인 (주문·품목 이벤트) | 고객·운영자·외부 |
| POST | `/orders/{orderNo}/reorder` | 같은 파일·옵션으로 새 견적 (현재 정책으로 재계산) | 고객 (P1) |
| GET | `/orders/{orderNo}/pdf` | 주문서 PDF | 고객·운영자 (P1) |

**상태 변경**

| 메서드 | 경로 | 설명 | 권한 |
|---|---|---|---|
| POST | `/orders/{orderNo}/status-events` | 주문 단위: 검토 시작, 제작 투입, 출고, 취소, 반려 | 고객(취소만)·운영자·외부 |
| POST | `/orders/{orderNo}/items/{itemNo}/status-events` | 품목 단위: 출력 시작, 완료, 재제작 | 운영자·외부 |

```json
POST /orders
{ "quoteNos": ["Q-261020-0007", "Q-261020-0009"], "paymentMethod": "MOCK" }

{
  "orderNo": "ORD-261020-0003",
  "status": "RECEIVED",
  "paymentStatus": "PAID",
  "total": 460400,
  "totalWithVat": 506440,
  "items": [
    { "itemNo": "ORD-261020-0003-01", "quoteNo": "Q-261020-0007" },
    { "itemNo": "ORD-261020-0003-02", "quoteNo": "Q-261020-0009" }
  ]
}
```

## 3-B. 결제 기록·외부 연동·알림 (확정)

### 결정 사항

1. 결제·환불은 `payments`에 행을 추가하는 방식으로 기록. 환불도 기존 행을 고치지 않고 `kind = REFUND` 행 추가 (2026-10-14)
2. 외부 시스템(MES) 토큰은 관리자가 발급하고 원본은 발급 시 1회만 노출. DB에는 해시만 저장 (2026-10-14)
3. 중복 요청 방지 키는 일정 기간(예: 7일) 보관 후 정리 (2026-10-14)
4. 견적번호·주문번호는 **DB 시퀀스로 발번하고 KST 자정에 초기화** (팀 결정). 별도 발번 테이블 없음
5. **알림은 이메일만** (F3-08, P1). 대상: 주문 접수, 견적 검토 결과, 상태 변경, 환불. 개발 환경은 로컬 메일 수집기(Mailpit 등) 사용. 웹 푸시는 하지 않음 (2026-10-14)

### 테이블

| 테이블 | 핵심 컬럼 |
|---|---|
| `payments` | `order_id`, `kind`(PAYMENT/REFUND), `provider`(MOCK), `amount_krw`, `status`, `provider_ref`, `occurred_at` |
| `service_clients` | `public_id`, `name`, `token_hash`, `scopes`, `active`, `revoked_at` |
| `idempotency_keys` | `service_client_id`, `key`, `request_hash`, `response_status`, `response_body`, `created_at` |
| `notifications` | `user_id`, `order_id`, `channel`(EMAIL), `template`, `status`(PENDING/SENT/FAILED), `sent_at` |

### API (확정 2026-10-14)

**외부 시스템 토큰 관리**

| 메서드 | 경로 | 설명 | 권한 |
|---|---|---|---|
| POST | `/admin/service-clients` | MES용 토큰 발급. 토큰 원본은 이 응답에서 1회만 노출 | 관리자 |
| GET | `/admin/service-clients` | 발급 목록 (토큰 값 제외) | 관리자 |
| POST | `/admin/service-clients/{clientId}/revoke` | 토큰 폐기 | 관리자 |

**MES 연동**

| 메서드 | 경로 | 설명 | 권한 |
|---|---|---|---|
| GET | `/orders?itemStatus=QUEUED` | 제작 대기 품목이 있는 주문 조회 (재제작으로 돌아온 품목 포함) | 외부 |
| POST | `/orders/{orderNo}/status-events` | 주문 단위 전이 (3-A와 같은 API) | 외부 |
| POST | `/orders/{orderNo}/items/{itemNo}/status-events` | 품목 단위 전이 (3-A와 같은 API) | 외부 |

- **MES가 새 주문을 아는 방법: MES가 주기적으로 조회(pull)** (2026-10-14, 멘토 확인 전 기본값). 웹훅 방식은 쓰지 않음
- 외부 호출은 `Idempotency-Key` 필수

| 상황 | 응답 |
|---|---|
| 처음 요청 | `201` 처리 결과 |
| 같은 키 + 같은 내용 | `201` 처음 응답 그대로 (두 번 처리 안 함) |
| 같은 키 + 다른 내용 | `409 IDEMPOTENCY_KEY_REUSED` |
| 키 없음 | `400 IDEMPOTENCY_KEY_REQUIRED` |

- 과제 기간에는 스텁 스크립트로 MES 호출 시나리오를 시연 (조회 → 출력 시작 → 완료)

**결제 기록**

| 메서드 | 경로 | 설명 | 권한 |
|---|---|---|---|
| GET | `/orders/{orderNo}/payments` | 결제·환불 내역 | 고객(본인)·운영자 |

**알림**: 공개 API 없음. 주문 접수, 견적 검토 결과, 상태 변경, 환불 이벤트가 생기면 서버가 이메일 발송
