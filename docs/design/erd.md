# ERD 설계서 v1.0

- 버전: **v1.0** (2026-10-19 확정, 개발 기준선. 같은 날 회사 피드백 32개를 반영하고 정의서 우선 원칙으로 재정렬). 이후 변경은 v1.x로 올리고, 구조가 바뀌면 v2.0 / 팀이 정해 회사에 공유할 항목(마진 비노출·C12 세부·B5·B1 해석)은 0장 표와 해당 절에 표시
- 근거: 요구사항 정의서 v1.0, 더미 데이터 v1, 팀 결정표(2026-10-14), 결정 이력([모듈 1](./history/module-1-order-intake.md) · [모듈 2](./history/module-2-quote.md) · [모듈 3](./history/module-3-order.md) · [모듈 4](./history/module-4-backoffice.md), 본문은 지금 설계와 다를 수 있음)
- 공통 규칙
  - PK는 `id uuid` (UUIDv7), 외부 노출 금지. 외부에는 `quote_no`, `order_no`, `item_no` 같은 업무 번호나 `public_id`만 노출
  - 테이블명 snake_case 복수형, enum 값 UPPER_SNAKE_CASE
  - 단위: 길이 mm, 부피 mm³, 면적 mm², 시간 초, 금액 정수(원). 단가는 `int`, **합계(품목 합계·주문 합계·VAT·결제 금액)는 `bigint`**. 거래 금액이 있는 테이블(견적 리비전·주문·품목·결제)은 `currency` 컬럼을 둠. 정책(마스터) 금액은 KRW 고정. 예외(그 단위 그대로): 단가 단위(`price_per_cm3_krw`·`krw_per_cm2`), 영업일 수(`lead_time_add_days`·`lead_time_business_days`), 검토 회신 목표 시간, AI 호출 지연(`latency_ms`). 그 밖의 시간 설정은 초로 바꿔 저장(예: `setup_minutes` → `setup_seconds`)
  - 외부 데이터는 들어올 때 이 단위로 변환 (예: 더미 출력이력의 재료량 ml → mm³ ×1000, 정책 JSON의 `setup_minutes` → 초)
  - 일시는 `timestamptz` (UTC 저장)
  - 물리 삭제 금지: 주문·견적·이벤트는 상태 또는 `deleted_at`·`removed_at`으로만 처리
  - 파일 저장소: 운영은 KakaoCloud Object Storage, 로컬 개발은 MinIO (둘 다 S3 호환, 이 문서에서는 "Object Storage"). 경로 `uploads/`(서명 PUT 임시, 1일 뒤 자동 삭제 규칙), `files/`(불변 원본), `analyses/`(공유 출력용 파일)
  - 상태를 바꾸는 쓰기는 **현재 상태를 조건으로 거는 한 문장 UPDATE**(또는 행 잠금 후 확인)로 함. "조회 후 id로 갱신"은 쓰지 않음
  - 개인정보 마스킹: AI 호출 로그의 입력·원출력·결과(`evidence`·`questions` 포함), 외부 시스템에 주는 이력의 사유는 이메일·전화번호 등을 가리고 저장·전달. 외부 AI API(백업)로는 마스킹한 글만 보내고, 사양서 파일(PDF·이미지)과 그 서명 URL은 내부 AI 서버에만 넘김
  - **식별자 해시**: IP·이메일을 키로 쓸 때(`login_attempts`, `rate_limit_counters`)는 서버 비밀 키를 쓰는 HMAC-SHA256 → 해시만으로 원문을 역산할 수 없음
  - **요청 주체**: `Authorization` 헤더가 있으면 **회원으로만** 판단(비회원 쿠키는 무시). 비회원 쿠키는 로그인하지 않은 요청과 가져오기(`claimable`·`claim`)에서만 사용
  - **소유 재확인**: 잠금 전 소유 확인(빠른 404)과 별개로, 대상 행을 잠그거나 조건부로 갱신할 때 소유를 **다시** 조건에 넣음 → 가져오기와 동시에 온 비회원 쓰기가 이미 옮겨진 견적·파일에 반영되지 않음(바뀌었으면 404)
  - **잠금 순서** (교착 방지): 사용자 → 비회원 세션 → 파일 → 견적(여러 개면 id 순) → 검토 건 → 주문 → 품목. 검토 처리(승인·조정·반려)도 견적 행을 먼저 잠근 뒤 검토 건을 조건부 갱신. 일괄 작업(만료 등)은 `FOR UPDATE SKIP LOCKED`로 잠긴 행을 건너뜀. 그래도 교착(40P01)이 나면 트랜잭션을 한 번 자동 재시도
  - **정리 작업**: 후보를 고른 뒤 행을 `FOR UPDATE SKIP LOCKED`로 잠그고 **새 문장으로 조건을 다시 확인**한 다음 처리 → 정리와 동시에 진행된 첨부·사용(예: 24시간 지난 사양서를 막 붙임)을 지우지 않음. 잠겨 있던 행은 다음 실행에서 다시 판단
  - **파일 오류 우선순위**: **파일을 업무에 쓰는 요청**(견적 생성·사양서 지정·미리보기·견적 받기·옵션 변경·구매·검토 승인·조정)에서 오류가 겹칠 때의 순서 — 삭제됨 `410 FILE_DELETED` → 업로드 중 `409 FILE_NOT_READY` → 해석 불가 `422 FILE_INVALID`. 그 밖의 요청은 각자 규칙을 따름
    - 상태를 돌려주는 요청(`GET /files`·`/analysis`, `complete` 재호출)은 오류 대신 상태를 반환(거절 파일은 `rejectReason`, 파싱 실패는 `FAILED` + `PARSE_ERROR`). 단 거절된 파일의 `complete` 재호출은 처음과 같은 `413`/`400`
    - 재분석은 삭제됨 `410` 다음에 자체 규칙(고객: `409 ANALYSIS_NOT_RETRYABLE`, 운영자: `INVALID`도 허용해 복구 가능, `UPLOADING`은 `409 ANALYSIS_NOT_RETRYABLE`)
    - 가져오기는 삭제됨 `410`·업로드 중 `409`만 거절하고 `INVALID` 3D 파일도 그대로 옮김
  - **원본 삭제 순서**: 트랜잭션에서는 `deleted_at`만 기록하고, 객체 삭제는 커밋 후 비동기 작업이 `deleted_at`이 있고 `purged_at`이 없는 행을 주기적으로 집어 지운 뒤 `purged_at` 기록 → 롤백돼도 "기록은 살아 있는데 원본이 없는" 파일이 생기지 않고, 삭제가 실패해도 다음 실행에서 다시 시도

## 0. 결정 사항·승인 필요 항목

**원칙**: 요구사항 정의서 v1.0을 따른다. 회사 답변(2026-10-19: 질문 7개 답변 + 팀 결정 32개에 대한 피드백)은 정의서와 같은 효력으로 본다. 그 밖에 팀이 정의서와 다르게 정했던 것은 2026-10-19에 정의서로 되돌렸다(아래 "정의서로 되돌린 것").

**팀 리뷰(2026-10-15) 후 결정한 업무 규칙**

| 코드 | 항목 | 결정 |
|---|---|---|
| R1 | 결제 흐름 | 정의서 8.4대로: 주문 생성(`UNPAID`) → 운영자 결제 확인(`PAID`). 모의 결제·자동 환불은 쓰지 않음 |
| R2 | 확정된 견적의 옵션 변경 | 같은 견적의 새 리비전으로 저장, 이전 리비전 보존 (정의서 8.1, 회사 피드백 C8). 변경 결과는 견적 받기와 같은 분기(`QUOTED` / `IN_REVIEW`)로 다시 평가하며 상태를 추가하지 않음. 검토 대상이면 고객이 확인해야만 저장하고, 반려 시 직전 리비전으로 되돌리지 않음 |
| R3 | ~~300만 원 이상 합산 구매~~ (삭제 — 아래 "정의서로 되돌린 것" 표 참고) | 정의서 7장·회사 피드백 C9에 따라 **견적서(장바구니) 합계**로 견적 단계에서 검토(`HIGH_AMOUNT`). 주문 단계의 별도 승인은 두지 않음 |
| R4 | 비회원 견적 | 비회원도 파일 업로드·견적 확정까지 가능(임시 세션). 검토 큐로 가는 시점과 구매는 로그인 필요(회사 피드백 C11). 로그인 후 고객이 고른 것만 계정으로 가져옴 (정의서 P1) |

**기본값으로 정한 것** (설계상 정해야 해서 정했고, 바꿀 수 있음)

| 항목 | 기본값 |
|---|---|
| 재질·후공정을 비활성화했을 때 | 이미 확정(`QUOTED`)된 견적은 유효기간 동안 구매 가능(가격 보장). 새 미리보기·견적 받기·옵션 변경, 검토 승인·조정에서는 선택 불가 |
| 주문이 반려·취소됐을 때 견적 | 되살리지 않음 (회사 피드백 C7: 구매 후 변경은 취소 + 새 견적) |
| 구매 시점에 납기를 못 맞추게 된 경우 | 구매는 허용하고 `review_flags`에 `DUE_DATE_AT_RISK` 표시 → 주문 검토에서 운영자가 확인 |
| RAG 임베딩 생성 실패 | 보정계수 1.0으로 계산하고 검토 사유 `RAG_UNAVAILABLE`로 검토 큐 (정의서 11장 "AI 실패 시 검토 큐") |
| 재제작 후 주문 취소 | 한 번이라도 출력을 시작한 주문(`printing_started_at` 있음)은 운영자도 취소 불가 (회사 피드백 C4) |
| 운영자가 수동 단가로 확정한 견적의 옵션 변경 | 항상 검토 대상 (사유 `MANUAL_PRICE_CHANGE`) → 엔진 값으로 조용히 덮어쓰지 않음 |
| `DRAFT` 견적 버리기 | soft delete(`deleted_at`). 상태를 추가하지 않음 (정의서 9.3 "soft delete 또는 상태로만") |
| 검토 중(`IN_REVIEW`) 견적 | 고객이 철회할 수 없음. 결과(승인·조정·반려)를 기다림. 검토 중 견적이 있으면 탈퇴 불가 |
| 이메일 알림 대상 | 주문 접수, 결제 확인, 제작 시작(처음 `PRINTING`), 제작 완료(처음 `COMPLETED`가 될 때만, 재제작 뒤 다시 완료돼도 안 보냄), 출고, 취소·반려, 환불 완료, 견적 검토 결과 (회사 피드백 D2: 이메일만) |
| 가입 시 이미 있는 이메일 | `409 EMAIL_ALREADY_EXISTS`로 알려 줌 (가입 화면 사용성 우선, 호출 제한으로 대량 조회 차단) |
| 로그인 실패가 많은 계정 | 계정을 잠그지 않음. 이메일 단위 한도를 넘으면 전에 로그인에 성공한 브라우저(신뢰 기기)에서만 시도 가능, 최대 5분 → 공격자가 남의 계정을 막지 못함 |
| refresh 토큰 교체 응답이 유실됐을 때 | 30초 유예 안에서도 새 토큰을 주지 않음(훔친 토큰 악용 방지) → 드물게 다시 로그인해야 함 |
| 역할 변경 범위 | `OPERATOR` ↔ `ADMIN` 사이만. 고객 계정과 직원 계정은 서로 바꿀 수 없음 |
| 금액 정수화 | 단계마다 원 단위 반올림(0.5 이상 올림), 다음 단계는 저장된 정수로 계산. 품목당 후공정비(B5)는 개당 계산 뒤 품목 합계에 더함. 100원 단위는 견적서 합계(공급가)에서 1번(회사 피드백 A6), 부가세는 그 뒤 원 단위 (3.2) |
| 정책(마스터) 금액의 통화 | KRW 고정이라 `currency` 컬럼을 두지 않음. 거래 금액(리비전·주문·품목·결제)에만 `currency` (정의서 9.2) |
| STL/OBJ 파싱 실패 | 고객 입력 오류(F1-01 "형식·파싱 검증")로 보고 검토 큐로 보내지 않고 재업로드 안내 (정의서 11장 "실패 시 검토 큐"의 예외. 워커 장애·기한 초과·수리 실패는 검토 큐) |
| 재제작의 귀책·비용 (정의서 v1.1 8.3·회사 검토 의견 C12, 세부는 팀 결정 2026-10-19·20) | 되돌림 때 운영자가 귀책을 반드시 고름(`fault`: `COMPANY` / `CUSTOMER`). 회사 귀책이면 추가 비용·납기 전가 없음. 고객 귀책(DFM WARN을 확인하고 주문했고 그 항목이 실패 원인)이면 **재견적**: 청구액 기본값 = 재제작 품목의 품목 합계(공급가, 운영자 조정 가능), 예상 납기는 되돌림 일자부터 다시 계산 → 부가세를 더해 고객에게 안내하고, **입금 확인 전에는 다시 출력(`QUEUED → PRINTING`)하지 않음** |

**회사 답변 (2026-10-19) 반영**

| 코드 | 질문 | 회사 답변 | 설계 반영 |
|---|---|---|---|
| A1 | 최소 벽 두께 기준 | **둘을 조합.** FAIL은 전역 0.4mm 미만(공정 한계, 재질 무관), WARN은 재질별 `min_wall_mm` 미만(Tough 0.8, Flexible 1.0 등). 정의서 6.3의 0.6mm는 스탠다드 재질 값(정의서 v1.1에 반영 예정) | 3.1 벽 두께, `DFM.min_wall_fail_mm`, `materials.min_wall_mm` |
| A3 | 레이어 두께 선택 | 기본 0.1mm 자동. 고객이 **고정밀(0.05mm)** 옵션을 고를 수 있고, `sec_per_layer`에 0.05가 있는 재질(STD_GREY·STD_WHITE·CLEAR·HIGH_TEMP)에서만 노출 | 5장 레이어 두께, API 재질 목록·옵션 검증 |
| A5 | 부가세 | 견적은 **공급가** 기준으로 계산. 견적서·주문서에 공급가 / 부가세(10%) / 합계 구분 표기. 300만 원 검토 상한과 최소 주문 2만 원은 공급가(부가세 제외) 기준 | 3.2 금액 정수화, 4.1 주문 금액·결제 확인 |
| B4 | 서포트 제거비 | 15원 × 전체 표면적(cm²) × (1 + 오버행 비율 × (2.0 − 1)). 일반 면 1배, 오버행 면 2배. 개당 금액이라 수량만큼 곱함 | 계산 공식 8번 |
| B5 | BASIC 후처리 2,000원 | **품목(라인)당 1회, 수량 무관**(세척·경화는 배치 작업). 개당 항목과 분리해 품목 합계에 더함 | `quote_revision_items.line_fixed_cost_krw`, 계산 공식 8·12번 |
| C1 | 주문 검토 단계 | **모든 주문에 필수.** 견적 재검토가 아니라 결제 확인과 파일 최종 점검 단계. `QUEUED` 진입은 `PAID` 전제. P1 옵션으로 "자동 견적 건은 `PAID` 시 자동 `QUEUED`" 설정 가능 | 4.1 상태 관리, `ORDER.auto_queue_on_paid` |
| C3 | `PAID` 뒤 고객 취소 | **취소 허용 + 운영자 수동 환불(MVP 포함).** `RECEIVED`·`REVIEWING`에서 취소하면 `PAID → REFUND_REQUESTED`, 운영자가 외부(계좌 이체 등)로 환불한 뒤 "환불 완료" → `REFUNDED`. 백오피스에 환불 대기 목록 필요. PG 자동 환불은 P2 | `orders.payment_status`, 4.1 결제, API `refund-complete`·환불 대기 목록 |

**팀 결정에 대한 회사 피드백 (2026-10-19, 32개)** — "동의"·"확정"은 그대로 설계에 반영, "수정"(C12)은 팀이 세부 규칙을 정해 반영

