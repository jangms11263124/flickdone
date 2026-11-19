# 자동 견적 API 연동 가이드

대상: S15P31D110-156. 기준 계약은 [API 5장](./api.md#5-견적품목)·[ERD 3.6](./erd.md#36-메시-오류와-계산-가능한-결과)이며, 요구사항 정의서 v1.1을 우선한다.
기본 경로 `/api/v1`. 다음 세 API가 구현되어 있다. 고객은 본인 견적, 비회원은 현재 세션 견적만 사용할 수 있다.

| API | 용도 | 성공 |
| --- | --- | --- |
| `POST /quotes/{quoteNo}/estimate` | 저장하지 않는 전체 견적 미리보기 | 200 |
| `POST /quotes/{quoteNo}/finalize` | DRAFT를 확정하거나 검토 요청 | 201 |
| `GET /quotes/{quoteNo}` | 접수 옵션 또는 현재 확정 리비전 조회 | 200 |

## 화면 호출 순서

1. 기존 접수 API로 DRAFT·품목을 만들고, 자연어 제안은 고객 확인 후 기존 PATCH API로 반영한다.
2. `estimate`에 바꿔 볼 옵션을 보내 가격을 확인한다. 생략한 품목은 저장된 옵션을 사용한다. 품목 목록을 대체하지 않는다.
3. **미리보기는 옵션도 저장하지 않는다.** [견적 받기] 전에 마지막 폼의 PATCH 완료를 확인한다. `finalize`는 DB에 저장된 옵션으로 계산하며 본문에 `items`를 받지 않는다.
4. `finalize` 결과가 `QUOTED`면 견적서, `IN_REVIEW`면 검토 안내와 대상 품목을 표시한다.
5. 이후 GET은 저장된 리비전의 가격·정책·DFM을 읽는다. 조회할 때 현재 정책으로 다시 계산하지 않는다.

```json
// POST /quotes/{quoteNo}/estimate — {}이면 저장된 옵션 전체로 미리보기
{
  "items": [{ "itemNo": 1, "materialCode": "STD_GREY", "quantity": 10, "finishCodes": [], "layerHeightMm": 0.1 }],
  "requestedDueDate": "2026-11-06"
}
```

```json
// POST /quotes/{quoteNo}/finalize — {}도 가능
{ "requestedDueDate": "2026-11-06" }
```

두 본문의 납기를 생략하면 저장된 희망 납기를 쓰며, `null`은 희망 납기 없음이다. 수량 1~10,000, 재질별 허용 후공정·레이어 두께를 서버에서 검증한다.

## 응답 표시

- 금액은 KRW 정수다. `summary.total`은 공급가, `vat`은 부가세, `totalWithVat`은 청구 합계다.
- 품목 `price`: `unitPrice`·`quantityDiscountRate`·`lineFixedCost`·`lineTotal`. 고객에게 원가·마진·RAG 계수를 제공하지 않는다. 직원용 GET에는 이 항목들이 추가된다.
- `dfm.checks`는 규칙별 PASS/WARN/FAIL·측정값·기준·기본 설명이다. AI113의 비동기 설명 생성은 별도 연결 대상이며 현재 기본 설명을 반환한다.
- 자동 계산을 못 했고 확정 가격도 없으면 `price=null`이다. 이를 0원 품목으로 표시하지 않는다. 운영자가 수동 가격을 확정한 `pricingSource=MANUAL` 품목은 `calcStatus=NOT_COMPUTED`여도 저장된 가격을 표시한다. 계산 여부와 가격 확정 여부는 별개다.
- `summary.partial`은 실제 `price=null`인 품목이 있을 때만 `true`다. 합계에는 가격이 있는 품목만 포함하며, 일부 금액이 미정일 때는 납기·최소 구매 가능 여부를 확정 안내하지 않는다. 수동 가격 조정 API 자체는 별도 담당 범위다.
- 미리보기는 분석이 대기·처리 중인 품목과 재질·수량이 빈 품목을 `price=null`로 두고 준비된 품목만 계산한다(S15P31D110-239). 분석 중인 품목은 `analysis.status`가 `QUEUED`·`RUNNING`이므로, 분석 상태를 다시 조회하고 끝나면 미리보기를 다시 부른다. 이때 `reviewRequired`는 분석이 끝난 뒤 바뀔 수 있다.
- 미리보기의 `reviewRequired`·`reviewItemNos`·`reviewNotice`는 구매 가능 결과와 검토 안내를 구분한다.
- 확정 결과의 `review`는 IN_REVIEW일 때 `{ message, expectedReplyAt, reviewItemNos }`. 고객에게 내부 사유 코드를 반환하지 않는다. 견적 전체에 대한 사유만 있으면 대상 품목 배열은 비어 있을 수 있다.
- DRAFT GET은 기존 `needsReview`·`baseVersion`·접수 옵션 응답을 유지하고, 마지막 AI 해석 회차 상태 `interpretation`(해석 전 `null`, [API 5장 interpret](./api.md#post-quotesquotenointerpret--사양서답변-ai-해석))을 함께 준다. 02 새로고침 때 이것으로 회차·되물음을 되살리고 `interpret`를 다시 부르지 않는다. `interpretation.baseVersion`이 견적의 `baseVersion`과 다르면 해석 뒤 견적이 바뀐 것이다(옵션·품목 수정 또는 형상 분석 결과 반영). 분석 완료·재분석만으로도 값이 달라지므로 고객 수정이나 질문 해결로 단정하지 않는다. 이때의 질문 표시 정책은 FE 연결 때 별도로 확인한다(`null`이면 알 수 없음). 확정 GET에는 `revisionNo`가 있다. 생성 타입에서 `'revisionNo' in quote`로 구분할 수 있다.
- QUOTED 옵션은 기존 DRAFT PATCH로 수정하지 않는다. 조건 바꾸기는 `POST /quotes/{quoteNo}/revisions`(S15P31D110-202)로 원하는 품목 전체와 화면의 `revisionNo`(`baseRevisionNo`)를 보낸다. 미리보기 `reviewRequired: true`였다면 `acceptReview: true`를 함께 보낸다(없으면 `409 REVIEW_CONFIRMATION_REQUIRED`, 저장 안 함). 이전 차수는 `GET /quotes/{quoteNo}/revisions`·`/revisions/{revisionNo}`로 본다 ([API 5장](./api.md#리비전-조회pdf)).

## 대기·실패·재시도

### DRAFT 품목 제거·견적 버리기 (S15P31D110-203·380)

- `DELETE /quotes/{quoteNo}/items/{itemNo}` → `200`, 기존 품목 PATCH와 같은 접수용 견적 전체를 반환한다. FE는 반환된 `items`로 탭·선택 상태를 갱신한다. 제거 후 번호는 다시 쓰지 않으며, 마지막 품목을 지우면 빈 DRAFT다. 품목을 추가하기 전 확정은 `400 VALIDATION_FAILED`다.
- `DELETE /quotes/{quoteNo}` → `204`, 본문 없음. 성공 후 견적 목록 또는 새 견적 화면으로 이동한다. 버린 견적의 사양서는 새 견적에 다시 붙일 수 없으므로(`400 VALIDATION_FAILED`) 새 견적에서는 사양서를 다시 올리게 안내한다.
- 두 API 모두 본인 고객/비회원 세션만 허용한다. 비회원은 기존 쿠키와 `X-Requested-With: XMLHttpRequest`가 필요하다. 원본 파일·분석 결과를 삭제하지 않는다.
- `404 NOT_FOUND`: 다른 소유자·없는/버린 견적 또는 없는/제거한 품목. 같은 삭제를 재요청해도 404이며 추가 변경은 없다. `409 QUOTE_NOT_EDITABLE`: 품목 제거는 DRAFT가 아닐 때, 견적 버리기는 `IN_REVIEW`·`ACCEPTED`일 때다. 최신 견적을 다시 조회한다. 견적 버리기는 `DRAFT`·`QUOTED`·`EXPIRED`·`REJECTED`에서 된다.

| 응답 | 화면 처리 |
| --- | --- |
| `409 QUOTE_NOT_READY` | 견적 받기: 대상 `itemNos`의 분석 진행 안내. 기존 파일 분석 조회 계약에 따라 다시 확인. 미리보기는 분석 중이어도 `200`이며, 이 오류는 계산 중 품목이 바뀐 경우뿐이라 다시 부른다 |
| `409 FILE_NOT_READY` | 파일 업로드 완료 후 견적을 다시 요청 |
| `400 VALIDATION_FAILED` / `MATERIAL_FINISH_INCOMPATIBLE` | 입력·재질/후공정 조합 수정 |
| `422 FILE_INVALID` / `410 FILE_DELETED` | 파일 재업로드 안내 |
| `410 QUOTE_EXPIRED` | 미리보기 대신 새 견적 안내 |
| `409 QUOTE_NOT_EDITABLE` | 이미 확정·검토된 견적을 다시 확정하지 않음 |
| `401 LOGIN_REQUIRED`, `details.reason=REVIEW_REQUIRED` | 비회원은 로그인·가져오기 후 검토 요청. 이 요청에서는 리비전·검토 건이 저장되지 않음 |
| `429 RATE_LIMITED` | 입력 호출 빈도 조정 |
| `503 POLICY_UNAVAILABLE` | 활성 단가정책 등록 여부를 BE에 확인 |

`finalize`는 `Idempotency-Key` 사용을 권장한다. 같은 키·본문은 최초 응답과 `Idempotent-Replayed: true`, 같은 키·다른 본문은 409다. 다른 키로 동시 호출해도 한 번만 확정된다. 오류를 보고 임의로 다른 키를 계속 생성하지 않는다.

화면에서는 옵션 변경 요청에 debounce와 이전 응답 무시/취소를 적용하는 것을 권장한다. 이는 화면 권장 사항이며 API의 필수 계약은 아니다.

## AI·워커 연결 경계

- 154·155·112가 업로드·분석 작업·측정 결과 저장을 담당한다. 견적 모듈은 워커를 직접 실행하거나 작업 상태를 SUCCEEDED로 바꾸지 않는다.
- SUCCEEDED만으로 계산하지 않는다. 파일·단위·분석기·분석 키 관계를 확인하고, 완료 작업 시각 내림차순으로 BE109의 `canCalculate=true` 결과를 선택한다. 새 부분 결과가 과거 완전 결과를 덮지 않는다.
- 워커 DB 행의 음수 두께·0인 부피·범위 밖 오버행·NaN 등은 유효한 측정으로 소비하지 않는다. 원본 행은 보존하고 해당 측정만 미완료로 처리한다. 다른 정상 측정의 FAIL·WARN은 유지하며, 과거 완전 결과가 없으면 자동 계산을 보류한다. 워커 저장 전 입력 검증을 대체하는 기능은 아니다.
- 과거 완전 결과가 없고 분석 중이면 대기, 작업 종료 후에도 완전한 결과가 없으면 finalize에서 IN_REVIEW·검토 사유·품목을 원자적으로 저장한다. 부분 결과로 임베딩을 생성하지 않는다.
- `ShapeEmbeddingProvider`는 AI114의 연결 지점이다. 활성 버전과 `embedShape(features, signal)`을 제공해야 한다. 현재 기본 provider는 미연결 상태이며 임의의 버전·벡터를 만들지 않는다.
- 준비 시 AI 생성은 업무 잠금 밖에서 최대 5초, 동시에 최대 4개다. 반환 버전·유한 벡터를 검증한다. AI provider의 모델 호출 기록은 AI12.2 계약과 함께 연동해야 한다.
- 실제 pgvector 검색은 BE가 같은 재질·활성 버전·차원의 이력을 정확 검색한다. 불량 이력과 유사도 0 이하 이력도 근거로 보존하지만 보정계수에서는 제외한다(`excluded`).
- 같은 재질 이력이 실제로 0건이면 정의서 6.2의 계수 1.0. 이력이 있는데 버전·벡터·검색이 준비되지 않았거나 검색 SQL이 실패해도 1.0으로 계산하고 검토로 보내지 않는다(서버 경고 로그 `RAG_UNAVAILABLE`·`RAG_SEARCH_FAILED`, 2026-11-19). 검색 실패는 savepoint로 격리한다.
- 실제 돌출부 부재 승인 프로파일은 아직 등록되지 않았다. 검증되지 않은 NONE_DETECTED를 PASS로 취급하지 않는다. 측정 알고리즘·워커 재사용·후처리의 실제 파일 통합 시험은 담당 이슈에서 수행한다.

## 타입·환경

FE 타입은 `pnpm --filter frontend api:types`, 검사는 `pnpm --filter frontend api:types:check`. 생성 파일은 직접 수정하지 않는다. API 타입 검증은 `frontend/src/shared/types/api.test-d.ts`에 포함되어 있다.

검토 예상 회신은 KST 평일 09~18시, 등록 공휴일 제외·점심 미차감이다. 환경변수 `REVIEW_BUSINESS_START_HOUR`·`REVIEW_BUSINESS_END_HOUR`로 조정할 수 있다. 목표 시간 자체는 정책의 `REVIEW.reply_target_business_hours`를 쓴다.

새 DB 마이그레이션은 없다. 기존 0010까지 적용하고 활성 단가정책을 등록해야 한다. 정책 초기 등록·확인은 backend README의 기존 시드 절차를 따른다.
