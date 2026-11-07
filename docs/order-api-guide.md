# 프론트 주문 API 연동 가이드

적용 범위: 조회는 Jira `S15P31D110-42`, 수동 환불 완료는 `S15P31D110-148`을 포함한 백엔드 빌드. 머지 전 신규 기능은 해당 feature 브랜치의 서버에서 사용할 수 있다. 배포 환경의 실제 반영 여부는 별도로 확인한다.

기업 요구사항 정의서 v1.1이 최우선이다. 전체 설계는 [API 설계서](./api.md), 실제 요청·응답 스키마는 서버의 `/api/docs`·`/api/docs-json`이 기준이다. 정렬·페이지·검색·납기 필터의 세부 방식은 이번에 협의한 구현 계약이며 기업이 직접 지정한 방식은 아니다.

자동 생성된 OpenAPI가 상위 요구사항을 바꾸는 근거는 아니다. 불일치가 발견되면 기업 요구사항·합의 명세에 맞춰 코드를 수정한다.

## 1. 이 문서에서 다루는 API

기본 경로는 `/api/v1`이다.

| 기능                | 경로                                      | 구현 범위                                    |
| ------------------- | ----------------------------------------- | -------------------------------------------- |
| 주문 생성           | `POST /orders`                            | 기존 구현. 고객이 확정 견적으로 주문         |
| 주문 검토·제작 대기 | `POST /orders/{orderNo}/status-events`    | 기존 구현. 직원의 REVIEWING·최초 QUEUED 전이 |
| 수동 입금 확인      | `POST /orders/{orderNo}/payments/confirm` | 기존 구현. ORDER 대금 확인                   |
| 결제·환불 기록 조회 | `GET /orders/{orderNo}/payments`          | 기존 구현. DB에 기록된 내역 조회             |
| 수동 환불 완료      | `POST /orders/{orderNo}/payments/refund-complete` | Jira 148 추가. 외부 전액 환불 기록 |
| 주문 목록           | `GET /orders`                             | Jira 42 구현                                 |
| 주문 상세           | `GET /orders/{orderNo}`                   | Jira 42 구현                                 |
| 상태 이력           | `GET /orders/{orderNo}/status-events`     | Jira 42 구현                                 |

고객 취소·반려·제작·재제작 전이의 상세 규칙은 [API 설계서 7장](./api.md)을 참고한다. 환불 대기 **조회**, 외부에서 실제 송금하는 **환불 실행**, 서버의 **완료 기록**은 구분한다. 이 문서의 환불 API는 마지막 완료 기록을 담당한다.

## 2. 공통 호출·인증

- FE는 `@/lib/api`의 `apiRequest`를 사용한다. 메모리의 access token을 붙이고 만료 시 갱신한다.
- 가입·로그인·refresh·logout에는 `X-Requested-With: XMLHttpRequest`가 필요하다. 기존 FE 공통 `send()`가 이를 붙인다(Auth 134).
- 로컬은 Next.js 3001에서 같은 출처 `/api/v1`로 호출하고 프록시가 NestJS 3000에 전달한다.
- CUSTOMER는 본인 주문만, OPERATOR·ADMIN은 전체 권한 범위에서 조회한다. 목록 기본 필터는 조회 권한 자체를 줄이지 않는다.
- 토큰·고객 역할을 요청 본문이나 임의 사용자 헤더로 지정하지 않는다.
- 타인 주문·없는 주문·MES 범위 밖 주문은 동일한 `404 NOT_FOUND`다.
- 내부 UUID·저장소 키·토큰은 응답하지 않는다. 금액은 정수 원+currency, 시각은 UTC ISO, 길이는 mm다.

## 3. 주문 목록

`GET /orders`

| 쿼리          | 기본값·범위                                 | 설명                                                    |
| ------------- | ------------------------------------------- | ------------------------------------------------------- |
| page          | 1 이상, 기본 1                              | 페이지                                                  |
| size          | 1~100, 기본 20                              | 페이지당 주문 수                                        |
| status        | 주문 상태 또는 ALL                          | 직원 생략 시 진행할 5개 상태, 고객·MES 생략 시 전체     |
| paymentStatus | UNPAID / PAID / REFUND_REQUESTED / REFUNDED | 회원 전용. MES는 403                                    |
| from / to     | YYYY-MM-DD                                  | 주문 생성일의 KST 양 끝 날짜 포함. 한쪽만 지정 가능     |
| q             | 최대 128자                                  | 주문·품목 번호 부분 검색. 대소문자 무시, 앞뒤 공백 제거 |
| email         | 정규화 후 1~255자, 내부 공백 불가           | 직원 전용 이메일 접두어 검색. 고객·MES는 403            |
| due           | UPCOMING / OVERDUE / UNSPECIFIED / ALL      | 납기 구분                                               |