| 코드 | 팀 결정 | 회사 | 설계 반영 |
|---|---|---|---|
| A2 | 금지 키워드는 검토 큐 + 사유 표시, 운영자가 반려 | 동의 | 3.2 `PROHIBITED_KEYWORD` |
| A4 | 수량 상한은 100개 **또는** 레진 5L 둘 다 | 확정 | 3.2 `QUANTITY_LIMIT` |
| A6 | 100원 반올림은 주문(견적서) 합계에서 마지막 1번 | 동의 | 3.2 금액 정수화 4번 |
| A7 | 납기 = 표준 5영업일 + 후공정 추가일, 고객 안내에도 반영 | 동의 | 계산 공식 13번 |
| B1 | 동시 적재는 가능한 만큼. **한 판 적재 수 = 플레이트 면적 ÷ (바닥면적 + 여유 간격)**, 초과 시 판 수만큼 시간·장비비 증가 | 확정 | 계산 공식 3·4·7번, `PRICING.nesting_gap_mm` |
| B2 | RAG 시간 계수 → 장비비, 재료 계수 → 재료비, 운영자 화면에 둘 다 표시 | 동의 | 3.2 `rag_time_factor`·`rag_material_factor`, 리비전 상세 응답 |
| B3 | top-k 유사도 가중 평균, 불량 이력은 계수에서 제외하고 운영자 화면에 표시 | 동의 | 3.2 `rag_matches.excluded` |
| B6 | 수량 할인은 품목별 수량 기준 | 동의 | 계산 공식 11번 |
| B7 | 최소 주문 2만 원 미달은 주문 불가, **부족 금액 안내(공급가)** | 확정 | 3.2 견적 받기 응답 `shortfallKrw`, `POST /orders` `MINIMUM_ORDER_NOT_MET` |
| B8 | 서포트 계수는 재질별 고정값 | 동의 | `materials.support_factor` |
| B9 | 축 정렬 6방향 검사, 회전해야 들어가면 WARN + 회전 권고, 출력시간은 회전 후 Z | 동의 | 3.1 회전 판정 |
| B10 | 오버행 = 하향 45° 초과 면적 ÷ 전체 표면적, 바닥 평면 제외 | 동의 | 3.1 측정값 |
| B11 | 벽 두께는 하위 1% 값, 미세 피처는 돌출부 두께. `expected_dfm` 일치율 문서화 | 동의 | 3.1 `wall_thickness_p01_mm`, 계산 공식 5장(100/100) |
| B12 | 수리본으로 견적, 원본 보존, 고객 화면에 수리 사실 표시 | 동의 | 3.1 `measured_target`·`repair_status`, DFM `MESH_ERROR = WARN` |
| C2 | `REVIEWING → QUEUED`는 `PAID` 전제 | 확정 | 4.1 결제 |
| C4 | `PRINTING` 이후 운영자도 취소 불가, 제작 중 고객 취소 불가 | 확정 | 4.1 `printing_started_at` |
| C5 | MES의 되돌림·맞지 않는 전이는 둘 다 거부 | 확정 (`INVALID_STATUS_TRANSITION`) | 4.1 이벤트 적용 판단 |
| C6 | 같은 멱등성 키 재요청은 최초 응답, `occurredAt`이 과거면 기록만 하고 상태는 안 바꿈 | 동의 | 4.1 `LATE`, 4.2 멱등성 키 |
| C7 | `EXPIRED`는 현재 정책으로 새 견적, `ACCEPTED` 후 변경은 취소 + 새 견적 | 동의 | 3.2 유효기간, 4.1 |
| C8 | 정책 스냅샷은 견적 생성 시, 운영자 단가 조정도 새 리비전 | 동의 | 3.2 리비전 |
| C9 | 견적서(장바구니) 품목 중 하나만 걸려도 견적 전체 `IN_REVIEW`, 300만 원은 견적서 합계 기준 | 동의 (고객 화면에 검토 대상 품목 표시) | 2장 품목 구조, 3.2 `review_tasks.reasons[].itemNo`, `HIGH_AMOUNT` |
| C10 | 스키마 검증 반복 실패는 수동 입력 먼저, 그래도 미확정이면 검토 큐 | 동의 | 2장 AI 해석 |
| C11 | 비회원 견적이 검토 큐로 갈 때 로그인 요구 | 동의 | R4, `401 LOGIN_REQUIRED` |
| C12 | 재제작 횟수는 품목 단위 기록, 고객에게 비용·납기 전가 없음 | **수정**: 귀책에 따라 비용 부담 구분 (회사 검토 의견: 고객 귀책 = WARN 확인 후 주문 + 그 항목이 실패 원인 → 비용·납기 고객 부담(재견적). 계산 방식은 팀 결정: 4.1 고객 귀책 재제작의 재견적) | `order_items.remake_count`, 되돌림 이벤트 `fault`·`remake_charge_krw`·`remake_due_date`, 주문 시 WARN 확인 동의 `order_items.acknowledged_warn_rules`(정의서 v1.1 8.3) |
| D1 | 30초·3초 목표는 10MB 이하 기준, 초과 파일은 서버가 간략화한 메시로 미리보기 | 동의 | 3.1 `preview_storage_key` |
| D2 | MVP 알림은 이메일만 | 동의 | 4.2 알림 |
| D3 | 사양서 추출 근거 = 페이지 번호 + 원문 인용 | 동의 | API 5.2 `evidence` |
| D4 | Qwen OpenAI 호환 API의 structured output 지원 여부 | 확정 (지원, 동시 요청 4~8 권장) | API 5.2 |
| D5 | docker-compose에 MinIO 포함 | 동의 | 로컬 구성(인프라 담당) |
| D6 | 견적·주문번호는 KST 일별 순번, 9,999 초과 시 자릿수 확장 | 동의 | 4.2 발번 |
| D7 | AI 정확도는 수량·재질·후공정·납기 4필드, 되물음 필요 건은 "질문 발생"이 정답 | 동의 (테스트셋 구성 방법도 문서화) | AI 담당 문서 |

**정의서로 되돌린 것 (2026-10-19)** — 회사 승인 없이 팀이 정의서와 다르게 설계했던 항목

| 항목 | 이전 설계 | 지금 (정의서) |
|---|---|---|
| 장바구니 구조 | 견적서 1장 = 파일 1개, 장바구니 = 견적서 모음(`cart_items`) | **견적서 1장 = 품목 여러 개**(파일별 재질·수량·후공정), 합산 견적. 장바구니 = `DRAFT` 견적의 품목 목록 (F1-06, 9.3 `quote_items`, 회사 피드백 C9) |
| 견적 상태 | `DISCARDED` 추가, 검토 철회 | 8.1의 6개만. `DRAFT` 버리기는 soft delete, 검토 철회 없음 |
| 주문 반려 시점 | `RECEIVED → REJECTED`도 허용 | `REVIEWING → REJECTED`만(운영자, 사유 필수. 모든 주문이 `REVIEWING`을 거치므로 — C1) |
| 제작 상태 단위 | 제작 단계만 품목 단위 | **주문 단위**(8.2). 재제작 횟수는 주문(8.3)과 품목(C12) 둘 다 기록 |
| 외부 연동 계약 | 품목 경로 + `productionAttemptNo` | 9.4 그대로 `POST /orders/{orderNo}/status-events` + `{toStatus, reason, occurredAt, source}`. 늦은 이벤트는 C6 규칙 |
| 이력 임베딩 저장 | 버전별 `embeddings` 테이블 | 9.3 그대로 `print_history.embedding` 컬럼(+ `embedding_version`). 버전 변경은 배포 전 백필 |
| 300만 원 검토 시점 | 견적서별 + 합산 구매는 주문 검토 승인 후 결제(R3) | 견적서 합계로 견적 단계에서 `IN_REVIEW` (7장, C9) |

## 1. 전체 구조

```mermaid
erDiagram
    users ||--o{ refresh_families : "로그인"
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

    service_clients |o--o{ order_status_events : "외부 호출"
```

- `outbox_events`, `idempotency_keys`, `daily_sequences`, `login_attempts`, `rate_limit_counters`는 다른 테이블과 FK 없이 동작하는 보조 테이블. 마스터·정책(`machine_profiles`, `materials`, `finishes`, `material_finishes`, `policy_settings`, `pricing_policies`)의 관계는 5장 그림에만 표시
- 그림에서 생략한 사용자 FK: `payments.confirmed_by`, `review_tasks.assignee_id·resolved_by`, `quote_revisions.created_by`, `policy_settings.updated_by`, `pricing_policies.published_by` → 모두 `users.id`
- 그림에서 생략한 그 밖의 FK: `uploaded_files.current_analysis_job_id` → `analysis_jobs`, `quotes.source_order_id` → `orders`(재주문), `ai_call_logs.input_file_id` → `uploaded_files`, `quote_revision_items.output_mesh_analysis_id`·`order_items.output_mesh_analysis_id` → `mesh_analyses`, `refresh_tokens.user_id`·`order_status_events.actor_user_id` → `users`, `order_items.file_id` → `uploaded_files`, `ai_call_logs.print_history_id` → `print_history`

**흐름 요약**: 파일 업로드 → 불변 키로 고정·분석 작업 등록 → 견적 작성(`DRAFT`, 품목 = 파일 + 옵션을 여러 개 담음 = 장바구니) → [견적 받기] → 견적서 확정(`QUOTED`, 리비전 + 품목 스냅샷 저장) 또는 검토(`IN_REVIEW`) → 구매(`POST /orders`) → 주문 1건 (견적서 1장 = 주문 1건, 품목 = 주문 품목) → 운영자 검토·결제 확인 → MES 제작(주문 단위 상태) → 출고

## 2. 모듈 1 · AI 주문 접수

```mermaid
erDiagram
    uploaded_files {
        uuid id PK
        varchar public_id UK "fil_8Kd2xQ"
        uuid owner_id FK "회원 소유 (비회원이면 null)"
        uuid guest_session_id FK "비회원 소유 (회원이면 null)"
        varchar kind "MODEL | SPEC_DOC"
        varchar format "STL | OBJ | PDF | PNG | JPG"
        varchar original_name
        varchar upload_key "서명 PUT용 임시 키 (uploads/{임의 값})"
        varchar storage_key "complete 때 새로 만든 불변 키 (files/{임의 값}, 내부 id 미포함)"
        bigint size_bytes "복사된 불변 객체 기준"
        char sha256 "워커가 불변 키에서 계산"
        varchar unit "MM | INCH"
        varchar status "UPLOADING | UPLOADED | INVALID"
        varchar reject_reason "complete에서 거절: FILE_TOO_LARGE | UNSUPPORTED_FILE_FORMAT"
        uuid current_analysis_job_id FK "가장 최근 분석 작업 (상태 표시용)"
        timestamptz created_at
        timestamptz deleted_at "원본 삭제 결정 (업무 트랜잭션)"
        timestamptz purged_at "원본 객체 삭제 완료 (커밋 후 비동기)"
    }
    quotes {
        uuid id PK
        varchar quote_no UK "Q-261020-0007 (4자리 이상)"
        uuid customer_id FK "회원 소유 (비회원이면 null)"
        uuid guest_session_id FK "비회원 소유 (회원이면 null)"
        varchar status "DRAFT | IN_REVIEW | QUOTED | ACCEPTED | REJECTED | EXPIRED (정의서 8.1)"
        text request_text "사양서 (글)"
        uuid spec_file_id FK "사양서 (PDF·이미지, P1)"
        text customer_note "자유 요청사항"
        date requested_due_date
        bool needs_review "AI 해석 2회 후 미확정, 또는 스키마·호출 실패 회차 2회"
        uuid source_order_id FK "재주문으로 만든 경우 원래 주문"
        int current_revision_no "DRAFT는 null"
        timestamptz expires_at "QUOTED가 될 때마다 + 14일"
        timestamptz created_at
        timestamptz updated_at
        timestamptz deleted_at "DRAFT 버리기 (soft delete)"
    }
    quote_items {
        uuid id PK
        uuid quote_id FK
        int item_no "견적 안 순번. 1부터 발급 순서대로, 뺀 번호는 재사용 안 함, 99까지만 발급"
        uuid file_id FK "3D 파일 (MODEL)"
        varchar material_code "미확정이면 null"
        int quantity "1 ~ 10,000. 미확정이면 null"
        varchar_arr finish_codes "고객이 고른 것 (필수 후공정은 계산 때 서버가 추가)"
        numeric layer_height_mm "생략 시 장비 기본값"
        text requested_material_text "마스터에 없는 재질 요청 원문"
        text requested_finish_text "마스터에 없는 후공정 요청 원문"
        jsonb draft_options "재주문·AI 제안으로 미리 채운 값 (참고용)"
        timestamptz added_at
        timestamptz removed_at "DRAFT에서 뺌 (soft)"
    }
    ai_call_logs {
        uuid id PK
        varchar kind "INTERPRET | DFM_EXPLAIN | EMBED"
        uuid quote_id FK "견적 관련 호출이면 (EMBED는 null)"
        uuid mesh_analysis_id FK "EMBED 대상 (분석 결과)"
        uuid print_history_id FK "EMBED 대상 (이력 백필·가져오기)"
        varchar embedding_version "EMBED일 때 요청한(활성) 버전 — 실패 행에도 기록"
        int round "INTERPRET 되물음 회차"
        int attempt_no "같은 회차 안의 호출 순번 (스키마 실패 재시도)"
        uuid input_file_id FK "모델에 실제로 넘긴 사양서 파일 (P1). 백업 경로로 글만 해석했으면 null"
        text input_text "개인정보 마스킹 후"
        text raw_output "모델 원출력, 개인정보 마스킹 후 (JSON이 아니어도 저장)"
        jsonb result "검증 통과한 결과, 개인정보 마스킹 후"
        bool schema_valid
        varchar model
        varchar prompt_version
        int latency_ms
        varchar error "실패 시"
        timestamptz created_at
    }
    guest_sessions {
        uuid id PK
        char token_hash UK "쿠키 토큰의 해시"
        timestamptz created_at
        timestamptz last_seen_at
        timestamptz expires_at "마지막 활동 + 30일 (활동할 때마다 다시 계산)"
        uuid claimed_by FK "가져간 사용자 (마지막)"
        timestamptz closed_at "남은 파일·견적이 없어 닫힘"
    }
```

- **견적서 1장 = 품목 여러 개** (정의서 F1-06 "다중 파일·다중 품목(장바구니)", 9.3 `quote_items`, 회사 피드백 C9). 품목 = 3D 파일 1개 + 재질·수량·후공정·레이어 두께. 같은 파일을 품목 두 개로 담을 수 있음(옵션 비교). `item_no`는 견적 안에서 1부터 발급 순서대로 붙이고 뺀 번호는 재사용하지 않음. **발급 번호는 99까지**(뺀 품목을 포함해 100번째 번호가 필요하면 추가 불가 `400`) → 주문 품목 번호 `ORD-…-NN`(정의서 9.1, 2자리)와 항상 1:1. 견적 금액은 품목 합계의 합(합산 견적)
- **장바구니 = `DRAFT` 견적의 품목 목록**: 품목 추가·수정·빼기는 `DRAFT`에서만(`removed_at`으로 soft 삭제). [견적 받기]로 확정(`QUOTED`)된 뒤에는 옵션 변경(같은 견적의 새 리비전, R2)으로만 바뀜. 구매는 견적서 단위(`POST /orders { quoteNo, revisionNo }`) → 주문 1건 = 견적서 1장, 주문 품목 = 리비전의 품목 스냅샷
- **업로드 파일 고정** (순서가 중요)
  1. `complete`는 주체 행(사용자·비회원 세션)을 공유 잠금으로 잡은 뒤(공통 잠금 순서) `UPDATE uploaded_files SET status = 'UPLOADED' WHERE id = :id AND status = 'UPLOADING' AND deleted_at IS NULL AND <소유 조건>`으로 **파일 행을 잠그고 이긴 요청만** 진행. 진 요청·재호출은 상태로 판단: 거절된 파일(`INVALID` + `reject_reason`)이면 처음과 같은 `413`/`400`, 그 밖에 삭제된 파일(1시간 정리, 업로드 뒤 사양서 정리·교체·탈퇴·비회원 정리)이면 `410 FILE_DELETED`, 업로드가 끝난 파일이면 파일 상태와 있으면 분석 작업
  2. 이긴 요청이 임시 키를 **매번 새로 만든 불변 키**(`files/{임의 값}`, 경로에 내부 id를 넣지 않음)로 서버 측 복사. 복사 전에 임시 객체 크기를 HEAD로 확인해 100MB 초과면 복사하지 않음. 복사본의 크기·확장자도 다시 확인. HEAD는 시간 제한 5초, 복사는 30초 — 넘거나 저장소가 오류(5xx·연결 실패)를 내면 롤백(파일은 `UPLOADING`으로 남아 다시 호출 가능, 남은 복사본은 고아 정리) → `503 STORAGE_UNAVAILABLE`(+`Retry-After`, 같은 `complete`를 다시 호출). HEAD가 임시 객체를 찾지 못하면(PUT이 아직 안 끝남) 롤백 + `409 UPLOAD_NOT_FOUND`(서명 URL이 아직 유효하면 같은 URL로 다시 PUT, 지났으면 새로 업로드). 잠금을 쥔 채 무한정 기다리지 않음. 크기·형식이 어긋나면 롤백하지 않고 **같은 트랜잭션에서** 파일을 `INVALID` + `reject_reason` + `deleted_at`으로 커밋(`storage_key`는 기록하지 않음)한 뒤 임시 키·복사본 즉시 삭제 → 다른 `complete`가 끼어들 틈이 없고, 상한·가져오기·세션 판정에서 자동으로 빠짐. 복사 중에는 같은 주체의 배타 잠금 요청(비회원 업로드 URL 발급·견적 생성)이 기다림(서버 측 복사라 수 초)
  3. 같은 트랜잭션에서 `storage_key`·`size_bytes` 기록 + 분석 작업 생성 → 커밋 후 임시 키 삭제
  4. 커밋 전에 실패하면 전부 롤백되고 파일은 `UPLOADING`으로 남아 `complete`를 다시 부를 수 있음(남은 복사본은 DB에 키가 없으므로 3.1 고아 객체 정리로 지움)
  5. 다시 호출되면 **저장소를 건드리지 않고** 기존 작업을 돌려줌 → 같은 서명 URL로 다시 올려도 불변 원본은 바뀌지 않음
  6. 이후 분석·3D 뷰어·출력 파일은 모두 불변 키만 읽음. 업로드 URL을 받고 1시간 안에 `complete`되지 않은 `UPLOADING` 파일은 정리 작업이 `deleted_at`을 기록(URL 유효 5분, 100MB 업로드에 충분한 여유)(1번 조건 때문에 늦게 온 `complete`가 이기지 못함). `uploads/`에 남은 객체는 1일 뒤 자동 삭제
