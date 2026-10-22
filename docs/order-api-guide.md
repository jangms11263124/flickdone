# 프론트 주문 API 연동 가이드

적용 범위: Jira `S15P31D110-42`를 포함한 백엔드 빌드. 머지 전에는 해당 feature 브랜치로 실행한 서버에서 신규 조회 API를 사용할 수 있다. 배포 환경의 실제 반영 여부는 별도로 확인한다.

기업 요구사항 정의서 v1.1이 최우선이다. 전체 설계는 [API 설계서](./api.md), 실제 요청·응답 스키마는 서버의 `/api/docs`·`/api/docs-json`이 기준이다. 정렬·페이지·검색·납기 필터의 세부 방식은 이번에 협의한 구현 계약이며 기업이 직접 지정한 방식은 아니다.

자동 생성된 OpenAPI가 상위 요구사항을 바꾸는 근거는 아니다. 불일치가 발견되면 기업 요구사항·합의 명세에 맞춰 코드를 수정한다.

## 1. 이번 MR에서 사용할 수 있는 범위

기본 경로는 `/api/v1`이다.

| 기능                | 경로                                      | 구현 범위                                    |
| ------------------- | ----------------------------------------- | -------------------------------------------- |
| 주문 생성           | `POST /orders`                            | 기존 구현. 고객이 확정 견적으로 주문         |
| 주문 검토·제작 대기 | `POST /orders/{orderNo}/status-events`    | 기존 구현. 직원의 REVIEWING·최초 QUEUED 전이 |
| 수동 입금 확인      | `POST /orders/{orderNo}/payments/confirm` | 기존 구현. ORDER 대금 확인                   |
| 결제·환불 기록 조회 | `GET /orders/{orderNo}/payments`          | 기존 구현. DB에 기록된 내역 조회             |
| 주문 목록           | `GET /orders`                             | **이번 MR 추가**                             |
| 주문 상세           | `GET /orders/{orderNo}`                   | **이번 MR 추가**                             |
| 상태 이력           | `GET /orders/{orderNo}/status-events`     | **이번 MR 추가**                             |

설계서에 경로가 있어도 고객 취소·반려·PRINTING 이후 전이·재제작·환불 완료·출력 파일 다운로드·재주문·PDF는 이 MR에서 구현한 기능이 아니다. 환불 대기 **조회**와 실제 환불 **처리**는 구분한다. 재제작 정보 조회는 기존 DB 기록을 읽는 것이며 재제작 처리를 추가한 것은 아니다.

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
| email         | 유효한 전체 이메일, 정규화 후 최대 255자    | 직원 전용 정확 일치. 고객·MES는 403                     |
| due           | UPCOMING / OVERDUE / UNSPECIFIED / ALL      | 납기 구분                                               |

`q`의 `%`·`_`는 SQL 와일드카드가 아니라 일반 문자다. 여러 품목이 일치해도 주문은 한 번만 반환한다. 파일명·고객 이름 검색은 제공하지 않는다.

`email`은 현재 회원정보의 이메일을 기준으로 해당 고객의 주문을 찾는다. 앞뒤 공백과 영문 대소문자를 무시하고, 부분 일치는 허용하지 않는다. 이름이 같아도 이메일이 다르면 구분된다. 목록 응답에는 고객 개인정보를 추가하지 않는다.

- 검색어가 비어 있으면 `email` 매개변수를 생략한다. `email=`·잘못된 형식·255자 초과·같은 매개변수의 반복 전송은 400이다.
- 조회 권한이 있는 직원이 존재하지 않는 이메일로 검색하면 200의 빈 목록을 받는다. 고객·MES는 유효한 이메일의 존재 여부와 관계없이 403이다.
- 이메일도 나머지 필터와 AND로 적용된다. 지난 납기·취소·출고 주문까지 찾으려면 `status=ALL&due=ALL`을 함께 보낸다.
- `+` 등의 문자가 변형되지 않도록 `URLSearchParams`로 인코딩한다.

```ts
// 직원 화면: 특정 고객의 전체 주문 이력
const query = new URLSearchParams({
  email: customerEmail.trim(),
  status: 'ALL',
  due: 'ALL',
});
// 기존 apiRequest를 이용해 `/orders?${query.toString()}` 호출
```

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
직원 고객별 전체 이력 GET /orders?email=buyer%40example.invalid&status=ALL&due=ALL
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
| 직원만         | customer: { publicId, name, companyName, email, phone }                                                                                                                                                                            |

- total은 공급가, vat는 부가세, chargeAmount는 둘의 합이다. 출력 금액을 FE에서 새 견적처럼 재산정하지 않는다.
- 품목은 주문 시 복사한 스냅샷이다. 현재 견적 초안의 수량·재질로 덮어쓰지 않는다.
- 고객 응답에는 customer 키가 없다. 직원 응답의 선택 정보(name/companyName/phone)는 미입력일 때 null, 이메일은 계정 필수 문자열이다.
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

과거 멱등성 응답은 당시 결과다. 최신 상태를 덮어쓰지 말고 상세를 다시 조회한다. POST /orders에는 Idempotency-Key가 필수이며, 직원 상태·결제 변경에도 동작별 키를 생성해 같은 요청 재시도까지 유지하는 것을 권장한다. 같은 키로 다른 본문을 보내면 409 IDEMPOTENCY_KEY_REUSED다.

입금 확인은 결제 상태를 PAID로 바꾸고 주문 상태는 유지한다. 제작 대기 전환은 별도 요청이다.

## 6. MES 응답 제한

PRODUCTION_READ 서비스 토큰이 필요하다. 최초 제작 대기 진입 이후 주문만 조회하며 취소 후에도 범위를 유지한다. 쿼리로 이 범위를 해제할 수 없다.

상세는 mm 제작 지시만 제공하고 고객정보·가격·파일명·작업자 식별자를 제외한다. 이력은 최초 적용 QUEUED부터 제공하며 reason=null, 귀책·추가 청구액·작업자 정보는 제외한다. paymentStatus 필터도 403으로 거절한다.

## 7. 오류·검증·호출 자료

- 400 VALIDATION_FAILED: 날짜 역전·존재하지 않는 날짜·페이지 범위·잘못된 enum·이메일 형식. details.fields로 항목별 안내.
- 401 LOGIN_REQUIRED / UNAUTHORIZED: 공통 로그인·토큰 갱신 처리.
- 403 FORBIDDEN: 역할·scope 등 권한 부족.
- 404 NOT_FOUND: 없음·타인 주문·MES 범위 밖을 구분하지 않음.
- 500 INTERNAL_ERROR: 내부 원인을 숨김. 안전하게 표현할 수 없는 금액도 오류 처리.

[조회 호출 예시](../backend/test/manual/order-query.http) · [주문·결제 전체 호출 예시](../backend/test/manual/order-payment-flow.http)

조회 API는 실제 JWT·HTTP·일회용 PostgreSQL에서 검증했다. 확정 견적·일부 특수 상태는 fixture를 사용하므로 실제 업로드→DFM→견적 확정·브라우저 화면 전체가 검증됐다는 뜻은 아니다. 실제 요청·응답 필드와 역할별 형태는 해당 빌드의 OpenAPI를 확인한다.

개발 DB의 조회 인덱스는 백엔드 담당자가 `0005_order_query_indexes` 마이그레이션을 적용한다. [적용·확인 절차](../backend/README.md#주문-조회-인덱스-적용)를 참고한다.