`q`의 `%`·`_`는 SQL 와일드카드가 아니라 일반 문자다. 여러 품목이 일치해도 주문은 한 번만 반환한다. 파일명·고객 이름 검색은 제공하지 않는다.

`email`은 현재 회원정보에서 입력 문자열로 **시작하는 이메일**을 가진 고객의 주문을 찾는다. 앞뒤 공백과 영문 대소문자를 무시하며 미완성 주소도 허용한다. 여러 고객의 주문이 함께 나올 수 있고, 완성된 이메일도 접두어로 취급한다. 목록 응답에 고객 개인정보를 추가하지 않으며, 고객 후보 자동완성 API를 별도로 제공하는 것은 아니다.

예를 들어 `a@example.invalid`, `apple@example.invalid`, `appreciate@example.invalid`, `b@example.invalid` 고객에게 주문이 하나씩 있다면 다음과 같다. 이 예시는 상태·납기 조건을 `ALL`로 해제한 결과다.

| email 입력 | 일치하는 고객의 이메일                                               | 주문 수 |
| ---------- | -------------------------------------------------------------------- | ------- |
| a          | a@example.invalid, apple@example.invalid, appreciate@example.invalid | 3       |
| ap         | apple@example.invalid, appreciate@example.invalid                    | 2       |
| appr       | appreciate@example.invalid                                           | 1       |
| ppl        | 없음: 문자열 중간 일치는 아님                                        | 0       |

- 검색어가 비어 있으면 `email` 매개변수를 생략한다. `email=`·공백뿐인 값·내부 공백·255자 초과·같은 매개변수 반복 전송은 400이다.
- `%`·`_`·`!`는 SQL 와일드카드가 아닌 일반 문자로 검색한다. 검색어를 SQL에 직접 연결하지 않는다.
- 직원이 일치하는 주문 없이 검색하면 200의 빈 목록을 받는다. 고객·MES는 유효한 검색 문자열의 존재 여부와 관계없이 403이다.
- 이메일도 나머지 필터와 AND로 적용된다. 지난 납기·취소·출고 주문까지 찾으려면 `status=ALL&due=ALL`을 함께 보낸다.
- `+` 등이 변형되지 않도록 기존 `apiRequest`의 `query`를 사용한다. 내부에서 `URLSearchParams`로 인코딩하므로 직접 이중 인코딩하지 않는다.

### 입력하면서 검색하는 FE 연동

이번 범위는 백엔드와 연동 가이드이며 주문 화면은 별도 구현한다. 화면에서는 아래 순서로 연결한다.

1. 검색창은 미완성 주소를 허용하는 일반 텍스트 입력을 사용한다. 완성된 이메일 형식 검사로 `a`·`ap` 요청을 막지 않는다.
2. 입력이 바뀔 때마다 요청 순번을 즉시 증가시키고, 이전 타이머와 `AbortController` 요청을 취소한다. 페이지는 1로 되돌린다.
3. 마지막 입력 후 **300ms** 동안 새 입력이 없으면 조회한다(debounce). 빈 값이면 이메일 조건을 생략해 목록을 다시 조회한다. 내부 공백·255자 초과는 입력 오류로 안내한다.
4. 요청에 부여한 순번이 현재 순번과 같을 때만 결과·오류·로딩 상태를 화면에 반영한다. 취소만으로 이미 완료된 이전 응답이 덮어쓰는 상황을 모두 막을 수는 없다.
5. 상태·납기·기간 등 현재 화면 필터를 함께 유지한다. 아래 예시는 전체 이력 화면이므로 `ALL`이며, 기본 업무 화면에서 임의로 `ALL`로 바꾸지 않는다. 필터 변경 시에도 이전 요청을 무효화한다.
6. 화면이 닫히면 타이머와 요청을 정리한다. 취소 오류는 사용자 오류 메시지로 표시하지 않는다.

기존 공통 클라이언트를 사용하는 요청 함수 예시다. `OrderListResponse`는 해당 화면에서 OpenAPI 응답에 맞춰 정의하거나 생성한 타입으로 대체한다. debounce와 순번 검사는 이 함수를 호출하는 화면에서 처리한다.