- 사양서는 글(F1-03, P0)과 PDF·이미지(F1-04, P1) 모두 받음. 사양서는 견적서(품목 전체)에 하나
- **서명 URL 헤더**: PUT은 형식별 `Content-Type`을 서명에 고정, GET은 형식별 `Content-Type`과 `Content-Disposition: attachment`를 지정 → 사양서로 올린 HTML 등이 저장소 도메인에서 웹 페이지로 열리지 않음
- **품목의 파일 검증** (`POST /quotes`의 `items[]`, `POST /quotes/{quoteNo}/items`): 본인 소유·`kind = MODEL`·`status = UPLOADED`인 파일만(**파일 행 공유 잠금(id 순) → 견적 행 배타 잠금** 순서로 잡고 소유 확인 — 가져오기·`complete`와 같은 순서라 교착 없음). 삭제됐으면 `410 FILE_DELETED`(먼저 확인), `UPLOADING`이면 `409 FILE_NOT_READY`, `INVALID`이면 `422 FILE_INVALID`. 같은 견적에 같은 파일을 여러 품목으로 담는 것은 허용. `spec_file_id`는 파일 행을 **배타 잠금**으로 잡고(같은 사양서를 두 견적에 동시에 붙여도 하나만 성공, 다른 쪽은 `400`. unique 위반도 `400`으로 바꿔 응답) 본인 소유·`kind = SPEC_DOC`·`status = UPLOADED`·삭제되지 않은 파일만(`POST /quotes`와 `PATCH /quotes/{quoteNo}` 모두). **사양서 파일은 견적 1건 전용**(다른 견적에 쓰려면 다시 올림). `PATCH`로 바꾸거나 뺀 이전 사양서는 다시 쓸 수 없으므로 같은 트랜잭션에서 `deleted_at` 기록. 견적에 한 번도 붙지 않은 사양서는 업로드 후 24시간이 지나면 정리 작업이 삭제 → 견적·3D 파일·사양서의 소유자가 항상 같음
- AI 해석은 제안만 하고 옵션 확정은 고객이 함. 제안은 품목별(수량·재질·후공정 — 파일 이름·치수로 어느 품목인지 가리킴)과 견적 공통(납기)으로 나뉘며 고객이 품목에 반영. 2회 후에도 필수 필드(재질·수량)가 미확정인 품목이 있으면 `needs_review = true`. 스키마 검증 실패나 AI 호출 오류(시간 초과·서버 장애)가 1회 재시도까지 실패한 회차도 회차로 세며(그 회차는 수동 입력 유도 — 회사 피드백 C10), 그런 회차가 2회에 이르러도 `needs_review = true`(정의서 7장 "스키마 검증 반복 실패", 11장 "AI 실패 시 검토 큐"). AI 호출은 잠금 밖에서 하고, 로그·`needs_review` 저장은 계정(또는 세션)·소유를 재확인하고 견적 행을 잠근 뒤 회차를 다시 세는 짧은 트랜잭션에서(동시 요청으로 상한을 넘은 결과는 버림) → 탈퇴·가져오기를 오래 막지 않고, 탈퇴 뒤 원문 로그가 새로 저장되지 않음
- **AI 호출 로그 (`ai_call_logs`로 통합)**: 사양서 해석(`INTERPRET`), DFM 설명(`DFM_EXPLAIN`), 임베딩(`EMBED`) 모두 기록. 같은 회차의 재시도도 `attempt_no`로 구분. 입력·원출력은 저장 전에 개인정보 마스킹 (정의서 10장). 되물음 횟수는 `INTERPRET` 로그의 `round`로 셈
- **견적 버리기**: 고객은 `DRAFT` 견적만 버릴 수 있음 → `deleted_at` 기록(soft delete, 정의서 9.3. 상태를 추가하지 않음). 버린 견적은 목록·상한 계산에서 빠지고 번호는 재사용하지 않음. 그 견적 전용 사양서는 같은 트랜잭션에서 삭제 처리. `IN_REVIEW` 견적은 철회할 수 없고 결과를 기다림(검토 큐로 갈 때 이미 로그인한 회원 — C11)
- **남용 방지**: 비회원 세션당 파일 20개(삭제되지 않은 파일은 **업로드 중(`UPLOADING`)까지 모두 셈** — 업로드 URL을 받는 순간 자리를 차지하고 1시간 정리·삭제 때 풀림. 크기·형식으로 거절된 파일은 바로 삭제 처리되므로 자동으로 빠지고, 파싱 실패 `INVALID`는 원본이 남으므로 셈. 넘으면 `429`(`details.reason: GUEST_FILE_LIMIT`)와 함께 로그인 안내 → 로그인 후 가져오면 회원 기준으로 계속 업로드). 진행 중 `DRAFT`(버리지 않은 것)는 회원 계정당 50개, 비회원 세션당 20개. 견적당 품목 99개. 견적 생성은 하루 기준 회원 계정당 100건, 비회원 세션·IP당 50건(버린 견적 포함해 셈). AI 해석·가입·로그인에도 IP·계정 기준 호출 제한
  - **개수 상한 검사**: 상한을 검사하는 생성 요청(비회원 업로드 URL 발급·견적 생성·재주문)은 주체 행(사용자·비회원 세션)을 공유 대신 **배타 잠금**으로 잡고 센 뒤 만듦(회원 업로드 URL 발급은 파일 상한이 없어 공유 잠금). 품목 추가는 견적 행을 배타 잠금으로 잡고 다음 번호(= 발급된 최대 `item_no` + 1)가 99 이하인지 확인 → 동시 요청으로 상한을 넘지 못함. 가져오기는 회원의 진행 중 `DRAFT` 상한을 검사하지 않음(옮긴 뒤 상한을 넘으면 새 견적 생성만 막힘)
- **비회원 (R4)**
  - 첫 업로드 전에 프론트가 `POST /guest-session`을 한 번 불러 임시 세션을 만듦(유효한 세션 쿠키가 있으면 그대로 돌려줌). httpOnly 쿠키로 토큰 전달, DB에는 해시만 저장. 업로드 URL 발급은 세션을 만들지 않음 → 파일 여러 개를 동시에 올려도 세션이 하나
  - 세션 만료는 **마지막 활동 + 30일**(활동할 때마다 다시 계산, 생성 시점 기준 상한 없음) → 확정한 견적의 유효기간(14일)보다 항상 김
  - `uploaded_files`·`quotes`는 회원 또는 비회원 세션 중 **정확히 하나**가 소유 (CHECK 제약). 품목의 파일과 견적의 소유자는 항상 같음
  - 비회원이 할 수 있는 것: 파일 업로드, 견적 작성·품목 담기·AI 해석·미리보기·견적 받기·옵션 변경·버리기. 결과가 검토 대상이면 로그인 요구(C11)
  - **가져오기는 파일 단위, 고객이 고른 것만**: 로그인·가입해도 자동으로 옮기지 않음. 고객이 목록에서 파일을 고르면 **그 파일과 연결된 묶음 전체**를 함께 옮김 — 고른 파일을 품목으로 쓰는 세션의 견적 전부, 그 견적들의 모든 품목 파일·사양서, 그 파일들을 또 쓰는 다른 견적… 으로 이어지는 파일↔견적 연결을 끝까지 따라간 묶음(한 파일을 여러 견적에 담을 수 있으므로 견적 하나만 옮기면 남은 견적이 회원 파일을 가리키게 됨) → 한 파일·한 견적의 소유자가 둘로 갈리지 않음. 견적에 붙지 않은 파일은 그 파일만 옮김. 목록은 파일마다 함께 옮겨질 파일·견적 번호를 보여 줌. 가져오기는 세션 행(배타) → 묶음의 파일 전부(id 순, 사양서 포함) → 묶음의 견적 전부(id 순)를 잠근 뒤 소유를 확인하고 옮김(세션 배타 잠금 중에는 비회원 쓰기가 막혀 묶음이 그 사이 커지지 않음)(세션 배타 잠금 중이라 그 사이 품목·사양서가 바뀌지 않음). 품목 추가도 파일 행을 잠근 상태에서 소유를 확인. 가져올 목록에는 업로드가 끝났고 삭제되지 않은 3D 파일(`MODEL`, `UPLOADING` 제외 — 고르면 `409 FILE_NOT_READY`, 삭제된 파일을 고르면 `410 FILE_DELETED`)만 나오고, 각 파일에 함께 옮겨질 파일·견적 번호(연결된 묶음)를 표시. 사양서는 견적과 함께 옮겨짐(사양서 파일을 직접 고르면 `400 VALIDATION_FAILED`)
  - 고르지 않은 파일·견적은 세션에 그대로 남고 **세션 토큰도 유지**. 세션에 남은 것(3D 파일·견적·업로드 중인 파일. 업로드가 끝났는데 견적에 붙지 않은 사양서는 세지 않고 정리 대상)이 없으면 `closed_at`을 기록하고 토큰 무효
  - **세션 행 잠금**: 비회원의 **모든 쓰기 요청**(업로드·견적 생성·품목 추가·수정·확정·옵션 변경·버리기 등)은 업무 트랜잭션 안에서 세션 행을 공유 잠금으로 잡고 열려 있는지(닫히지 않음·미만료) 확인. 단 상한을 검사하는 업로드 URL 발급·견적 생성은 같은 행을 배타 잠금(개수 상한 검사). 가져오기는 세션 행을 배타 잠금으로 잡은 뒤 파일(id 순) → 견적(id 순)을 잠그고 옮긴 다음 "남은 것 없음"을 판정 → 가져오기와 비회원 쓰기(품목·사양서 교체·새 파일 포함)가 동시에 진행되지 않고, 닫힌 세션에 새 파일이 생기지 않음. 활동 시각(`last_seen_at`·`expires_at`) 갱신은 업무 트랜잭션 밖에서 1분에 한 번만 한 문장으로(`WHERE closed_at IS NULL AND expires_at > now()`, 행이 잠겨 있으면 `SKIP LOCKED` 하위 질의로 기다리지 않고 다음 기회로 넘김), 이때 쿠키도 다시 내려 `Max-Age`를 서버 만료와 맞춤 → 브라우저가 서버보다 먼저 쿠키를 지우지 않음
  - **빈 세션 정리**: 삭제된 것을 포함해 파일·견적 행이 하나도 없는 세션만 만료 후 삭제(삭제된 파일 행이 남은 세션은 30일 정리 뒤에도 행을 남김)(업무 기록이 아님). `POST /guest-session`은 IP 기준 호출 제한
  - 가져오기는 만료되지 않은 세션을 `CUSTOMER` 계정으로만. 운영자·관리자 계정으로는 불가
  - 로그인 전에 받은 업로드 URL의 `complete`는 Authorization 없이 세션 쿠키로 보냄(Authorization이 있으면 회원으로 판단해 비회원 파일은 404) → 끝난 뒤 가져오기 (프론트 계약)
  - 정리: **세션 소유로 남은 파일** 중 회원 견적·주문 품목이 참조하지 않는 것만, 세션 만료 후 30일이 지나면 `deleted_at`을 기록하고 `original_name`을 비움(이미 삭제 처리된 세션 소유 파일 — 거절·1시간 정리·사양서 정리·교체된 사양서 — 의 `original_name`도 모두 비움)(원본 객체는 공통 규칙대로 커밋 후 삭제). 견적 행은 물리 삭제하지 않지만 고객이 쓴 글(견적의 `request_text`·`customer_note`, 품목·리비전 품목의 `requested_material_text`·`requested_finish_text`, 그 견적의 `ai_call_logs` 입력·원출력·결과)은 비우고 그 견적의 사양서 원본도 삭제. 원본이 삭제된 파일이 품목에 있는 견적은 확정·구매 불가

## 3. 모듈 2 · AI 견적

### 3.1 형상 분석 (비동기)

```mermaid
erDiagram
    analysis_jobs {
        uuid id PK "메시지의 jobId"
        uuid file_id FK
        varchar trigger "UPLOAD | CUSTOMER_RETRY | OPERATOR_REANALYZE"
        varchar analysis_key "재사용 키 (워커가 해시 계산 후 채움)"
        varchar analyzer_version
        varchar status "QUEUED | RUNNING | SUCCEEDED | FAILED"
        varchar failure_reason "PARSE_ERROR | WORKER_ERROR | QUEUE_TIMEOUT"
        int attempts
        int max_attempts "기본 3"
        uuid attempt_id "현재 점유한 실행의 시도 식별자"
        timestamptz lease_until "점유 만료 시각"
        timestamptz attempt_started_at "이번 시도 시작"
        timestamptz attempt_deadline_at "이번 시도 실행 기한 (시작 + 15분, 작업 전체 기한 이하)"
        timestamptz next_attempt_at "재시도 가능 시각"
        timestamptz queue_deadline_at "첫 점유 대기 기한 (기본 queued_at + 30분)"
        timestamptz job_deadline_at "작업 전체 기한 (기본 queued_at + 90분)"
        timestamptz last_published_at "마지막 발행 시각"
        timestamptz post_process_started_at "완료 후처리(임베딩·화면 알림)를 맡은 시각"
        timestamptz post_process_completed_at "완료 후처리를 모두 마친 시각"
        int post_process_attempts "감시기 재처리 횟수 (최대 3)"
        text last_error
        uuid mesh_analysis_id FK "성공 시"
        bool reused "같은 analysis_key 결과가 있어 측정을 건너뜀"
        timestamptz queued_at
        timestamptz finished_at
    }
    mesh_analyses {
        uuid id PK
        varchar analysis_key UK "sha256 + unit + analyzer_version + settings_hash"
        varchar analyzer_version
        varchar settings_hash
        varchar unit "MM | INCH (입력 단위)"
        varchar measured_target "ORIGINAL | REPAIRED"
        varchar repair_status "NOT_NEEDED | SUCCEEDED | FAILED"
        varchar output_storage_key "출력용 파일 (mm 기준, 수리본 포함). 원본이 mm이고 수리 불필요면 null"
        numeric bbox_x_mm "원본 방향 기준"
        numeric bbox_y_mm
        numeric bbox_z_mm
        jsonb orientations "축 정렬 6방향별 bbox·overhang_ratio"
        numeric volume_mm3 "수리 실패면 null"
        numeric surface_area_mm2
        numeric overhang_ratio "원본 방향 기준"
        bool is_watertight
        bool is_manifold "비매니폴드 모서리·꼭짓점 없음"
        bool has_self_intersection "자기교차 있음"
        int triangle_count
        numeric wall_thickness_p01_mm "벽 두께 분포 하위 1% (실제 최솟값 아님)"
        numeric min_feature_mm
        bool has_enclosed_cavity
        jsonb features "RAG용 특징값 원본"
        vector embedding "특징 벡터 (활성 버전으로 생성. 차원·구성은 AI 담당 확인)"
        varchar embedding_version "embedding을 만든 버전 (활성 버전과 다르면 다시 생성)"
        varchar preview_storage_key "원본이 10MB를 넘으면 간략화한 미리보기 메시 (회사 피드백 D1). 아니면 null"
        timestamptz created_at
    }
    outbox_events {
        uuid id PK
        varchar event_type "ANALYSIS_REQUESTED"
        uuid aggregate_id "analysis_jobs.id"
        jsonb payload
        varchar status "PENDING | PUBLISHED"
        int publish_attempts
        timestamptz available_at "발행 가능 시각 (재시도 대기)"
        text last_error
        timestamptz created_at
        timestamptz published_at
    }
    print_history {
        uuid id PK
        varchar history_no UK "PH-0001"
        date printed_date
        varchar shape_ref "SHP-019"
        varchar material_code
        numeric layer_height_mm
        int quantity
        int predicted_print_seconds
        int actual_print_seconds
        numeric predicted_material_mm3 "더미 ml × 1000"
        numeric actual_material_mm3
        bool defect
        varchar defect_type
        bool reprinted
        jsonb features
        vector embedding "특징 벡터 (정의서 9.3 embedding vector 컬럼)"
        varchar embedding_version "embedding을 만든 버전"
    }
```

**역할 분담**

| 구성 요소 | 책임 |
|---|---|
| NestJS API | 업로드 파일 고정, 분석 작업 등록(`analysis_jobs` + `outbox_events`를 한 트랜잭션에), 상태 조회, DFM 판정·가격 계산, 임베딩 생성, `LISTEN`으로 알림 수신 → SSE |
| 발행기 (NestJS 스케줄러) | `outbox_events`의 `PENDING`을 Pub/Sub에 발행 후 `PUBLISHED`로 변경하고, 같은 문장에서 작업의 `last_published_at` 갱신. 실패하면 `PENDING` 유지·재시도 |
| 감시기 (NestJS 스케줄러) | 기한 초과·점유 만료·재시도 대기 작업 처리, 끝나지 않은 완료 후처리 복구 (아래) |
| Python 워커 (별도 VM) | Pub/Sub Pull로 메시지 수신 → DB에서 작업 점유(커밋) → ACK → 트랜잭션 밖에서 불변 키를 읽어 측정·수리·출력용 파일·(10MB 초과면) 미리보기 메시 생성(별도 프로세스, 시도 기한 15분) → 결과 저장 + `pg_notify` (짧은 한 트랜잭션) |
| 프론트 | SSE 신호를 받으면 다시 조회. 분석 중에는 3초 간격 재조회로 알림 유실에 대비 |

**규칙**
- **분석 대상**: `kind = MODEL` 파일만. 사양서(`SPEC_DOC`)는 분석 작업을 만들지 않음
- **작업 생성은 1번**: `complete`의 이긴 요청만 작업을 만듦(2장 업로드 고정 참고). 진행 중 작업은 파일당 1개(부분 unique)
- **메시 오류** (정의서 6.3): watertight 아님·비매니폴드·자기교차 중 하나라도 있으면 자동 수리 대상. 수리 뒤 세 조건을 다시 측정해 모두 해소되면 `repair_status = SUCCEEDED`(DFM `MESH_ERROR = WARN`), 하나라도 남으면 `FAILED`(`MESH_ERROR = FAIL`, 계산하지 않음). 세 값은 수리 전 원본에서 잰 값(원인 설명용). 자기교차는 삼각형끼리 교차하는지로 판정(밀폐 공동처럼 안쪽 셸이 겹쳐 있는 것은 해당 없음)
- **계산 가능한 분석 결과**: `SUCCEEDED`이면서 `repair_status`가 `FAILED`가 아닌 결과. 수리에 실패한 메시(세 조건 중 하나라도 남음)는 부피가 정해지지 않아 계산하지 않음 → `MESH_ERROR = FAIL`로 검토 큐(`calc_status = NOT_COMPUTED`)
- **견적이 쓰는 분석 결과**: 확정된 리비전은 리비전의 `mesh_analysis_id`. 미리보기·견적 받기는 **그 파일의 가장 최근 계산 가능한 결과**. "최근"은 이 문서 전체에서 **그 파일의 분석 작업 `finished_at` 기준**(재사용으로 연결된 결과는 결과의 생성 시각이 아니라 연결한 작업의 완료 시각으로 셈). `current_analysis_job_id`는 화면의 진행 상태 표시용이며, 재분석이 진행 중이거나 실패해도 기존 결과로 계속 계산
- **재사용**: 워커가 불변 키를 읽으며 sha256을 계산해 `uploaded_files.sha256`·`analysis_jobs.analysis_key`를 채우고, 같은 `analysis_key`의 성공 결과가 있으면 측정을 건너뛰고 연결(`reused = true`). 클라이언트가 보낸 해시는 신뢰하지 않음. `reused`는 운영자·관리자에게만 노출
- **형식 검증**: 크기·확장자는 `complete`에서, STL/OBJ 파싱은 워커에서. 파싱할 수 없으면 작업 `FAILED`(`PARSE_ERROR`). 파일을 `INVALID`로 바꾸는 것은 **그 파일에 성공 결과가 한 번도 없을 때만**(업로드 직후 분석이든 재분석이든 같음). 성공 결과가 있는 파일은 재분석이 실패해도 상태를 바꾸지 않음. 판정은 워커의 실패 저장 트랜잭션 안에서 조건부 한 문장(`... WHERE id = :fileId AND status = 'UPLOADED' AND NOT EXISTS (그 파일의 SUCCEEDED 작업)`)이고, 파일당 진행 중 작업은 1개라 성공 저장과 겹치지 않음. 파일이 `INVALID`가 되면 그 파일의 견적은 미리보기·확정·구매 불가(이미 만든 주문에는 영향 없음, 운영자 판단). 파싱 실패는 고객 입력 오류라 검토 큐로 보내지 않고 재업로드 안내
- **역할**: DB가 작업 상태의 기준이고, Pub/Sub 메시지는 워커를 깨우는 신호
- **작업 점유 (원자적)**
  ```sql
  UPDATE analysis_jobs
     SET status = 'RUNNING', attempt_id = :newAttemptId, attempts = attempts + 1,
         attempt_started_at = clock_timestamp(),
         attempt_deadline_at = LEAST(clock_timestamp() + interval '15 minutes', job_deadline_at),
         lease_until = LEAST(clock_timestamp() + interval '3 minutes', job_deadline_at)
   WHERE id = :jobId
     AND attempts < max_attempts
     AND clock_timestamp() < job_deadline_at
     AND (
           (status = 'QUEUED' AND (next_attempt_at IS NULL OR next_attempt_at <= clock_timestamp()))
        OR (status = 'RUNNING' AND lease_until < clock_timestamp())
     )
  RETURNING id, attempt_id, attempt_deadline_at, lease_until,
            attempt_deadline_at - clock_timestamp() AS remaining;
  ```
  - 점유 문장이 **커밋된 뒤 ACK**. 분석은 DB 트랜잭션 밖에서 별도 프로세스로 실행
  - 분석 중 1분마다 점유 연장: `SET lease_until = LEAST(clock_timestamp() + interval '3 minutes', attempt_deadline_at) WHERE id = :jobId AND status = 'RUNNING' AND attempt_id = :mine AND lease_until > clock_timestamp() AND clock_timestamp() < attempt_deadline_at`. 0행이면(점유를 잃었거나 기한이 지남) 분석 프로세스를 즉시 종료하고 아무것도 쓰지 않음
  - **시도 기한**(`attempt_deadline_at` = 시도 시작 + 15분, 작업 전체 기한을 넘지 않음)이 되면 워커가 분석 프로세스를 강제 종료(점유 결과로 받은 남은 시간 `remaining`을 워커의 단조 시계로 잼 → 워커 VM 시계 차이와 무관) → 점유도 그 시각에 만료되므로 감시기가 재시도 또는 실패 처리
  - 점유 실패(이미 끝났거나, 다른 실행이 유효하게 점유 중이거나, 재시도 대기 전이거나, 한도·전체 기한 초과) → 처리하지 않고 ACK
  - Pub/Sub의 ACK 기한 연장 기능에 의존하지 않음
- **워커의 모든 쓰기는 유효한 내 점유일 때만**: `WHERE id = :jobId AND status = 'RUNNING' AND attempt_id = :mine AND lease_until > clock_timestamp() AND clock_timestamp() < attempt_deadline_at`. 갱신된 행이 0개면 점유가 넘어갔거나 기한이 지난 것이므로 **트랜잭션 전체를 버림** → 기한을 넘긴 시도의 늦은 결과는 감시기가 처리하기 전이어도 저장되지 않음. 결과 저장은 분석이 끝난 뒤 짧은 한 트랜잭션
  - 성공: `mesh_analyses` 저장(`analysis_key` 충돌 시 기존 결과 사용) + 작업 `SUCCEEDED` + 파일이 `INVALID`였으면 `UPLOADED`로 복구 + `pg_notify`
  - 일시 오류: 작업 `QUEUED`, `next_attempt_at = now() + 대기시간`, `last_error`
  - 시도 한도 초과: 작업 `FAILED`(`WORKER_ERROR`) + `pg_notify`
  - 파일 결함: 작업 `FAILED`(`PARSE_ERROR`) + 그 파일에 성공 결과가 한 번도 없으면 파일 `INVALID` + `pg_notify`
  - 모든 종료 전이(`SUCCEEDED`·`FAILED`, 워커든 감시기든)에서 `finished_at` 기록 → 감시기 5와 "최근" 판단의 기준
- **시각 기준**: 점유·연장·저장의 만료 판단은 `clock_timestamp()`(실제 시각). `now()`는 트랜잭션 시작 시각이라 트랜잭션이 길어지면 낡은 값이 됨. 감시기처럼 자동 커밋되는 한 문장은 `now()`와 실제 시각이 같으므로 `now()`를 써도 됨
- **감시기** (1~4의 쓰기는 조건부 한 문장. 5는 조건부 한 문장으로 후처리를 다시 맡은 뒤 아래 완료 후처리 순서(잠금 밖 AI 호출 → 짧은 트랜잭션)를 따름. 발행 대상은 `RETURNING`으로 받아 outbox에 넣고 같은 문장에서 `last_published_at = now()`)
  1. **전체 기한 초과**: `status = 'QUEUED'` 또는 (`status = 'RUNNING' AND lease_until < now()`)이고 `job_deadline_at < now()` → `FAILED`. 사유는 `attempts = 0`이면 `QUEUE_TIMEOUT`, 아니면 `WORKER_ERROR`(점유 만료였으면 `last_error`에 '점유 만료(시도 N)') → 알림. **워커가 점유한 뒤 죽고 워커 VM이 계속 내려가 있어도 여기서 반드시 끝남**
  2. **첫 점유 대기 초과**: `status = 'QUEUED' AND attempts = 0 AND queue_deadline_at < now()` → `FAILED`(`QUEUE_TIMEOUT`). 한 번이라도 시도한 작업은 재시도 대기 중이어도 이 조건으로 끝내지 않음
  3. **점유 만료**: `status = 'RUNNING' AND lease_until < now()`이고 `attempts >= max_attempts`면 `FAILED`(`WORKER_ERROR`). 아니면 `last_published_at`이 1분 이상 지났을 때만 재발행. 둘 다 `last_error`에 '점유 만료(시도 N)' 기록 → 운영자가 시간 초과·워커 종료를 구분
  4. **재시도 대기 끝**: `status = 'QUEUED' AND COALESCE(next_attempt_at, queued_at) <= now() AND ((last_published_at IS NULL AND queued_at < now() - interval '1 minute') OR last_published_at < now() - interval '1 minute')`(첫 발행 전 1분은 발행기에 맡김) → 재발행
  5. **완료 후처리 미완료**: 끝난 작업 중 `post_process_completed_at IS NULL`이고, (`post_process_started_at IS NULL`이고 `finished_at`이 1분 이상 지남) 또는 (`post_process_started_at`이 5분 이상 지남)이면 `post_process_started_at`을 조건부로 다시 찍고 이긴 인스턴스가 후처리를 다시 함(작업당 3번까지, `post_process_attempts`). 3번을 넘으면 `post_process_completed_at`을 찍고 포기(임베딩이 없으면 견적 때 한 번 더 시도하고, 그래도 없으면 `RAG_UNAVAILABLE`) → LISTEN하는 인스턴스가 없던 순간, 임베딩 저장 뒤 화면 알림 전에 인스턴스가 죽은 경우도 복구
  - 조건부 갱신이라 API 인스턴스가 여러 대여도 같은 작업을 동시에 재발행·실패 처리하지 않음. 워커는 outbox에 쓰지 않음
- **재분석**
  - 고객: 분석이 `WORKER_ERROR`·`QUEUE_TIMEOUT`으로 실패하고 계산 가능한 결과가 없는 자기 파일만 `POST /files/{fileId}/reanalyze`로 다시 요청 가능(파일당 하루 3번). 그 외 상태면 `409 ANALYSIS_NOT_RETRYABLE`
  - 운영자: `POST /admin/files/{fileId}/reanalyze`로 결과와 상관없이 새 작업 생성(워커 수정 후 등). 단 업로드가 끝나(`storage_key` 있음) 원본이 남아 있는 `MODEL` 파일만(사양서는 고객 경로와 같이 `404`, 그 외는 `409 ANALYSIS_NOT_RETRYABLE` / `410 FILE_DELETED`). 크기·형식으로 거절된 파일은 `storage_key`가 없고 삭제 처리돼 불가(`410 FILE_DELETED`)
  - 진행 중 작업이 있으면 `409 ANALYSIS_IN_PROGRESS`. 분석기 버전·설정이 같으면 기존 결과가 재사용되므로 측정을 다시 하려면 분석기 버전·설정을 바꿈
  - 재분석이 실패해도 기존 성공 결과는 그대로이고, 성공 결과가 있는 파일은 `INVALID`가 되지 않음
- **완료 후처리 (한 인스턴스만)**: 워커가 결과·실패를 저장하는 같은 트랜잭션에서 `pg_notify('analysis_events', jobId)`. 모든 API 인스턴스가 받지만 `UPDATE analysis_jobs SET post_process_started_at = now() WHERE id = :jobId AND post_process_started_at IS NULL RETURNING`으로 **이긴 한 인스턴스만** 후처리: ① 계산 가능한 결과(`SUCCEEDED`이고 수리 실패 아님)이고 `embedding`이 없거나 `embedding_version`이 활성 버전과 다를 때만 생성(AI 호출은 트랜잭션 밖, 호출 시간 제한 30초 — 감시기 5의 재처리 간격 5분보다 짧음. 이미 있으면 건너뛰고 ②로) ② 짧은 트랜잭션에서 임베딩 저장(`UPDATE mesh_analyses SET embedding, embedding_version WHERE id = :id AND (embedding_version IS DISTINCT FROM :active)`) + 그 파일을 쓰는 견적마다 `pg_notify('quote_events')` + `post_process_completed_at` 기록. 임베딩 생성이 실패하면 ②에서 화면 알림만 보내고 완료는 찍지 않음 → 감시기 5가 다시 처리. `NOTIFY`는 저장되지 않는 신호라 그 순간 LISTEN 중인 인스턴스가 없으면 사라짐 → 감시기 5와 프론트 3초 재조회가 함께 복구. 별도 완료 토픽 없음 → 인프라는 환경별 토픽·구독 1개
- **출력용 파일**: 워커는 입력 단위가 `INCH`이거나 메시를 수리했으면 **mm 기준으로 정규화한 출력용 파일**을 만들어 `output_storage_key`에 저장. 원본이 mm이고 수리가 필요 없으면 null(불변 원본을 그대로 출력). MES는 항상 mm 파일을 받음. 수리했으면 고객 화면에 수리 사실을 표시(`repair_status`, 회사 피드백 B12)
- **미리보기 메시** (회사 피드백 D1): 원본이 10MB를 넘으면 워커가 삼각형 수를 줄인 미리보기 메시(목표 5MB 이하, 원본 단위 그대로)를 만들어 `preview_storage_key`에 저장. 3D 뷰어(F1-02)는 있으면 미리보기, 없으면 원본을 받음(`GET /files/{fileId}/download-url?purpose=PREVIEW`). 치수·견적은 항상 원본(수리본) 측정값 기준이고 미리보기는 표시용
- **공유 파일 보관**: 출력용 파일·미리보기 메시는 소유자가 아니라 분석 결과 기준 경로에 두고 여러 견적·주문이 함께 씀. **시도마다 다른 경로**(`analyses/{analysis_key}/{attempt_id}/...`)에 쓰고 실제 키를 `output_storage_key`에 기록 → 같은 내용 파일의 동시 분석이나 점유를 잃은 이전 시도가 이미 커밋된 출력 파일을 덮어쓰지 않음. DB에 기록된 키만 유효. 형상 파생 파일이라 비회원 정리·탈퇴 때 지우지 않음(보관 기간은 기업 확인)
- **고아 객체 정리**: 하루 한 번 `files/`·`analyses/`에서 1일 지난 객체를 DB(`uploaded_files.storage_key`, `mesh_analyses.output_storage_key`·`preview_storage_key`)와 대조해 기록되지 않은 객체를 삭제(롤백된 업로드 복사본, 점유를 잃었거나 `analysis_key` 충돌에서 진 시도의 출력 파일)
- **회전 판정** (회사 피드백 B9): 워커가 축 정렬 6방향별 bbox와 오버행 비율을 `orientations`에 저장. 백엔드가 장비 빌드 크기와 비교해 원본 방향 우선, 회전해야만 들어가면 WARN + 들어가는 방향 중 Z가 가장 낮은 방향으로 출력시간 계산
  - 6방향은 **후보 방향**일 뿐 모든 회전을 검사한 것이 아님. 6방향 모두 안 들어가면 "출력 불가"로 단정하지 않고 `BUILD_VOLUME = FAIL`로 검토 큐에 보내 운영자가 최종 판단
- **벽 두께** (회사 답변 A1·피드백 B11): DFM 판정에는 두께 분포 하위 1% 값(`wall_thickness_p01_mm`)을 사용. `MIN_WALL` 판정은 **FAIL = 전역 `DFM.min_wall_fail_mm`(0.4mm) 미만**, **WARN = 선택한 재질의 `materials.min_wall_mm` 미만**(스탠다드 0.6, Tough·Durable·High Temp 0.8, Flexible 1.0). DFM은 재질이 정해진 뒤(미리보기·견적 받기·조정)에만 판정. `dfm_results.threshold`에는 FAIL이면 0.4, 아니면 그 재질의 WARN 기준(`min_wall_mm`)을 기록
- **임베딩 (컬럼, 정의서 9.3)**: `mesh_analyses.embedding`·`print_history.embedding`에 저장하고 만든 버전을 `embedding_version`에 함께 기록
  - **활성 버전은 배포 코드의 상수**(AI 모듈이 `embedShape` 결과와 함께 돌려주는 버전). 관리자 설정이 아니라 화면에서 바꿀 수 없고, 한 인스턴스의 생성·검색은 항상 같은 버전을 씀
  - 생성: 분석 성공 후처리에서 `embedding`이 없거나 버전이 다르면 만듦. 미리보기·견적 받기·옵션 변경·운영자 조정 때 대상 메시의 활성 버전 임베딩이 없으면 **잠금 밖에서 시간 제한(5초)을 두고** 한 번 만들고, 그래도 없으면 그 품목은 보정계수 1.0 + 검토 사유 `RAG_UNAVAILABLE`(미리보기는 `reviewRequired: true`) → 미리보기와 견적 받기가 같은 판정 함수를 씀(같은 입력·정책·임베딩 버전·이력 상태면 결과가 같음. 그 사이 임베딩이 새로 생기거나 이력·날짜가 바뀌거나 롤링 배포로 버전이 섞이면 달라질 수 있으므로 "미리보기 = 확정"을 단위 테스트 기준으로 쓰지 않음). 미리보기·견적 경로에서만(후처리·감시기 5는 해당 없음) 같은 (메시, 버전)에 최근 5분 안의 생성 실패(`ai_call_logs`의 EMBED 실패)가 있으면 호출하지 않고 바로 같은 결과를 냄, 인스턴스 안에서 같은 메시의 동시 호출은 하나로 합침
  - RAG 검색은 대상 메시와 이력 모두 **활성 버전으로 만든 `embedding`끼리만** 비교(`WHERE embedding_version = :active AND material_code = :m`). 이력이 적은 동안(수천 건 이하)은 인덱스 없이 **정확 검색**. 커지면 `print_history.embedding`에 부분 인덱스(근사 인덱스는 재질 필터를 검색 뒤에 적용해 후보가 모자랄 수 있으므로 pgvector 0.8 이상의 반복 스캔을 쓰거나 정확 검색 유지). **같은 재질 이력이 있는데 활성 버전 후보가 0건이면**(이력 임베딩 누락) 보정계수 1.0 + `RAG_UNAVAILABLE` → 조용히 1.0이 되지 않음
  - **버전 바꾸기 (배포 절차)**: ① 새 버전 코드로 백필 스크립트를 먼저 실행해 모든 이력과 열린 견적(`DRAFT`·`QUOTED`·`IN_REVIEW`) 품목 메시의 `embedding`·`embedding_version`을 새 버전으로 갱신(행 단위 조건부 `UPDATE … WHERE embedding_version IS DISTINCT FROM :new`) ② 백필이 끝난 뒤 새 버전 배포(배포 점검 항목). 롤링 배포 중 옛 버전 인스턴스는 이력 후보가 0건이 되어 그 시간대의 견적을 `RAG_UNAVAILABLE`로 검토 큐에 보낼 수 있음 → 배포 시간대를 짧게 하고 운영자에게 알림. 배포 점검과 서버 기동 때 "활성 버전 이력 수 = `print_history` 수"를 확인해 다르면 경고(백필 누락)
  - 이력 임베딩 복구: 매일 배치가 활성 버전이 아닌 이력(가져오기 때 생성 실패 등)을 채움