```ts
import { apiRequest } from '@/lib/api';

async function fetchOrdersByEmailPrefix<OrderListResponse>(
  value: string,
  signal: AbortSignal,
): Promise<OrderListResponse> {
  return apiRequest<OrderListResponse>('/orders', {
    query: {
      email: value.trim() || undefined,
      page: 1,
      size: 20,
      status: 'ALL',
      due: 'ALL',
    },
    signal,
  });
}
```

`a`처럼 넓은 접두어는 여러 고객과 많은 주문을 찾을 수 있다. 20건 페이지와 전체 건수를 사용하며, 인덱스가 있어도 모든 검색의 응답 시간이 같다고 가정하지 않는다.

### 역할별 기본 목록

| 역할 | 기본 상태                                    | 기본 납기          | 정렬                                                                 |
| ---- | -------------------------------------------- | ------------------ | -------------------------------------------------------------------- |
| 고객 | 전체                                         | 전체               | createdAt 최신순                                                     |
| 직원 | RECEIVED·REVIEWING·QUEUED·PRINTING·COMPLETED | 오늘·이후 + 미입력 | 희망 납기 가까운 순, 미입력 마지막, 동일 납기는 먼저 접수순          |
| MES  | 전체                                         | 전체               | createdAt 최신순. 최초 제작 대기 진입 이력이 있는 주문으로 범위 강제 |

최종 동률은 orderNo로 결정한다. 희망 납기는 구매한 견적 리비전에 보존된 고객 요청이며 서비스가 약속한 납기와 다르다.

- `UPCOMING`: 한국 날짜 오늘·이후 또는 미입력. 직원 기본값.
- `OVERDUE`: 오늘 전 희망 납기.
- `UNSPECIFIED`: 희망 납기 미입력만.
- `ALL`: 납기 제한 없음. 고객·MES 기본값.
- `status=ALL`은 상태 필터 해제용 값이다. 새 주문 상태가 아니다.
- 필터는 AND로 결합한다. `status=ALL`만으로 납기 조건까지 해제되지 않는다.

### 화면별 호출

```text
고객 주문 이력      GET /orders
직원 기본 업무      GET /orders
직원 지난 납기      GET /orders?due=OVERDUE
직원 미입력 납기    GET /orders?due=UNSPECIFIED
직원 출고 이력 전체 GET /orders?status=SHIPPED&due=ALL
직원 전체 이력      GET /orders?status=ALL&due=ALL
직원 이메일 접두어 GET /orders?email=ap&status=ALL&due=ALL
직원 환불 대기      GET /orders?status=ALL&due=ALL&paymentStatus=REFUND_REQUESTED
직원 결제 완료 전체 GET /orders?status=ALL&due=ALL&paymentStatus=PAID
기간·검색 조합      GET /orders?from=2026-10-22&to=2026-10-24&q=0003
```

**환불 대기 목록은 정의서 F4-03·8.4의 P0다.** 취소·반려 주문 및 과거 납기도 포함해야 하므로 위 환불 대기 호출의 상태·납기 해제를 생략하지 않는다.

회원 목록 응답 예시(형식 설명용 데이터):

```json
{
  "items": [
    {
      "orderNo": "ORD-261022-0003",
      "status": "REVIEWING",
      "paymentStatus": "UNPAID",
      "chargeAmount": 29700,
      "currency": "KRW",
      "itemsCount": 2,
      "requestedDueDate": "2026-10-30",
      "remakeCount": 0,
      "createdAt": "2026-10-22T01:00:00.000Z"
    }
  ],
  "page": 1,
  "size": 20,
  "total": 1
}
```

itemsCount는 품목 줄 개수다. 수량의 합계가 아니다. 페이지가 비어도 200과 빈 items·전체 건수를 반환한다. 목록에는 품목 전체와 고객 연락 정보를 넣지 않는다. MES 목록은 결제·금액·통화 필드를 제외한다.

## 4. 주문 상세

`GET /orders/{orderNo}`는 단일 객체를 반환한다.