### 3.2 견적서 확정·검토

```mermaid
erDiagram
    quote_revisions {
        uuid id PK
        uuid quote_id FK
        int revision_no
        uuid pricing_policy_id FK
        varchar machine_profile_code "계산에 쓴 장비"
        varchar embedding_version "RAG에 쓴 임베딩 버전 (재현용)"
        varchar created_by_type "CUSTOMER | OPERATOR"
        uuid created_by FK
        text change_reason "운영자 단가 조정 사유"
        date requested_due_date "평가 당시 희망 납기"
        bigint items_total_krw "품목 합계의 합 (공급가)"
        bigint total_krw "견적서 합계(공급가) = items_total을 100원 단위로 1번 반올림. 주문이 그대로 복사"
        numeric vat_rate "계산에 쓴 부가세율"
        bigint vat_krw "원(total_krw × vat_rate). 청구 금액 = total_krw + vat_krw"
        varchar currency
        int lead_time_business_days "품목 중 최대"
        varchar dfm_verdict "품목 중 최악 PASS | WARN | FAIL"
        timestamptz created_at
    }
    quote_revision_items {
        uuid id PK
        uuid quote_revision_id FK
        uuid quote_id FK "quote_items와 복합 FK용"
        uuid quote_item_id FK "작업 중 품목 (quote_items)"
        int item_no "품목 번호 (quote_items.item_no 복사)"
        uuid file_id FK
        varchar calc_status "COMPUTED | NOT_COMPUTED (형상·엔진 계산 여부)"
        varchar pricing_source "ENGINE | MANUAL | null (가격 출처)"
        uuid mesh_analysis_id FK "그 파일의 가장 최근 계산 가능한 결과 (없으면 null)"
        uuid output_mesh_analysis_id FK "출력 파일을 정하는 결과: mesh_analysis_id가 있으면 같은 값, 없으면 최근 SUCCEEDED(수리 실패)"
        varchar material_code "옵션 미확정 시 null"
        text requested_material_text "마스터에 없는 재질 요청 원문"
        text requested_finish_text "마스터에 없는 후공정 요청 원문"
        int quantity "1 ~ 10,000. 옵션 미확정 시 null"
        varchar_arr finish_codes "필수 후공정은 서버가 항상 포함"
        numeric layer_height_mm
        varchar orientation "출력 방향 ORIGINAL | X_UP | Y_UP"
        int material_cost_krw "보정 후 개당 재료비. NOT_COMPUTED면 null"
        int machine_cost_krw "보정 후 개당 장비비"
        int finish_cost_krw "개당 후공정비 (PER_SURFACE 합)"
        int line_fixed_cost_krw "품목당 1회 후공정비 (PER_ITEM 합, 수량 무관 — 회사 답변 B5)"
        numeric rag_time_factor "장비비에만 적용 (회사 피드백 B2)"
        numeric rag_material_factor "재료비에만 적용"
        int cost_krw "보정 후 개당 원가"
        numeric margin_rate
        int margin_krw
        int unit_price_krw "할인 전 개당 단가 (MANUAL이면 최종 단가)"
        numeric quantity_discount_rate "MANUAL이면 1.0"
        bigint line_total_krw "품목 합계(공급가) = 원(단가 × 수량 × 할인율) + 품목당 후공정비"
        int lead_time_business_days
        varchar dfm_verdict "PASS | WARN | FAIL"
        jsonb breakdown "계산 중간값 전체 (MANUAL이면 조정 전 엔진 값 포함)"
    }
    dfm_results {
        uuid id PK
        uuid quote_revision_item_id FK
        varchar rule_code "BUILD_VOLUME | MESH_ERROR | MIN_WALL | MIN_FEATURE | OVERHANG | ENCLOSED_CAVITY"
        varchar verdict "PASS | WARN | FAIL"
        numeric measured_value
        numeric threshold
        text explanation "고객용 설명"
        varchar explanation_source "DEFAULT | AI"
        varchar explanation_model
        varchar explanation_prompt_version
    }
    rag_matches {
        uuid id PK
        uuid quote_revision_item_id FK
        uuid print_history_id FK
        int rank
        numeric similarity
        numeric time_ratio "실제/예측 출력시간"
        numeric material_ratio "실제/예측 재료량"
        bool excluded "불량 이력이라 계수에서 제외 (운영자 화면에 표시 — 회사 피드백 B3)"
    }
    review_tasks {
        uuid id PK
        varchar public_id UK
        uuid quote_id FK
        uuid quote_revision_id FK "검토 대상 리비전"
        varchar status "OPEN | APPROVED | ADJUSTED | REJECTED"
        jsonb reasons "[{code, detail, itemNo?}] — 코드 목록은 아래. 품목 사유는 itemNo 포함"
        uuid assignee_id FK
        text resolution_note "운영자 메모 (승인·조정·반려 시)"
        text rejection_reason "반려 시 필수"
        timestamptz expected_reply_at "정책의 검토 회신 목표 시간으로 계산"
        uuid resolved_by FK
        timestamptz resolved_at
        timestamptz created_at
    }
```

- **리비전 = 견적서 전체의 스냅샷**: 리비전마다 그때의 모든 품목을 `quote_revision_items`로 복사해 계산(품목마다 1행). 리비전은 [견적 받기], **고객 옵션 변경**, 운영자 조정 시 생성. 한 번 저장하면 수정하지 않음(예외: 커밋 후 비동기로 채우는 `dfm_results`의 AI 설명 필드, 탈퇴·비회원 정리 때 비우는 고객 원문 필드. 판정·측정값·가격은 그대로). `DRAFT` 견적은 리비전 0개
- 정의서 9.3의 엔티티 이름을 따라 작업 중 품목은 `quote_items`, DFM 판정 테이블은 `dfm_results`
- **수량**: 품목마다 1 ~ 10,000개(더 많으면 `400`). 합계 금액 컬럼은 `bigint`
- **필수 후공정**: `finishes.required = true`인 후공정(기본 후처리, 서포트 제거)은 고객이 보내지 않아도 서버가 항상 포함해 계산. 정책을 저장할 때 **모든 활성 재질의 허용 후공정에 필수 후공정이 들어 있는지, 필수 후공정이 활성인지(비활성화 불가), 활성 재질이 1개 이상인지 검증**(어기면 저장 거부)
- **검토 사유 코드** (정의서 7장 + 설계상 추가). 품목 단위 사유는 `itemNo`를 함께 기록하고 고객 화면에 검토 대상 품목을 표시(회사 피드백 C9). **품목 하나만 걸려도 견적서 전체가 `IN_REVIEW`**

| 코드 | 단위 | 조건 |
|---|---|---|
| `DFM_FAIL` | 품목 | DFM 판정에 FAIL 항목 존재 (수리 실패한 메시의 `MESH_ERROR` 포함) |
| `HIGH_AMOUNT` | 견적서 | 견적서 합계 `total_krw`(공급가, 100원 반올림 뒤)가 300만 원 이상 (정의서 7장 "주문 1건 견적 금액", 회사 피드백 C9: 장바구니 합계 기준) |
| `QUANTITY_LIMIT` | 품목 | 수량 100개 이상 또는 레진 5L 초과 (회사 피드백 A4: 둘 다) |
| `DUE_DATE_TOO_SHORT` | 견적서 | 희망 납기 < 예상 납기(품목 중 최대) |
| `UNKNOWN_MATERIAL_OR_FINISH` | 품목 | 마스터에 없는 재질·후공정 요청 |
| `AI_UNRESOLVED` | 견적서 | AI 해석 2회 후 필수 필드 미확정 또는 스키마 검증 반복 실패 |
| `RAG_BOUNDARY` | 품목 | 자르기·반올림 전 RAG 보정계수(시간·재료 중 하나라도)가 0.8 이하 또는 1.5 이상 ([계산 공식](./pricing-formula.md) 5번) |
| `RAG_UNAVAILABLE` | 품목 | 대상 메시의 임베딩 생성 실패, 또는 같은 재질 이력이 있는데 활성 버전 이력 임베딩이 없어 보정 불가 |
| `KEYWORD` | 견적서 | 주의 키워드(의료·식품·인증 등). 견적 받기 때 요청 글·사양서 해석 결과를 검사, 사양서가 붙었는데 해석 결과가 없으면 사양서 미확인으로 포함 |
| `PROHIBITED_KEYWORD` | 견적서 | 금지 키워드(총기·무기 등) → 운영자가 반려 (회사 피드백 A2) |
| `ANALYSIS_FAILED` | 품목 | 계산 가능한 형상 분석 결과 없음(작업 실패·기한 초과·수리 실패) |
| `MANUAL_PRICE_CHANGE` | 견적서 | 운영자 수동 단가 견적의 옵션 변경 |

- **키워드 검사** (`KEYWORD`·`PROHIBITED_KEYWORD`, 정의서 7장): 견적 받기(`DRAFT` → 확정) 때 서버가 정책 설정(REVIEW)의 주의·금지 키워드 목록으로 판정(공백·대소문자를 무시한 부분 일치)
  - 대상: 고객이 쓴 글(`request_text`·`customer_note`·되물음 답변·품목의 마스터에 없는 재질·후공정 요청 원문)과 사양서 해석 결과. AI는 같은 키워드 목록을 입력으로 받아 글·답변·사양서에서 찾은 것을 `flaggedKeywords`로 돌려주고(JSON Schema에서 목록 값만 허용), 서버는 **현재 `spec_file_id`와 `input_file_id`가 같은 성공한 `INTERPRET` 결과 전부**의 `flaggedKeywords`를 합쳐 사유로 씀(`input_file_id`는 모델에 실제로 넘긴 파일만 기록하므로, 백업 AI로 글만 해석한 회차는 사양서를 확인한 것으로 치지 않음)(회차마다 결과가 달라도 한 번 걸린 키워드는 남음). 사양서를 바꾸거나 빼면 이전 사양서에 대한 결과는 판정에서 제외
  - 사양서 파일이 붙어 있는데 **현재 사양서에 대한** 성공한 해석 결과가 없으면(해석하지 않았거나 실패했거나 해석 뒤 사양서를 바꿈) 내용을 확인할 수 없으므로 `KEYWORD`(상세: 사양서 미확인)로 검토. 회차 상한에 걸려 더 해석할 수 없어도 같음(안전한 쪽)
  - 금지 키워드는 `PROHIBITED_KEYWORD` → 운영자가 반려
- **유효기간**: 견적이 `QUOTED`가 될 때마다(최초 확정·검토 승인·옵션 변경) `expires_at` = 그 시각 + 14 × 24시간(날짜 단위로 올리거나 자정에 맞추지 않음. 예: 2026-10-20 14:30 KST 확정 → 2026-11-03 14:30 KST). 만료 작업은 `UPDATE quotes SET status = 'EXPIRED' WHERE status = 'QUOTED' AND expires_at < now()` 한 문장(1시간마다, 다른 요청이 잠근 견적은 `FOR UPDATE SKIP LOCKED`로 건너뛰고 다음 실행에서 처리). 또 **모든 요청이 `expires_at`을 직접 확인**해서, 아직 만료 작업이 돌지 않았어도 만료된 견적의 미리보기·옵션 변경·구매를 막음(상태가 `EXPIRED`이거나, `QUOTED`인데 기한이 지났으면 다른 상태 검사보다 먼저 `410 QUOTE_EXPIRED`. `IN_REVIEW`·`ACCEPTED` 등 다른 상태에서는 `expires_at`을 보지 않음). 만료된 견적은 현재 정책으로 새 견적을 받음(회사 피드백 C7)
- **옵션 변경 (R2, 정의서 8.1 "옵션 변경 시 새 리비전")**: `QUOTED` 견적의 품목 옵션을 바꾸면 같은 견적의 새 리비전, 이전 리비전 보존. 요청은 **원하는 품목 목록 전체**(`items[]`: 기존 품목은 `itemNo`, 새 품목은 `fileId`)를 보내고 목록에 없는 기존 품목은 빠짐(`removed_at`) → 품목 추가·빼기도 리비전으로 처리되며 상태를 추가하지 않음. 현재 정책으로 재계산·검토 조건 재평가, 유효기간 새로 시작. 요청에 `baseRevisionNo` 필수(오래된 화면에서의 변경 차단). 어느 품목의 파일이든 `INVALID`이거나 원본이 삭제됐으면 불가(`422 FILE_INVALID` / `410 FILE_DELETED`, `details.itemNo`)
  - **다시 평가하는 사유**: 옵션·가격에 따라 달라지는 사유만 — `DFM_FAIL`·`HIGH_AMOUNT`·`QUANTITY_LIMIT`·`DUE_DATE_TOO_SHORT`·`RAG_BOUNDARY`·`RAG_UNAVAILABLE`·`ANALYSIS_FAILED`·`MANUAL_PRICE_CHANGE`. 옵션 변경은 마스터 재질·후공정만 받으므로 새 리비전 품목은 `requested_material_text`·`requested_finish_text`를 **복사하지 않음**(`UNKNOWN_MATERIAL_OR_FINISH`는 견적 받기에서만). 요청 글에 대한 판정(`AI_UNRESOLVED`·`KEYWORD`·`PROHIBITED_KEYWORD`)과 `needs_review`는 견적 받기(`DRAFT` → 확정) 때만 보고 옵션 변경에서는 다시 보지 않음 → 한 번 검토·확정된 견적이 옵션 변경만으로 다시 걸리지 않음. 미리보기도 견적 상태에 맞는 목록으로 판정(`DRAFT`면 견적 받기 목록, `QUOTED`면 이 목록)
  - **검토 확인**: 변경 결과가 `IN_REVIEW`인데 요청에 `acceptReview = true`가 없으면 저장하지 않고 `409 REVIEW_CONFIRMATION_REQUIRED`
  - **비회원**: 결과가 검토 대상이면 `acceptReview`와 무관하게 `401 LOGIN_REQUIRED`가 먼저 (회사 피드백 C11)
  - **수동 단가 견적**: 현재 리비전에 `pricing_source = MANUAL`인 품목이 있으면 옵션 변경은 항상 검토 대상(`MANUAL_PRICE_CHANGE`)
  - 검토가 반려되면 견적은 `REJECTED`로 끝나고 직전 리비전으로 되돌리지 않음
- **분석이 대기·처리 중이고 계산 가능한 결과가 아직 없는 품목이 하나라도 있는 견적**: 미리보기·견적 받기·옵션 변경 모두 `409 QUOTE_NOT_READY`(`details.itemNos`, 수동 단가로 확정된 견적을 재분석하는 중이어도 같음)(화면은 그 품목의 분석 진행 표시)
- **분석이 끝났는데 계산 가능한 결과가 없는 품목** (작업 실패·기한 초과·수리 실패): 미리보기는 그 품목을 계산하지 않고 `calcStatus = NOT_COMPUTED`, 견적 전체 `reviewRequired = true` 반환. 이런 품목이 있는 상태에서 옵션을 바꾸면 새 리비전은 `IN_REVIEW`(사유 `ANALYSIS_FAILED` + `itemNo`). **판단 기준은 `calc_status`가 아니라 계산 가능한 결과가 있는지**. 파일이 `INVALID`(파싱 실패)면 미리보기도 `422 FILE_INVALID`
- **출력 파일 결정** (품목마다): 리비전 품목을 만들 때 두 값을 **같은 트랜잭션에서 한 번에** 정함
  - 계산 가능한 결과가 있으면 `output_mesh_analysis_id = mesh_analysis_id` → 가격을 계산한 형상과 출력하는 형상이 항상 같음
  - 없을 때만 그 파일의 가장 최근 `SUCCEEDED` 결과(수리 실패)를 씀 → 계산은 못 했어도 출력은 mm 파일로 나감. 그것도 없으면 null(원본 출력, `MM` 파일만)
  - 구매 시 주문 품목으로 복사
- **계산 없이 저장되는 리비전 품목** (`calc_status = NOT_COMPUTED`)
  - 계산 가능한 분석 결과가 없거나, 재질·수량이 미확정이거나, 마스터에 없는 재질을 요청한 상태에서 고객이 검토를 요청한 경우
  - 측정값·옵션·가격 컬럼이 비어 있을 수 있음. 그 품목의 `line_total_krw`는 null이고 리비전의 `items_total_krw`·`total_krw`는 가격이 있는 품목만 더한 값(화면에는 "일부 품목 가격 미정" 표시)
  - 그래도 판정된 DFM 항목(예: 수리 실패 `MESH_ERROR = FAIL`)은 `dfm_results`에 저장하고 고객에게 보여 줌(F2-03·F2-04)
- **운영자 조정** (품목마다 옵션·단가를 정하고 리비전 1개 생성)
  - 계산 가능한 결과가 있는 품목: 운영자가 정한 옵션으로 **엔진을 다시 실행**해 `COMPUTED`로 만들고 DFM도 판정. 단가를 직접 입력하면 그 값으로 덮어쓰고 `pricing_source = MANUAL`. 조정하지 않은 품목은 현재 옵션으로 다시 계산
  - 계산 가능한 결과가 없는 품목: 옵션·단가·예상 납기·출력 방향을 운영자가 모두 입력 → `NOT_COMPUTED` + `MANUAL`. **파일 단위가 `INCH`인데 `output_mesh_analysis_id`가 없거나 그 결과에 mm 출력용 파일이 없으면 조정 불가**(`409 UNIT_CONVERSION_REQUIRED`) → 재분석하거나 반려
  - 승인·조정 모두 어느 품목의 파일이든 `INVALID`이거나 원본이 삭제됐으면 불가(`422 FILE_INVALID` / `410 FILE_DELETED`) → 구매할 수 없는 확정 견적을 만들지 않음, 반려만 가능
  - `MANUAL` 단가는 **최종 개당 단가**: 수량 할인 1.0, `line_total = 단가 × 수량 + 품목당 후공정비(정책의 PER_ITEM 합)`. 조정 전 엔진 값은 `breakdown`에만 남김. 고객 응답은 엔진 단가와 같은 형식(`unitPrice`·`lineFixedCost`·`lineTotal`과 견적서 합계·부가세, A5 구분 표기)