| 영역           | 주요 필드                                                                                                                                                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 식별·현재 상태 | orderNo, status, paymentStatus, remakeCount, quote: { quoteNo, revisionNo }                                                                                                                                                        |
| 진행 시각      | createdAt, updatedAt, statusOccurredAt, productionStartedAt, printingStartedAt                                                                                                                                                     |
| 금액           | itemsTotal, total, vat, vatRate, chargeAmount, currency                                                                                                                                                                            |
| 제작·검토      | unit: MM, itemsCount, requestedDueDate, leadTimeBusinessDays, reviewFlags, dfmWarnAcknowledgedAt                                                                                                                                   |
| 재제작         | remakeCharge: { totalKrw, vatKrw, paidKrw, pending, dueDate }                                                                                                                                                                      |
| 품목           | items[]: itemNo, fileName, materialCode, quantity, layerHeightMm, finishCodes, orientation, requestedDueDate, remakeCount, acknowledgedWarnRules, externalRef, unitPrice, quantityDiscountRate, lineFixedCost, lineTotal, currency |
| 직원만         | customer: { publicId, name, email, phone }                                                                                                                                                                                         |

- total은 공급가, vat는 부가세, chargeAmount는 둘의 합이다. 출력 금액을 FE에서 새 견적처럼 재산정하지 않는다.
- 품목은 주문 시 복사한 스냅샷이다. 현재 견적 초안의 수량·재질로 덮어쓰지 않는다.
- 고객 응답에는 customer 키가 없다. 직원 응답의 선택 정보(name/phone)는 미입력일 때 null, 이메일은 계정 필수 문자열이다.
- YYYY-MM-DD는 날짜로 표시하고, UTC 시각은 화면 시간대로 변환한다.
- remakeCharge.paidKrw는 성공한 REMAKE PAYMENT 합계이며 실패 결제·ORDER 대금은 제외한다. pending은 추가 청구 공급가+VAT의 미납 여부다.
- remakeCharge.dueDate는 마지막 적용 고객 귀책 되돌림의 새 예상 납기다. 목록 정렬에 사용하는 초기 희망 납기를 자동 대체하지 않는다.

## 5. 상태 이력과 화면 갱신

`GET /orders/{orderNo}/status-events?page=1&size=20`

- `{ items, page, size, total }`, size 최대 100.
- seq 오름차순으로 오래된 기록부터 제공한다. 실제 발생 occurredAt과 서버 기록 recordedAt을 구분한다.
- 항목에는 seq, fromStatus, toStatus, applied, notAppliedReason, isRollback, rollbackItemNos, reason, actorType, source, occurredAt, recordedAt, fault, remakeChargeKrw, remakeDueDate가 포함된다.
- applied=false 이벤트는 이력에만 기록된 중복·지연 보고다. 이를 현재 주문 상태로 적용하지 않는다.
- 작업자는 CUSTOMER / OPERATOR / SYSTEM / EXTERNAL 및 WEB / MES로 구분하며 개인 작업자 UUID를 제공하지 않는다.
- 페이지 버튼·무한 스크롤·더보기 중 화면 방식은 아직 FE와 결정하지 않았다. 동일 page/size API를 사용할 수 있다.

| 성공한 쓰기    | 갱신할 조회                    |
| -------------- | ------------------------------ |
| 주문 생성      | 반환 orderNo로 상세, 고객 목록 |
| 검토·제작 대기 | 상세·상태 이력·직원 목록       |
| 수동 입금 확인 | 상세·결제 내역·직원 목록       |
| 수동 환불 완료 | 상세·결제 내역·환불 대기 목록 |

과거 멱등성 응답은 당시 결과다. 최신 상태를 덮어쓰지 말고 상세를 다시 조회한다. POST /orders에는 Idempotency-Key가 필수이며, 직원 상태·결제 변경에도 동작별 키를 생성해 같은 요청 재시도까지 유지하는 것을 권장한다. 같은 키로 다른 본문을 보내면 409 IDEMPOTENCY_KEY_REUSED다.

입금 확인은 결제 상태를 PAID로 바꾸고 주문 상태는 유지한다. 제작 대기 전환은 별도 요청이다.

## 6. MES 응답 제한

PRODUCTION_READ 서비스 토큰이 필요하다. 최초 제작 대기 진입 이후 주문만 조회하며 취소 후에도 범위를 유지한다. 쿼리로 이 범위를 해제할 수 없다.

상세는 mm 제작 지시만 제공하고 고객정보·가격·파일명·작업자 식별자를 제외한다. 이력은 최초 적용 QUEUED부터 제공하며 reason=null, 귀책·추가 청구액·작업자 정보는 제외한다. paymentStatus 필터도 403으로 거절한다.

## 7. 오류·검증·호출 자료