- **가격 출처**: `calc_status`는 형상·엔진 계산을 했는지, `pricing_source`는 가격이 어디서 왔는지(`ENGINE` / `MANUAL`)를 나타냄. 둘 다 품목 단위
- **마진 (팀 결정 2026-10-19: 고객 견적서에 마진을 보여 주지 않음)**: 정의서 F2-02 "항목별 내역(재료비·장비비·후공정비·마진)"은 운영자 화면 기준으로 품목마다 `cost_krw`, `margin_rate`, `margin_krw` 저장. 고객 응답·PDF에는 품목별 `unitPrice`·`quantityDiscountRate`·`lineFixedCost`·`lineTotal`과 견적서 합계(공급가 / 부가세 / 합계)만 보여 주고 재료비·장비비·후공정비·원가·마진·RAG 계수는 뺌(원가 항목을 보여 주면 마진이 역산되므로 함께 숨김). 운영자·관리자 응답에는 전부 포함
- **금액 정수화** (기본값, 계산 공식 한 세트에 포함): 단계마다 원 단위로 반올림(0.5 이상 올림)하고 **다음 단계는 저장된 정수로 계산** → 공급가는 견적·주문·PDF·결제 확인에서 항상 같음
  1. 품목마다 재료비·장비비: 보정계수까지 곱한 뒤 원 단위 반올림(보정 전 값은 `breakdown`). 개당 후공정비(`PER_SURFACE`: 서포트 제거·연마·도색·코팅)는 후공정마다 원 단위 반올림해 합산 → 개당 원가 = 세 값의 합. **품목당 후공정비**(`PER_ITEM`: 기본 후처리 2,000원, 회사 답변 B5)는 개당 계산에 넣지 않고 따로 둠
  2. 마진 = 원 단위 반올림(개당 원가 × 마진율), 할인 전 개당 단가 = 개당 원가 + 마진
  3. 품목 합계(공급가) = 원 단위 반올림(개당 단가 × 수량 × 수량 할인율) **+ 품목당 후공정비**(마진·할인 미적용 — "품목 합계에 더함"으로 해석, 팀 확정 2026-10-19) → `line_total_krw`
  4. 견적서 합계(공급가) = 품목 합계의 합(`items_total_krw`)을 **100원 단위로 1번** 반올림 → `total_krw`(회사 피드백 A6). 부가세 = 원 단위 반올림(`total_krw` × `ACTIVE` 정책의 `vat_rate`) → `vat_krw`. **청구 금액 = `total_krw` + `vat_krw`** (회사 답변 A5). 주문은 리비전의 이 세 값을 그대로 복사하고 다시 계산하지 않음
  5. 판단 기준(모두 공급가): `HIGH_AMOUNT`(300만 원)와 최소 주문 금액(2만 원)은 4번 `total_krw`
  6. 견적서 표시: 품목별 품목 합계(공급가), 견적서 합계(공급가) / 부가세 / 합계(= 청구 금액). 계산에 쓴 `vat_rate`는 리비전의 정책 스냅샷에서 읽음
- **최소 주문 금액** (회사 피드백 B7): `total_krw`가 2만 원 미만이어도 견적 받기(`QUOTED`)는 됨(고객이 품목을 더 담아 옵션 변경 가능). 미리보기·견적 상세 응답에 `minimumOrderMet: false`와 **부족 금액 `shortfallKrw`**(공급가 기준)를 보여 주고, 구매(`POST /orders`)는 `409 MINIMUM_ORDER_NOT_MET`(`details.total`·`details.shortfallKrw`)
- **DFM 설명**: 견적 받기 트랜잭션 안에서는 AI를 부르지 않음. 규칙 기반 기본 문구(`DEFAULT`)로 저장해 확정을 끝내고, 커밋 후 비동기로 AI 설명을 채움(시간 제한, 실패하면 기본 문구 유지). 같은 설명을 재사용하는 기준은 (규칙, 판정, 재질, 측정값, 기준값, 프롬프트 버전, 모델)
- 검토는 항상 특정 리비전을 대상으로 함. 운영자 조정 시 새 리비전이 생기고 검토 건은 그 결과로 닫힘. 한 견적에 열린 검토는 1건
- 예상 회신 시각은 정책 설정(`REVIEW.reply_target_business_hours`)과 영업일 달력으로 계산
- 가격 규칙: 견적 받기 전(`DRAFT`)에는 항상 최신 단가, 확정(`QUOTED`) 후에는 14일간 가격 보장(정책 스냅샷은 리비전 생성 시 — 회사 피드백 C8)
- 검토 중(`IN_REVIEW`)인 견적은 고객이 수정할 수 없고 철회도 없음. 결과(승인·조정·반려)는 이메일과 화면 알림으로 전달

## 4. 모듈 3 · 주문 관리

### 4.1 회원·주문·상태

```mermaid
erDiagram
    users {
        uuid id PK
        varchar public_id UK
        varchar email UK
        varchar password_hash "초대 수락 전 null"
        varchar name
        varchar company_name
        varchar phone
        varchar role "CUSTOMER | OPERATOR | ADMIN"
        varchar status "INVITED | ACTIVE | DISABLED"
        int token_version "역할·상태·비밀번호 변경, 탈퇴 시 +1"
        timestamptz created_at
        timestamptz deleted_at "탈퇴 시 개인정보 익명화"
    }
    refresh_families {
        uuid id PK "로그인 1번 = 묶음 1개"
        uuid user_id FK
        timestamptz created_at
        timestamptz revoked_at "묶음 폐기 (로그아웃·탈취 감지·버전 불일치·사용자 전체 폐기)"
    }
    refresh_tokens {
        uuid id PK
        uuid user_id FK
        uuid family_id FK "refresh_families: 같은 로그인에서 이어진 토큰 묶음"
        int token_version "발급 시점의 사용자 token_version"
        char token_hash UK
        timestamptz expires_at "발급 + 14일"
        timestamptz used_at "교체에 쓰인 시각"
        timestamptz grace_used_at "30초 유예 재사용을 쓴 시각 (토큰당 1번)"
        timestamptz revoked_at
    }
    user_tokens {
        uuid id PK
        uuid user_id FK
        varchar purpose "INVITE | PASSWORD_RESET"
        char token_hash UK
        timestamptz expires_at
        timestamptz created_at "재설정 메일 시간당 횟수 계산"
        timestamptz used_at
        timestamptz revoked_at
    }
    rate_limit_counters {
        varchar counter_key PK "{대상}:{주체 해시}, 예: GUEST_SESSION:IP:{해시}"
        timestamptz window_started_at
        int count
    }
    login_attempts {
        varchar subject_key PK "EMAIL:{해시} | IP:{해시} | EMAIL_IP:{해시} | DEVICE:{해시}"
        int failed_count
        timestamptz window_started_at
        timestamptz delay_until "이 시각 전 시도는 비밀번호 확인 없이 거부 (이메일 단위는 신뢰 기기 제외)"
    }
    orders {
        uuid id PK
        varchar order_no UK "ORD-261020-0003 (4자리 이상)"
        uuid customer_id FK
        uuid quote_id FK "unique: 견적서 1장은 주문 1번만"
        uuid quote_revision_id FK "구매한 견적서 리비전"
        varchar status "RECEIVED | REVIEWING | QUEUED | PRINTING | COMPLETED | SHIPPED | CANCELLED | REJECTED (정의서 8.2, 주문 단위)"
        timestamptz status_occurred_at "마지막 적용 이벤트 시각"
        timestamptz production_started_at "처음 QUEUED가 된 시각 (외부 시스템 조회 범위)"
        timestamptz printing_started_at "처음 출력이 시작된 시각 (이후 취소 불가 — 회사 피드백 C4)"
        int remake_count "되돌림 횟수 (정의서 8.3)"
        bigint remake_charge_krw "고객 귀책 재제작 추가 청구 누계 (공급가, C12)"
        bigint remake_charge_vat_krw "추가 청구 부가세 누계 (원(청구액 × vat_rate)의 합)"
        varchar payment_status "UNPAID | PAID | REFUND_REQUESTED | REFUNDED (회사 답변 C3)"
        bigint items_total_krw "리비전에서 복사: 품목 합계의 합(공급가)"
        bigint total_krw "리비전에서 복사: 주문 합계(공급가, 100원 반올림)"
        bigint vat_krw "리비전에서 복사. 청구 금액 = total_krw + vat_krw"
        numeric vat_rate "리비전에서 복사 (재현용)"
        varchar currency
        jsonb review_flags "DUE_DATE_AT_RISK"
        int lead_time_business_days
        timestamptz dfm_warn_acknowledged_at "고객이 DFM WARN을 확인하고 주문한 시각 (WARN 없으면 null, 정의서 8.3)"
        timestamptz created_at
        timestamptz updated_at
    }
    order_items {
        uuid id PK
        varchar item_no UK "ORD-261020-0003-01 (견적 품목 번호와 같은 순번)"
        uuid order_id FK
        uuid quote_revision_item_id FK "구매한 리비전의 품목 스냅샷"
        uuid file_id FK
        uuid output_mesh_analysis_id FK "출력 파일을 정하는 결과 (리비전 품목에서 복사)"
        varchar material_code
        int quantity
        numeric layer_height_mm
        varchar_arr finish_codes
        varchar orientation "출력 방향 ORIGINAL | X_UP | Y_UP"
        date requested_due_date
        int unit_price_krw
        numeric quantity_discount_rate
        varchar pricing_source "ENGINE | MANUAL"
        int line_fixed_cost_krw "품목당 후공정비 (리비전 품목에서 복사)"
        bigint line_total_krw "= 원(단가 × 수량 × 할인율) + 품목당 후공정비"
        varchar currency
        int remake_count "이 품목이 재제작된 횟수 (회사 피드백 C12)"
        varchar_arr acknowledged_warn_rules "고객이 확인한 DFM WARN 규칙 코드 (주문 시 리비전 품목의 WARN에서 복사, 정의서 8.3)"
        varchar external_ref "사내 파트넘버 예비"
    }
    order_status_events {
        uuid id PK
        uuid order_id FK
        int seq "주문별 순번"
        varchar from_status
        varchar to_status
        bool applied "false면 반영 안 함 (늦은·중복 보고)"
        varchar not_applied_reason "LATE | DUPLICATE"
        bool is_rollback
        jsonb rollback_item_nos "되돌림 때 재제작하는 품목 번호(전체 문자열) 목록 (생략하면 전 품목)"
        varchar fault "되돌림의 귀책 COMPANY | CUSTOMER (되돌림 필수, 회사 피드백 C12)"
        bigint remake_charge_krw "고객 귀책 재제작 추가 청구액 (공급가, 0 가능, 기본 = 재제작 품목 합계). 회사 귀책은 null"
        date remake_due_date "고객 귀책 재제작의 다시 계산한 예상 납기. 회사 귀책은 null (CHECK: 고객 귀책이면 청구액·납기 둘 다 필수)"
        text reason
        varchar actor_type "CUSTOMER | OPERATOR | SYSTEM | EXTERNAL"
        uuid actor_user_id FK
        uuid service_client_id FK
        varchar source "WEB | MES (서버가 요청 주체로 정함: 서비스 토큰 → MES)"
        timestamptz occurred_at "외부 시스템만 직접 보냄, 그 외는 서버 시각"
        timestamptz recorded_at
    }
```

- 구매 1번 = 주문 1건 = 견적서 1장(`orders.quote_id` unique). 리비전의 품목 스냅샷이 주문 품목이 됨(최대 99개, 품목번호 2자리는 견적 품목 번호와 같음)
- **계정·인증**
  - **이메일 정규화**: 앞뒤 공백 제거 + 소문자로 바꿔 저장·조회·해시(가입·로그인·재설정·초대·실패 제한 키 모두) → 대소문자만 다른 중복 가입과 실패 제한 우회를 막음
  - 운영자는 관리자가 초대(`user_tokens.INVITE`). 초대 수락은 `status = 'INVITED'`일 때만 → 비밀번호 설정 후 `ACTIVE`. 초대가 만료되면 관리자가 재초대(기존 초대 토큰 폐기 후 새로 발급)
  - 비밀번호 재설정은 `ACTIVE` 계정만. 재설정 요청 응답은 이메일이 있든 없든 같음
  - **초대·재설정 메일**: 토큰을 만든 트랜잭션이 커밋된 뒤 바로 발송. 원문 토큰은 메모리에만 두고 DB에는 해시만 저장(`notifications`·outbox를 쓰지 않음). 발송이 실패하면 사용자가 재요청하거나 관리자가 재초대
  - **로그인은 `ACTIVE`만**. 비밀번호가 틀리거나, 맞더라도 계정이 `ACTIVE`가 아니면(`INVITED`·`DISABLED`·탈퇴) 계정 존재 여부와 무관하게 같은 `401 INVALID_CREDENTIALS`이고 실패로 셈(계정이 없어도 같은 시간이 걸리도록 더미 해시 비교)
  - **실패 제한** (`login_attempts`, 계정을 잠그지 않음)
    - IP 단위·(이메일, IP) 단위: 한도를 넘으면 `delay_until`까지 비밀번호를 확인하지 않고 `429 RATE_LIMITED`. 거부 시간은 점점 늘고 상한 5분 → 막히는 것은 그 IP뿐
    - 이메일 단위(IP를 바꿔 가며 한 계정을 노리는 공격): 한도를 넘어도 **신뢰 기기**에서 온 시도는 막지 않음. 신뢰 기기 = 그 계정으로 로그인에 성공한 브라우저에 준 기기 쿠키(httpOnly·Secure·SameSite=Strict, 90일, 계정마다 따로). 서명 값에 사용자 `public_id`와 `token_version`을 넣어 **그 계정의 시도에만** 신뢰하고, 비밀번호 재설정·비활성화·역할 변경으로 `token_version`이 바뀌면 무효. 단 비밀번호 재설정을 끝낸 브라우저에는 새 `token_version`으로 기기 쿠키를 다시 줌 → 공격이 이어지는 중에 재설정해도 본인은 그 브라우저로 로그인 가능. 그 외 기기만 `delay_until`까지 `429` → 공격자가 실패를 쌓아도 평소 쓰던 브라우저의 본인 로그인은 막히지 않음
    - 기기 쿠키도 자기 단위(`DEVICE:`)로 실패를 세어, 훔친 기기 쿠키로 비밀번호를 대입하는 것을 막음
    - **실패 수는 비밀번호 확인 전에 먼저 올림**: 해당 단위 행들을 upsert로 +1하고 돌려받은 값으로 한도를 판단 → 동시에 여러 요청을 보내 한도를 넘기는 것을 막음. 로그인에 성공하면 (이메일, IP)·기기 단위는 초기화하고 이메일·IP 단위는 올린 1을 되돌림
  - 비밀번호 재설정 요청은 이메일 단위로 시간당 3번(넘어도 같은 `202` 응답, 메일만 안 보냄, `user_tokens.created_at`으로 셈). 가입·초대 수락은 IP 기준 호출 제한
  - **호출 제한 저장**: 모든 호출 제한은 API 인스턴스가 함께 보는 `rate_limit_counters`에 upsert로 원자적으로 셈(로그인 실패는 `login_attempts`) → 인스턴스 수만큼 한도가 늘지 않음. 창이 지난 `rate_limit_counters`·`login_attempts` 행은 매일 삭제. 인프라가 Redis를 두면 옮길 수 있음
  - **`token_version`**: 역할·상태·비밀번호가 바뀌거나 탈퇴하면 +1. access token에 담고(JWT `sub`는 내부 id가 아니라 `public_id`), 인증 가드가 요청마다 사용자의 `status`·`deleted_at`·`token_version`을 확인(짧은 캐시) → 비활성·강등·탈퇴가 15분 기다리지 않고 바로 반영
  - **refresh 토큰**: 14일, 교체형. 교체할 때 이전 토큰에 `used_at` 기록
    - **묶음 행으로 순서 보장**: 로그인할 때 `refresh_families` 행을 만듦. 교체·유예 판단은 묶음 행을 `FOR UPDATE`로 잠그고 `revoked_at`이 없을 때만 진행(폐기됐으면 `401 UNAUTHORIZED`). 묶음 폐기(로그아웃·탈취 감지·`token_version` 불일치)는 같은 묶음 행에 `revoked_at`을 기록한 뒤 그 묶음의 토큰을 폐기하고, 사용자 전체 폐기(비밀번호 재설정·탈퇴·비활성화·역할 변경)는 그 사용자의 묶음 행 전체에 기록 → 폐기와 교체가 차례로 처리돼, 폐기하는 동안 동시 교체로 새로 생긴 토큰이 살아남지 않음. 잠금 순서는 사용자 → 로그인 묶음
    - 토큰마다 발급 시점의 `token_version`을 저장. 갱신할 때 사용자의 현재 값과 다르면 그 묶음을 폐기하고 `401 UNAUTHORIZED` → 비밀번호 재설정·역할 변경과 **동시에 진행된** 로그인·갱신이 만든 토큰(폐기 문장 뒤에 들어간 행)도 쓸 수 없음. 로그인은 비밀번호 해시와 `token_version`을 같은 행 읽기에서 함께 가져와 토큰에 담음
    - 이미 쓴 토큰이 **30초 안에** 다시 오면 탭 여러 개의 동시 갱신으로 보고 폐기하지 않음 → `401 REFRESH_TOKEN_ROTATED`(브라우저 쿠키는 이미 새 토큰이므로 프론트가 한 번 다시 시도). **유예는 토큰당 1번**(`grace_used_at`)
    - 유예 안에서도 새 토큰은 주지 않음(훔친 토큰으로 30초 안에 새 토큰을 받는 것을 막음). 그래서 첫 교체 응답이 네트워크에서 유실돼 쿠키가 바뀌지 않았다면 다시 시도도 이전 토큰을 보내 결국 묶음이 폐기되고 다시 로그인해야 함 → 드문 경우라 보안을 우선해 감수 (기본값, 0장)
    - 유예를 이미 쓴 토큰이 또 오거나 30초가 지나 다시 오면 탈취로 보고 같은 `family_id` 전체 폐기 (훔친 토큰으로 먼저 교체한 공격자의 묶음도 이때 끊김)
    - 프론트는 탭 사이에서 갱신을 하나만 하도록 맞춤(Web Locks 등)
  - **전부 폐기하는 경우**: 비밀번호 재설정, 탈퇴, `DISABLED`, 역할 변경 → refresh 토큰 전부 + 쓰지 않은 `user_tokens` 전부 무효. 단 수락 전(`INVITED`) 계정의 역할만 바꿀 때는 초대 토큰을 유지(초대 메일 링크가 그대로 동작)
  - **재활성화**: 관리자가 `DISABLED → ACTIVE`(비밀번호가 없는 초대 계정이었으면 `INVITED`로 돌아가 재초대). `token_version` +1이라 비활성화 전 토큰은 계속 무효
  - **역할 변경 범위**: `OPERATOR` ↔ `ADMIN` 사이만. 고객 계정을 직원으로, 직원 계정을 고객으로 바꿀 수 없음(`409 ROLE_CHANGE_NOT_ALLOWED`) → 고객의 주문·견적 기록과 직원 권한이 한 계정에 섞이지 않음. 비활성화는 모든 역할 가능
  - **마지막 관리자 보호**: 관리자는 자기 자신을 비활성화·강등할 수 없고, 활성 관리자가 1명뿐이면 그 계정을 바꿀 수 없음(`409 LAST_ADMIN`). 확인 전에 **활성 관리자 행 전체를 `FOR NO KEY UPDATE`로 잠가**(FK 검사의 `KEY SHARE`와 부딪히지 않음), 두 관리자가 동시에 서로를 바꿔 0명이 되는 경우도 막음
- **회원 쓰기 요청의 계정 확인**: 회원의 **모든 쓰기 요청**(내 정보 수정·업로드·견적 생성·수정·확정·옵션 변경·가져오기·구매·재주문 등)은 업무 트랜잭션 안에서 `users` 행을 **공유 잠금**으로 잡고 `ACTIVE`·탈퇴 여부·`token_version`을 다시 확인(어긋나면 `401 UNAUTHORIZED`). 사용자 행 자체를 고치는 요청(내 정보 수정)은 처음부터 배타 잠금(공유 → 배타 승격으로 인한 교착 방지). 탈퇴·비활성화·역할 변경은 같은 행을 **배타 잠금** → 동시에 진행되지 않고, 탈퇴가 먼저 커밋되면 뒤 요청은 재확인에서 거부돼 익명화된 행·비운 자유 입력에 다시 쓰지 못함
- **운영자·관리자 쓰기 요청의 계정 확인**: 검토 처리·주문 상태 변경·결제 확인·정책 저장·재분석 등 모든 쓰기 요청도 업무 트랜잭션 안에서 요청자의 `users` 행을 공유 잠금으로 잡고 `ACTIVE`·역할·`token_version`이 토큰과 같은지 다시 확인 → 인증 가드의 짧은 캐시 사이에 강등·비활성화된 요청은 `401 UNAUTHORIZED`. 사용자 관리 요청은 활성 관리자 행 전체를 id 순서로 `FOR NO KEY UPDATE`로 잡는 것으로 이 확인을 대신함(공유 잠금을 먼저 잡지 않아 교착 없음)
- **탈퇴**: 현재 비밀번호를 다시 확인(틀리면 `401 INVALID_CREDENTIALS`, 로그인 실패 제한과 같은 단위로 셈) → `users` 행을 배타 잠금으로 잡고 확인 → 끝나지 않은 주문(출고·취소·반려 전), 환불 대기(`REFUND_REQUESTED`) 주문, **검토 중(`IN_REVIEW`) 견적**이 있으면 거부(`409 ACCOUNT_HAS_ACTIVE_ITEMS`, `details.reason`으로 구분). 탈퇴 시 개인정보 익명화(`notifications.recipient_email` 포함), 보내지 않은 `PENDING`·`SENDING` 알림은 `CANCELLED`. **주문되지 않은 견적**은 고객이 쓴 글을 모두 비움(견적의 `request_text`·`customer_note`, 품목·리비전 품목의 `requested_material_text`·`requested_finish_text`, 그 견적의 `ai_call_logs` 입력·원출력·결과). 회원 소유 파일 중 **주문 품목도, 주문된 견적의 현재 사양서(`spec_file_id`)도 아닌 것은 종류와 상관없이 모두** 원본 삭제(`deleted_at`) + `original_name` 비움(견적에 붙지 않은 파일, 교체돼 빠진 사양서 포함). **주문에 쓰인 견적은 사양서·글까지 모두 유지**(주문 기록, 보관 기간은 기업 확인)
- **결제**: 주문 생성 시 `UNPAID` → 운영자가 결제 확인 → `PAID` (정의서 8.4, R1). `REVIEWING → QUEUED`는 `PAID`일 때만 (팀 결정). 취소·반려된 주문은 결제 확인 불가
  - **환불 (회사 답변 C3, MVP)**: 고객 취소(`RECEIVED`·`REVIEWING`)·운영자 취소·반려 시점에 `payment_status = PAID`면 **같은 트랜잭션에서** `REFUND_REQUESTED`로(`UNPAID`면 그대로). 운영자가 외부(계좌 이체 등)로 돌려준 뒤 "환불 완료"를 기록하면 `payments`에 `REFUND` 행(전액, `provider = MANUAL`) 추가 + `REFUNDED` + 환불 완료 알림. MVP는 **전액 환불만**(부분 환불·PG 자동 환불은 P2). 환불 대기 목록은 `payment_status = REFUND_REQUESTED`인 주문 조회
- **한 견적서는 한 번만 구매**: `orders.quote_id` unique + 구매 시 견적을 `ACCEPTED`로 바꿈. 주문이 반려·취소돼도 견적은 되살리지 않음(회사 피드백 C7: 취소 후 새 견적)
- **구매 시 규칙** (`POST /orders { quoteNo, revisionNo }`): 견적 행을 잠그고 `QUOTED`·미만료, 요청한 `revisionNo`가 현재 리비전인지, 모든 품목의 파일이 `INVALID`가 아니고 원본이 있는지, INCH 파일이면 mm 출력용 파일이 있는지 확인. 금액은 **리비전의 `items_total_krw`·`total_krw`·`vat_krw`·`vat_rate`를 그대로 복사**하고 다시 계산하지 않음(견적서 = 주문서). `total_krw`가 최소 주문 금액(2만 원) 미만이면 `409 MINIMUM_ORDER_NOT_MET` + `details.shortfallKrw`(회사 피드백 B7). 300만 원은 견적 단계에서 이미 검토했으므로 주문에서 다시 보지 않음
  - **DFM WARN 확인 동의** (정의서 v1.1 8.3): 리비전 품목 중 `dfm_results.verdict = WARN`이 하나라도 있으면 요청의 `acknowledgeDfmWarnings`가 `true`여야 함(아니면 `422 DFM_WARN_NOT_ACKNOWLEDGED`, `details.items: [{ itemNo, ruleCodes }]`). 저장은 품목마다 그 리비전 품목의 WARN 규칙 코드를 `order_items.acknowledged_warn_rules`로 복사하고 `orders.dfm_warn_acknowledged_at`에 시각 기록(WARN이 없으면 빈 배열·null). 리비전은 수정되지 않으므로 고객이 본 경고와 저장한 목록이 같음
  - **납기 재평가**: 구매 시점에 예상 납기가 희망 납기를 넘기면 `review_flags`에 `DUE_DATE_AT_RISK` 표시. 희망 납기는 `order_items`에 복사해 운영자·MES가 볼 수 있음
- **제작 지시**: `order_items`는 구매한 리비전 품목에서 재질·수량·레이어 두께·후공정·출력 방향·희망 납기·단가·할인율·품목당 후공정비·품목 합계·출력 파일 결정 결과(`output_mesh_analysis_id`)를 복사 → "단가 × 수량 × 할인율 + 품목당 후공정비 = 품목 합계"가 이 테이블만으로 성립. 통계와 제작 지시는 이 테이블 기준
  - **출력 파일**: 품목의 `output_mesh_analysis_id`에 mm 출력용 파일(`output_storage_key`)이 있으면 그것, 없으면 불변 원본. **원본을 그대로 내보내는 것은 파일 단위가 `MM`일 때만**. INCH인데 mm 출력용 파일이 없으면 운영자 조정과 구매 단계에서 모두 거부(`409 UNIT_CONVERSION_REQUIRED`) → 단위는 항상 mm
- **재주문** (P1): 주문의 품목 중 고른 것을 같은 파일로 **새 `DRAFT` 견적 1장의 품목들**로 만들고, 원래 옵션은 품목의 `draft_options`에 미리 채워 응답에도 돌려줌(가격은 견적 받기 때 현재 정책으로 계산 — F3-06). 진행 중 `DRAFT` 상한 대신 하루 생성 한도만 적용
- **상태는 주문 단위** (정의서 8.2). 품목에는 상태가 없고 재제작 횟수만 기록
  - **모든 주문은 주문 검토(`REVIEWING`)를 거침**(회사 답변 C1: 견적 재검토가 아니라 결제 확인과 파일 최종 점검 단계). **P1 `ORDER.auto_queue_on_paid`**(기본 false): 켜져 있고 주문에 `review_flags`가 없고 견적이 검토(`review_tasks`)를 거치지 않은 자동 견적이면, 결제 확인 트랜잭션에서 (`RECEIVED`면 `REVIEWING` 이벤트를 먼저 추가하고) `QUEUED` 전이를 `actor_type = SYSTEM`으로 기록(`production_started_at` 기록) → 운영자 점검 없이 제작 대기. 그 외 주문은 운영자가 직접 `QUEUED`로
  - `REVIEWING → QUEUED`는 `PAID`일 때만(회사 피드백 C2). 반려(`REJECTED`)는 `REVIEWING`에서만, 사유 필수
  - 처음 `PRINTING`이 될 때 `orders.printing_started_at` 기록 → **이후 운영자 취소 불가**(재제작으로 `QUEUED`로 돌아가도 마찬가지 — 회사 피드백 C4). 고객 취소는 `RECEIVED`·`REVIEWING`에서만(F3-05)
  - **되돌림** (정의서 8.3): 운영자만 `PRINTING → QUEUED`(출력 실패), `COMPLETED → QUEUED`(품질 불량). 사유·귀책(`fault`: `COMPANY` / `CUSTOMER`) 필수, `orders.remake_count` +1, 요청의 `itemNos`(생략하면 전 품목)에 해당하는 `order_items.remake_count` +1(회사 피드백 C12). 귀책 판단 근거(정의서 8.3): 실패 원인이 그 품목의 `acknowledged_warn_rules`에 있으면 `CUSTOMER`, 그 외는 `COMPANY` — 판단은 운영자가 하고 서버는 강제하지 않음
  - **고객 귀책 재제작의 재견적** (정의서 v1.1 8.3 "재제작 비용·납기 고객 부담(재견적)", 팀 결정 2026-10-20): `fault = CUSTOMER`면 서버가 재견적을 계산해 이벤트에 기록
    - **금액**: 기본값 = 재제작 품목(`itemNos`, 생략하면 전 품목)의 `order_items.line_total_krw` 합(공급가, 구매 당시 단가 그대로). 운영자가 `remakeChargeKrw`(0 가능)를 보내면 그 값을 쓰고, 조정 사유는 되돌림 사유(`reason`)에 적음
    - **납기**: 되돌림 일자(KST) 다음 영업일부터 재제작 품목의 리비전 품목 `lead_time_business_days` 중 최대만큼 센 날짜(계산 공식 13번과 같은 규칙) → `remake_due_date`. 고객 안내 메일에 금액과 함께 표시
    - 청구액은 `orders.remake_charge_krw`·`remake_charge_vat_krw`(원(청구액 × `vat_rate`))에 누적, 고객에게 재견적 안내 이메일(청구액·부가세·새 예상 납기). 입금은 운영자가 `payments`에 `kind = PAYMENT, purpose = REMAKE` 행으로 확인(금액 = 미납 추가 청구 공급가 + 부가세). **미납 추가 청구가 있으면 `QUEUED → PRINTING` 불가**(`409 PAYMENT_REQUIRED`, `details.reason: REMAKE_CHARGE`, 운영자·MES 모두) → 입금 확인 전에 재출력하지 않음. 미납 = `remake_charge_krw + remake_charge_vat_krw` − `purpose = REMAKE`인 성공 결제 합. 회사 귀책(`COMPANY`)은 추가 비용 없음, 납기도 다시 계산하지 않음(고객에게 전가 없음, 지연 안내는 운영자). 고객이 재견적을 거부할 때의 처리(취소·환불 범위)는 정의서에 없어 회사 의견을 받아 정함
  - 출력 파일 요청은 주문이 제작 단계(`QUEUED`·`PRINTING`·`COMPLETED`)일 때만. 취소·반려·출고되면 `409 ORDER_NOT_IN_PRODUCTION`(`details.orderStatus`)
- **이벤트 적용 판단** (도착 순서 뒤바뀜·중복 보고·시계 차이에 안전하게 — 회사 피드백 C5·C6). 처리 순서는 **인증·허용 범위 → 소유·관계(남의 것·범위 밖은 404) → 멱등성 조회 → 요청 검증 → 상태 검사** (API 공통 규칙과 같음). 요청할 수 있는 `toStatus`인지(고객은 `CANCELLED`만, 외부 시스템은 `PRINTING`·`COMPLETED`·`SHIPPED`만 → 외부 시스템의 `QUEUED` 요청은 여기서 걸림)는 **인증·허용 범위 단계에서** 확인해 기록 없이 `403 FORBIDDEN`
  1. 상태 검사: 현재 `REVIEWING`인데 `QUEUED` 요청이고 `UNPAID`면 `409 PAYMENT_REQUIRED`. 현재 `QUEUED`인데 `PRINTING` 요청이고 미납 재제작 추가 청구가 있으면 `409 PAYMENT_REQUIRED`(`details.reason: REMAKE_CHARGE`). 외부 시스템의 뒤로 가는 전이(진행 순서 `RECEIVED < REVIEWING < QUEUED < PRINTING < COMPLETED < SHIPPED`에서 현재보다 앞 상태 요청, 예: 현재 `COMPLETED`인데 `PRINTING`)는 시각과 상관없이 기록 없이 `409 INVALID_STATUS_TRANSITION`(C5: 되돌림은 운영자만). 끝난 상태(`SHIPPED`·`CANCELLED`·`REJECTED`)에서 다른 상태 요청도 `409` → 권한 밖 요청이 `DUPLICATE`·`LATE` 이력으로 쌓이지 않음
  2. 현재 상태가 이미 `toStatus`와 같으면(끝난 상태 포함) → `applied = false`(`DUPLICATE`)로 기록하고 성공 응답
  3. (외부 시스템만) `occurred_at`이 **마지막 적용 이벤트 시각보다 이르면 전이 허용 여부와 무관하게** `applied = false`(`LATE`)로 기록하고 상태는 바꾸지 않음(C6 그대로) → 되돌림(`COMPLETED → QUEUED`) 뒤 1차 출력의 `PRINTING`·`COMPLETED`가 늦게 와도 `QUEUED → PRINTING`으로 적용되지 않음
  4. 현재 상태에서 허용된 전이면 → 적용. `status_occurred_at`은 `occurred_at`(외부) 또는 서버 시각
  5. 그 외 → 거부 (`INVALID_STATUS_TRANSITION`, 중간 상태를 끼워 넣지 않음 — C5)
  - `occurred_at`은 외부 시스템만 직접 보냄. 서버 시각 + 5분보다 미래면 `400 VALIDATION_FAILED`. 고객·운영자 요청은 서버 시각
  - **MES 계약** (정의서 9.4): 이벤트는 앞 이벤트가 성공 응답을 받은 뒤 순서대로 보냄. **`PRINTING` 이벤트가 `201`을 받거나 `200 DUPLICATE`(이미 `PRINTING`)를 받은 뒤에만 실제 출력을 시작**(그 순간 `printing_started_at`이 기록돼 이후 취소가 막히므로, 운영자 취소와 실제 출력이 엇갈리지 않음). `LATE`면 출력하지 않음. 재전송으로 받은 응답(`Idempotent-Replayed: true`)이면 그 사이 되돌림이 있었을 수 있으므로 출력 전에 `GET /orders/{orderNo}`로 현재 상태·`remakeCount`를 확인. 재제작은 주문이 `QUEUED`로 돌아오는 것으로 MES가 알게 됨(`GET /orders?status=QUEUED`에 다시 나타남)
- `order_status_events`는 append-only. UPDATE/DELETE는 DB 트리거로 차단. 이벤트 추가와 상태 갱신은 한 트랜잭션에서 `orders` 행 잠금으로 처리
- **이메일 알림은 고객 의미가 있는 전이만**: 주문 접수, 결제 확인, 제작 시작(첫 `PRINTING`), 제작 완료(처음 `COMPLETED`가 될 때만), 출고, 취소·반려, 환불 완료, 고객 귀책 재제작의 추가 청구 안내. 되돌림 자체·중복·늦은 이벤트로는 보내지 않음

### 4.2 결제 기록·외부 연동·알림·발번