- 400 VALIDATION_FAILED: 날짜 역전·존재하지 않는 날짜·페이지 범위·잘못된 enum·이메일 검색어의 빈 값/내부 공백/길이 초과/중복 전송. details.fields로 항목별 안내.
- 401 LOGIN_REQUIRED / UNAUTHORIZED: 공통 로그인·토큰 갱신 처리.
- 403 FORBIDDEN: 역할·scope 등 권한 부족.
- 404 NOT_FOUND: 없음·타인 주문·MES 범위 밖을 구분하지 않음.
- 500 INTERNAL_ERROR: 내부 원인을 숨김. 안전하게 표현할 수 없는 금액도 오류 처리.

[조회 호출 예시](../backend/test/manual/order-query.http) · [주문·결제 전체 호출 예시](../backend/test/manual/order-payment-flow.http)

조회 API는 실제 JWT·HTTP·일회용 PostgreSQL에서 검증했다. 확정 견적·일부 특수 상태는 fixture를 사용하므로 실제 업로드→DFM→견적 확정·브라우저 화면 전체가 검증됐다는 뜻은 아니다. 실제 요청·응답 필드와 역할별 형태는 해당 빌드의 OpenAPI를 확인한다.

개발 DB의 조회 인덱스는 백엔드 담당자가 `db:migrate`로 `0005_order_query_indexes`와 `0006_email_prefix_index` 마이그레이션을 적용한다. 기존 이메일 UNIQUE 제약은 유지한다. 인덱스 설명은 [ERD 6.1](./erd.md#61-테이블)(주문)·[5.1](./erd.md#51-테이블)(이메일)을 참고한다.

## 8. 수동 환불 완료 기록 (Jira 148)

1. 직원은 `GET /orders?status=ALL&due=ALL&paymentStatus=REFUND_REQUESTED`로 환불 대기를 조회한다.
2. 외부에서 전액 환불한 뒤 아래 API로 금액·수단·시각을 기록한다. 실제 결제액은 성공한 `ORDER` 결제 내역에서 확인하며 부분 환불은 지원하지 않는다.
3. 성공하면 주문 상세·결제 내역·환불 대기 목록을 다시 조회한다. 주문은 `CANCELLED` 또는 `REJECTED`를 유지하고 결제 상태만 `REFUNDED`가 된다.

```ts
import { apiRequest, createIdempotencyKey } from '@/lib/api';
import type { ApiRequestBody, ApiResponse } from '@/shared/types/api';

type RefundPath = '/orders/{orderNo}/payments/refund-complete';
const refundKey = createIdempotencyKey(); // 한 작업에 한 번 생성, 같은 본문 재시도까지 유지
const body: ApiRequestBody<RefundPath, 'post'> = {
  amountKrw: 29700,
  method: 'BANK_TRANSFER',
  refundedAt: '2026-10-23T02:30:00Z',
  memo: '외부 환불 확인',
};
const result = await apiRequest<ApiResponse<RefundPath, 'post'>>(
  `/orders/${encodeURIComponent(orderNo)}/payments/refund-complete`,
  { method: 'POST', body, idempotencyKey: refundKey },
);
```

예시는 실제 화면에서 받은 `orderNo`·금액·환불 시각으로 교체한다. `refundedAt`은 실제 환불 시각, 응답의 `confirmedAt`은 서버에 기록한 시각이다. 수단은 공백 제거 후 1~40자, 금액은 양의 안전한 정수, 메모는 선택 문자열이다.

- 운영자·관리자만 기록 가능하다. 고객·MES는 사용할 수 없다.
- 금액 불일치는 `400 PAYMENT_AMOUNT_MISMATCH`, 환불 대기가 아니면 `409 REFUND_NOT_PENDING`이다. 최신 상세·내역을 다시 조회한다.
- 같은 키의 다른 내용은 `409 IDEMPOTENCY_KEY_REUSED`, 처리 중이면 `409 IDEMPOTENCY_KEY_IN_PROGRESS`다. 전송 결과가 불확실하면 기존 키·본문으로 재시도하며, 외부 송금을 다시 실행하지 않는다.
- 환불 기록·상태·알림 대기는 함께 저장되거나 함께 취소된다. 이메일은 알림 발송기의 별도 작업이다. 템플릿은 `REFUND_COMPLETED`, 중복 방지 키는 ERD대로 `PAYMENT:<환불 행 ID>`다.
- 실제 JWT·PostgreSQL 통합 테스트는 외부 은행 송금이나 SMTP 발송을 검증한 것이 아니다.