```mermaid
erDiagram
    payments {
        uuid id PK
        uuid order_id FK
        varchar kind "PAYMENT | REFUND (행 추가만)"
        varchar purpose "ORDER(주문 대금) | REMAKE(고객 귀책 재제작 추가 청구)"
        varchar provider "MANUAL(운영자 확인) | PG(P2)"
        varchar method "계좌이체 등 결제 수단"
        varchar status "SUCCEEDED | FAILED"
        bigint amount_krw
        varchar currency
        varchar provider_ref
        text memo
        uuid confirmed_by FK "운영자 확인 시"
        timestamptz occurred_at
        timestamptz created_at
    }
    service_clients {
        uuid id PK
        varchar public_id UK
        varchar name "MES"
        char token_hash UK
        varchar_arr scopes "PRODUCTION_READ | PRODUCTION_EVENT_WRITE(PRINTING·COMPLETED) | SHIPMENT_WRITE(SHIPPED)"
        timestamptz revoked_at "폐기 시각 (null이면 사용 가능)"
    }
    idempotency_keys {
        varchar scope_type PK "USER | GUEST | SERVICE"
        uuid scope_id PK "users.id, guest_sessions.id, service_clients.id"
        varchar key PK
        char request_hash "메서드 + 경로 + 본문의 해시"
        varchar status "IN_PROGRESS | COMPLETED"
        uuid owner_token "처리 중인 요청의 식별자"
        timestamptz locked_until "IN_PROGRESS 점유 만료 (요청 처리 시간 제한보다 김)"
        int response_status
        jsonb response_body
        timestamptz created_at
        timestamptz expires_at "생성 + 24시간, 만료 키는 매일 삭제"
    }
    notifications {
        uuid id PK
        uuid user_id FK
        uuid order_id FK "주문 알림"
        uuid quote_id FK "견적 검토 결과 알림"
        varchar channel "EMAIL"
        varchar template
        varchar recipient_email "발송 당시 주소 (탈퇴 시 익명화)"
        varchar dedupe_key UK "같은 알림 중복 방지"
        varchar status "PENDING | SENDING | SENT | FAILED | CANCELLED(탈퇴)"
        timestamptz lease_until "발송기 점유 만료"
        uuid send_token "이번 발송 점유 식별자 (집을 때마다 새로 발급)"
        int attempts "최대 5번"
        text last_error
        timestamptz next_attempt_at
        timestamptz created_at
        timestamptz sent_at
    }
    daily_sequences {
        varchar prefix PK "Q | ORD"
        date biz_date PK "KST 업무일자"
        int last_value
    }
```

- **외부 시스템 권한 범위**: `scopes`로 허용 행위를 나눔. 외부 시스템이 볼 수 있는 주문은 **`production_started_at`이 있는 주문(한 번이라도 제작 대기가 된 주문, 취소 포함)**만이고, 서버가 쿼리와 무관하게 이 범위를 고정
  - 응답에는 제작 지시 필드만 담고 고객 개인정보(이름·연락처·회사·이메일)는 뺌
  - 상태 이력은 **제작 단계 이후 이벤트만**, `reason`은 마스킹, `actor_user_id`는 뺌
  - 검색어(`q`)는 주문·품목 번호로만
  - 외부 시스템의 상태 변경은 정의서 9.4 경로 하나(`POST /orders/{orderNo}/status-events`)뿐이고 본문은 `{toStatus, reason, occurredAt, source}`. 본문의 `source`는 받아도 무시하고 서버가 `MES`로 정함
- **멱등성 키 (업무와 원자적으로)**
  1. 처리 순서는 인증·허용 범위 → 소유 확인 → **키 확인** → 요청 검증 → 업무
  2. 키 행을 `IN_PROGRESS`·`owner_token`·`locked_until`과 함께 먼저 넣어 같은 키의 동시 요청을 막음(별도 커밋)
  3. **업무 트랜잭션 안에서** 응답을 저장하며 `COMPLETED`로 바꿈(`WHERE owner_token = :me`). **갱신이 0행이면(다른 요청이 키를 넘겨받음) 업무 트랜잭션을 롤백**
  4. (보조 장치) 멱등성 키를 쓰는 요청은 **키를 넣은 시점부터 요청 전체**에 처리 시간 제한(애플리케이션 타임아웃, PostgreSQL 17이면 업무 트랜잭션에 `SET LOCAL transaction_timeout`도)을 `locked_until`보다 짧게 둬 키를 넘겨받는 일 자체를 줄임. `statement_timeout`은 문장 하나만 제한하므로 정합성 근거가 아님 → **정합성은 3번(`owner_token` 조건부 갱신이 0행이면 업무 트랜잭션 전체 롤백)이 보장**
  5. 서버가 업무 커밋 전에 죽으면 업무는 롤백되고 키는 `locked_until` 이후 다음 재시도가 넘겨받아 처음부터 처리
  6. 같은 키라도 메서드·경로·본문 중 하나라도 다르면 `409 IDEMPOTENCY_KEY_REUSED`. 처리 중이면 `409 IDEMPOTENCY_KEY_IN_PROGRESS`
  7. **저장하는 응답은 2xx와 본문만으로 결정되는 형식 오류(400)뿐**. 비활성 재질·허용되지 않는 후공정·미래 `occurredAt`처럼 시점·상태에 따라 달라지는 400도 저장하지 않음. 상태에 따라 달라지는 응답(409·410·422 등)은 저장하지 않고 키를 놓아 줌 → 재시도하면 그때 상태로 다시 판단. 인증·권한·소유 오류(401·403·404)는 키 확인 전에 걸러짐. 키 확인 뒤에 나오는 401(비회원 검토 대상의 `LOGIN_REQUIRED`, 업무 트랜잭션 안 계정 재확인의 `UNAUTHORIZED`)·404(잠근 뒤 소유 재확인)도 저장하지 않고 키를 놓아 줌. 저장된 응답을 돌려줄 때는 `Idempotent-Replayed: true` 헤더를 붙임
  8. 키는 24시간 보관(`expires_at`)하고 만료된 키는 매일 삭제. 탈퇴·비회원 정리 때 그 주체의 키도 삭제 → 저장된 응답 본문에 고객 원문 사본이 남지 않음
- **알림 발송**
  - 알림 행은 **업무 트랜잭션 안에서** `PENDING`으로 만듦 → 커밋되면 알림도 반드시 남음
  - 발송기는 `attempts < 5`인 `PENDING`(재시도 시각 도달) 또는 점유가 만료된 `SENDING`(`lease_until < now()`)을 `FOR UPDATE SKIP LOCKED`로 집고, 집을 때 `attempts` +1, 새 `send_token`, `SENDING` + `lease_until`(기본 2분 — 메일 API 호출 시간 제한 30초보다 충분히 김)로 점유. **한 번에 1건씩** 집음(묶음으로 집으면 뒤쪽 건이 점유 시간을 넘겨 시도만 소모됨). 점유가 만료된 `SENDING`인데 `attempts >= 5`면 `FAILED`(운영자 확인) → 보낸 뒤 매번 죽는 알림도 5번에서 멈춤
  - **보내기 직전** 같은 `send_token` 조건으로 점유를 한 번 더 연장하고, 0행이면(취소됐거나 다른 발송기가 다시 집음) 보내지 않음 → 탈퇴로 취소된 알림이나 점유를 잃은 발송기가 메일을 보내지 않음. 성공(`SENT`)·실패·점유 연장은 모두 `WHERE id = :id AND status = 'SENDING' AND send_token = :mine` 조건 → 멈췄다 돌아온 발송기가 다른 발송기가 다시 집은 행을 바꾸지 못함
  - **중복 발송**: 동시 발송은 막고 중복은 최소화하지만, 메일을 보낸 직후 결과를 기록하기 전에 발송기가 죽으면 점유 만료 뒤 다시 보낼 수 있음(외부 메일 서비스가 멱등 키를 지원하지 않으면 완전히 막을 수 없음). `dedupe_key`는 같은 알림 **행**이 두 번 생기는 것만 막음
  - 실패하면 같은 조건(`send_token` 포함)으로 기록(이미 취소됐거나 다른 발송기가 다시 집은 행은 바꾸지 않음). `attempts`는 바꾸지 않음(집을 때 이미 셈) → `attempts >= 5`면 `FAILED`(운영자 확인), 아니면 `PENDING` + `last_error`·`next_attempt_at`으로 재시도(탈퇴 때 함께 취소됨). 시도는 알림당 최대 5번
  - `dedupe_key`: 견적 알림은 `QUOTE_REVIEWED:{quoteId}:{revisionNo}`, 주문 알림은 `ORDER:{orderId}:{eventSeq}`(알림 대상인 주문 단위 이벤트에만 만듦), 결제 확인·환불 완료·추가 청구 입금 확인은 `PAYMENT:{payments.id}`(결제 행·환불 행 각각), 추가 청구 안내는 `REMAKE_CHARGE:{orderId}:{eventSeq}`
- **화면 알림 (SSE)**: 분석 완료뿐 아니라 검토 결과·만료·주문 변경 등 모든 `QUOTE_UPDATED` 신호를 `pg_notify('quote_events', quoteNo)` 한 채널로 보냄 → 모든 API 인스턴스가 받아 **자기에게 연결된 SSE에만** 전달
- **발번**: KST 업무일자별 카운터를 원자적으로 증가 (`INSERT ... ON CONFLICT (prefix, biz_date) DO UPDATE SET last_value = last_value + 1 RETURNING last_value`). 자정 초기화 작업이 필요 없음. 번호는 최소 4자리로 채우고 9,999를 넘으면 자릿수를 늘림(`Q-261020-10000`) → 번호가 바닥나 서비스가 멈추는 일이 없음 (회사 피드백 D6)

### 4.3 DB 제약

| 제약 | 목적 |
|---|---|
| `quote_revisions (quote_id, revision_no)` unique | 같은 견적에 같은 리비전 번호 중복 방지 |
| `order_status_events (order_id, seq)` unique | 주문별 이벤트 순번 중복 방지 |
| `orders (quote_id)` unique | 견적서 1장은 주문 1번만 |
| `mesh_analyses (analysis_key)` unique | 같은 분석 결과 중복 저장 방지 |
| `analysis_jobs (file_id)` unique (`status IN ('QUEUED','RUNNING')`인 행만, 부분 인덱스) | 파일당 진행 중 작업 1개 |
| `quote_items (quote_id, item_no)` unique, `quote_revision_items (quote_revision_id, item_no)` unique (주문 품목은 `order_items.item_no`가 전체 번호라 전역 unique) | 견적·리비전·주문 안 품목 번호 중복 방지 |
| `review_tasks (quote_id)` unique (`status = OPEN`인 행만, 부분 인덱스) | 한 견적에 열린 검토는 1건만 |
| `pricing_policies (status)` unique (`status = ACTIVE`인 행만, 부분 인덱스) | 활성 정책은 **최대** 1개. 정확히 1개는 초기 데이터 입력과 정책 교체(이전 행 `RETIRED` + 새 행 `ACTIVE`)를 한 트랜잭션에서 처리해 보장 |
| `refresh_tokens`, `user_tokens`, `guest_sessions`, `service_clients`의 `token_hash` unique | 토큰 조회·충돌 방지 |
| `notifications (dedupe_key)` unique | 같은 알림 행 중복 생성 방지 (발송 중복은 4.2 알림 발송 참고) |
| `quote_revisions (quote_id, id)` unique + `review_tasks`, `orders`의 `(quote_id, quote_revision_id)` → `quote_revisions (quote_id, id)` 복합 FK | 리비전이 실제로 그 견적에 속하는지 DB에서 보장 |
| `quote_items (quote_id, id)` unique + `quote_revision_items`의 `(quote_id, quote_item_id)` → `quote_items (quote_id, id)` 복합 FK (`quote_id`는 리비전의 견적과 같아야 함을 리비전 생성 트랜잭션에서 확인) | 리비전 품목이 다른 견적의 품목을 가리키지 않음 |
| `uploaded_files`, `quotes`의 소유자 CHECK | 회원 또는 비회원 세션 중 정확히 하나 |
| `quote_items.quantity`, `quote_revision_items.quantity` CHECK (1 ~ 10,000) | 수량 범위 |
| `quotes (spec_file_id)` unique (null 제외) | 사양서 파일은 견적 1건 전용 |
| 견적 생성·품목 추가·가져오기 시 견적·품목 파일·사양서 소유자 일치 검증 | 소유가 갈리지 않음 |
| `order_status_events` UPDATE·DELETE 차단 트리거 | append-only |

## 5. 모듈 4 · 마스터·정책

```mermaid
erDiagram
    machine_profiles {
        uuid id PK
        varchar code UK "SLA_F4"
        varchar name
        int build_x_mm
        int build_y_mm
        int build_z_mm
        int setup_seconds
        int hourly_rate_krw
        numeric_arr layer_heights_mm
        numeric default_layer_height_mm
        bool active
    }
    materials {
        uuid id PK
        varchar code UK "STD_GREY"
        varchar name
        int price_per_cm3_krw
        numeric density_g_cm3
        numeric support_factor
        numeric min_wall_mm
        jsonb sec_per_layer
        bool active
    }
    finishes {
        uuid id PK
        varchar code UK "SANDING"
        varchar name
        bool required
        varchar pricing_type "PER_ITEM(품목당 1회, 수량 무관 — B5) | PER_SURFACE(개당, 표면적 기준)"
        int base_krw
        int krw_per_cm2
        numeric overhang_multiplier
        int lead_time_add_days
        bool active
    }
    material_finishes {
        uuid material_id PK,FK
        uuid finish_id PK,FK
    }
    policy_settings {
        varchar key PK "PRICING | RAG | DFM | REVIEW | CALENDAR | ORDER"
        jsonb value
        uuid updated_by FK
        timestamptz updated_at
    }
    pricing_policies {
        uuid id PK
        varchar version UK
        varchar status "ACTIVE | RETIRED"
        jsonb snapshot "편집용 테이블 전체 사본 (테이블과 같은 단위·형식)"
        text change_note
        uuid published_by FK
        timestamptz effective_from
    }
    materials ||--o{ material_finishes : ""
    finishes ||--o{ material_finishes : ""
```

- 관리자가 저장 요청을 1번 보낼 때마다(한 요청에 여러 항목·여러 종류 가능) 전체를 묶어 `pricing_policies`에 새 버전 추가 → 견적 엔진은 항상 `ACTIVE` 버전 사용
- 수정 요청은 `baseVersion`으로 동시 수정 충돌 검사. 구현은 `WHERE status = 'ACTIVE' AND version = :baseVersion FOR UPDATE`로 잠그고, 0행이면(다른 관리자가 먼저 저장) `409 POLICY_VERSION_CONFLICT`
- **저장 시 검증**: 모든 활성 재질의 허용 후공정에 필수 후공정이 들어 있는지, 필수 후공정이 활성인지(비활성화 불가), 활성 재질·활성 장비가 각각 1개 이상인지, `PRICING.default_machine_code`가 활성 장비이고 그 장비의 `default_layer_height_mm`이 `layer_heights_mm`에 있는지. 어기면 저장 거부(`400 VALIDATION_FAILED`)
- **스냅샷 형식**: 편집용 테이블과 같은 단위·형식(초, 대문자 enum)으로 저장. 더미 `pricing_policy.json`은 가져오기 스크립트가 이 형식으로 변환해 첫 버전으로 넣음
- **정책 설정 키** (값은 모두 더미 `pricing_policy.json`의 기본값으로 시작, 백오피스에서 수정)
  - `PRICING`: 마진율 0.35, 최소 주문 20,000, 반올림 단위 100, 수량 할인 구간, 견적 유효기간 14일, 기본 납기 5영업일, `vat_rate` 0.1, 동시 적재 간격 `nesting_gap_mm` 5(회사 피드백 B1 공식의 여유 간격), **기본 장비 `default_machine_code`**(`SLA_F4`)
  - `RAG`: `top_k` 5, `clamp_min` 0.8, `clamp_max` 1.5, `default_when_no_match` 1.0
  - `DFM`: `min_wall_fail_mm` 0.4(전역 FAIL, 회사 답변 A1 — WARN은 재질별 `min_wall_mm`), `min_feature_warn_mm` 0.3, `overhang_warn_ratio` 0.3, 빌드 크기 초과·메시 오류·밀폐 공동 판정값
  - `REVIEW`: 검토 조건 임계값(`quote_total_krw_gte` 3,000,000 — 견적서 합계 기준(C9), 더미 `order_amount_krw_gte`에서 가져옴·`item_quantity_gte` 100·`ai_clarification_max_rounds` 2. 더미의 `lead_time_business_days_lt`는 쓰지 않음 — 납기 검토는 희망 납기 < 예상 납기(품목 최대)로 판정), 레진 탱크 용량 `resin_tank_mm3`(5,000,000), 주의·금지 키워드, 검토 회신 목표 시간, 사양서 치수 비교 허용 비율 `dimension_tolerance`(±10%)
  - `CALENDAR`: 영업일 계산에 쓰는 휴일 목록
  - `ORDER`: `auto_queue_on_paid`(P1, 기본 false — 회사 답변 C1)
- **장비 선택**: MVP는 활성 장비 1대. 여러 대가 활성이면 `PRICING.default_machine_code`의 장비로 계산하고 리비전 `machine_profile_code`에 기록(장비별 자동 배정은 범위 밖). 저장 검증에 "기본 장비가 활성인지" 포함
- **레이어 두께** (회사 답변 A3): 선택 가능한 값은 재질 `sec_per_layer`의 키와 장비 `layer_heights_mm`의 교집합. 생략하면 장비 `default_layer_height_mm`(0.1). 그 재질이 기본값을 지원하지 않으면 그 재질이 지원하는 값 중 가장 두꺼운 것(기본값이 0.05로 바뀌어도 0.1만 지원하는 재질이 막히지 않음). 운영자 조정(`adjust`)의 옵션도 같은 검증. 고객 화면의 "고정밀(0.05mm)" 옵션은 그 재질이 0.05를 지원할 때만 노출하고, 지원하지 않는 값을 보내면 `400 VALIDATION_FAILED`. 계산 순서는 [계산 공식 한 세트](./pricing-formula.md)
