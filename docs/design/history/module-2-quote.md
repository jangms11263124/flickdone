# 모듈 2. AI 견적 — 결정 기록

> **이력 문서 (2026-10-19 `history/`로 이동)**: 본문은 당시 결정 과정이며 지금 설계와 반대인 곳이 많습니다. 구현 기준은 [ERD](../erd.md)·[API](../api.md)·[계산 공식](../pricing-formula.md)만 봅니다.

> 이 문서는 **결정 기록**입니다. 2026-10-15 팀 리뷰 반영 이후의 최신 설계는 [ERD](../erd.md)와 [API](../api.md) 문서를 기준으로 봅니다. 업무 규칙 결정(R1~R4)과 기업 승인 필요 항목은 [ERD 0장](../erd.md#0-결정-사항승인-필요-항목) 참고.

> **변경 (2026-10-19, 정의서 우선 재정렬)**: 회사가 팀 결정 32개에 피드백을 준 뒤, 회사 승인 없이 정의서와 다르게 했던 것을 정의서로 되돌렸습니다 — 견적서 1장 = 품목 여러 개(`quote_items`, 장바구니 = `DRAFT` 견적의 품목, `cart_items` 없음), 견적 상태는 8.1의 6개만, 제작 상태는 주문 단위(품목 상태·`productionAttemptNo` 없음), MES 계약은 9.4 그대로, 임베딩은 `print_history.embedding` 컬럼, 300만 원은 견적서 합계로 견적 단계 검토(R3 삭제). 아래 내용 중 이와 다른 부분은 이력일 뿐이며 최신 규칙은 [ERD 0장](../erd.md#0-결정-사항승인-필요-항목)을 봅니다.

- 범위: F2-01 ~ F2-09. 2-A 계산, 2-B 확정·검토 (확정 2026-10-14, 장바구니 흐름 변경 반영)
- 전제: 견적서 1장 = 3D 파일 1개 + 옵션 ([모듈 1](./module-1-order-intake.md))

> **변경 (2026-10-15, R2)**: 확정된 견적의 옵션을 바꾸면 새 견적이 아니라 **같은 견적의 새 리비전**으로 저장 (정의서 8.1). 아래 2-B 결정 5("옵션을 바꾸려면 새 견적")는 이 결정으로 대체됨

## 2-A. 계산

### 결정 사항

1. 메시 서비스(Python, 인프라 담당)는 측정값만 반환. DFM 판정·단가 계산은 백엔드(TypeScript) — 인프라 담당 합의 필요
2. 형상 측정은 파일당 1회. 옵션이 바뀌어도 측정은 재사용하고 계산만 다시 수행
3. 계산이 일어나는 시점
   - 업로드 완료 → 형상 측정 (비동기)
   - 옵션을 고르는 동안 → 미리보기(`estimate`). 계산만 하고 저장하지 않음
   - [견적 받기](`finalize`) → 최종 계산 결과를 리비전으로 저장
4. 진행 알림은 **SSE**. 이벤트는 "바뀌었다"는 신호만 보내고, 데이터는 `GET /quotes/{quoteNo}`로 다시 조회
   - 브라우저 기본 `EventSource`는 Authorization 헤더를 못 붙이므로 프론트는 fetch 기반 SSE 클라이언트 사용 (예: `@microsoft/fetch-event-source`)
   - 측정 워커와 SSE 연결 서버가 다른 프로세스면 Redis pub/sub으로 완료 이벤트 전달
   - 프록시(nginx)는 해당 경로 버퍼링 off
5. **수량과 출력시간**: 한 판(빌드 플레이트)에 같이 올라가는 수량은 출력시간이 1개와 같음 (SLA 특성, 더미 출력이력과도 일치)
   - 판당 적재 수량 = 바닥 면적 기준 격자 배치 `floor(200 / (x + 간격)) × floor(125 / (y + 간격))` (간격은 설정값)
   - 필요한 판 수 = `ceil(수량 / 판당 적재 수량)`, 총 출력시간 = 판 수 × 1판 출력시간
   - 개당 장비비 = 총 출력시간 × 시간당 단가 ÷ 수량
   - 정교한 자동 배치(네스팅)는 P2
6. 예상 납기 = 표준 리드타임(5영업일) + 선택 후공정의 추가일 **합계** (팀 결정)
7. **금액 반올림**: 품목 금액은 원 단위로 계산하고, 100원 단위 반올림은 **주문 합계에서 1번만** (팀 결정)
8. **RAG 보정 적용 방식** (팀 결정, 정의서 6.1의 "원가 × 보정계수"를 세분화)
   - 시간 보정계수(실제/예측 출력시간) → **장비비에만** 적용
   - 재료 보정계수(실제/예측 재료량 ml) → **재료비에만** 적용
   - 유사도 가중 평균. 불량(`defect = 1`) 이력은 계수 계산에서 제외하되 운영자 화면에 표시
9. **DFM 세부 규칙** (팀 결정)
   - 빌드 사이즈: 축 정렬 6방향 회전 검사. 회전해야만 들어가면 WARN + 회전한 방향의 Z 높이로 출력시간 계산
   - 오버행 비율: 하향 45° 초과 면적 / 전체 표면적 (바닥면 제외)
   - 벽 두께: 두께 분포의 하위 1% 값 사용
   - 메시 수리 성공 시 수리본으로 견적, 원본은 보관
10. 수량 할인은 품목(견적서)별로 적용. 여러 견적서 수량을 합산하지 않음 (팀 결정)

### 테이블

| 테이블 | 핵심 컬럼 |
|---|---|
| `mesh_analyses` | `file_id`, `status`(PENDING/DONE/FAILED), `bbox_x/y/z_mm`, `volume_mm3`, `surface_area_mm2`, `overhang_ratio`, `is_watertight`, `min_wall_mm`, `min_feature_mm`, `has_enclosed_cavity`, `feature_vector` |
| `print_history` | 더미 출력이력 400건 + `embedding` |

계산 결과(가격, DFM, RAG 근거)는 2-B의 `quote_revisions`와 그 하위 테이블에 저장됩니다.

### API

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET | `/files/{fileId}/analysis` | 형상 측정 결과 |
| GET | `/materials` | 재질 목록 + 허용 후공정 (조회 전용) |
| GET | `/finishes` | 후공정 목록 (조회 전용) |
| GET | `/quotes/{quoteNo}/events` | SSE. `{ "type": "QUOTE_UPDATED" }` 신호 |
| POST | `/quotes/{quoteNo}/estimate` | `{ materialCode, quantity, finishCodes, layerHeightMm? }` → 가격·DFM·예상 납기 미리보기 (저장 안 함) |
| POST | `mesh:8000/analyze` | 내부. 측정값만 반환 |

## 2-B. 확정·검토

### 결정 사항

1. 견적 상태

```
DRAFT ─[견적 받기]─┬─> QUOTED ──> (장바구니 → 구매) ──> ACCEPTED
                   │      └─(14일 지남)─> EXPIRED
                   └─> IN_REVIEW ─┬─> QUOTED (승인·단가 조정)
                                  └─> REJECTED (반려)
```

2. `finalize`는 고객이 확정한 옵션을 받아 **현재 활성 정책으로 계산**하고, 검토 조건(7장)을 평가해 `QUOTED` 또는 `IN_REVIEW`로 전환
3. **가격 규칙**: 견적을 받기 전(`DRAFT`)에는 항상 최신 단가. 확정(`QUOTED`)된 뒤에는 유효기간 14일 동안 가격 보장 (장바구니에 담아 둔 동안 단가가 바뀌어도 유지)
4. 리비전은 견적을 받을 때와 운영자가 단가를 조정할 때 생성. **견적서가 파일 1개 단위라 옵션·가격을 컬럼으로 저장**하고, DFM 판정과 RAG 근거는 리비전의 하위 행으로 저장
5. 확정된 견적서는 바뀌지 않음. 옵션을 바꾸려면 새 견적을 받음
6. `IN_REVIEW` 상태에서는 고객 수정 불가 → `QUOTE_NOT_EDITABLE`
7. 고객에게는 검토 사유 코드 대신 안내 문구와 예상 회신 시각만 노출
8. 만료는 1시간 주기 스케줄러로 `EXPIRED` 처리 + 구매 시 재확인
9. 견적 단위 검토 조건: DFM FAIL, 품목 수량 상한(**100개 이상 또는 레진 5L 초과 둘 다 검사**, 팀 결정), 요청 납기 < 예상 납기, 마스터에 없는 재질·후공정, AI 해석 미확정(`needs_review`), RAG 보정계수 경계, 키워드(`request_text` + `customer_note`)
   - 금지 키워드(총기·무기 등)도 자동 반려가 아니라 사유를 붙여 검토 큐로 → 운영자가 반려 (팀 결정)
   - AI 스키마 검증 실패 시 먼저 수동 입력을 유도하고, 그래도 미확정이면 검토 큐 (팀 결정)
   - 만료(`EXPIRED`)된 견적은 되살리지 않고 현재 정책으로 새 견적. 구매 후 변경은 취소 + 새 견적 (팀 결정)
10. **주문 전체에 걸리는 규칙은 구매할 때 확인** (모듈 3)
    - 최소 주문 금액 2만 원: 합계가 모자라면 **주문 불가** (팀 결정)
    - 합계 300만 원 이상: 결제는 받고, 주문 검토(`REVIEWING`) 단계에서 운영자가 반드시 확인하도록 표시

### 테이블

| 테이블 | 핵심 컬럼 |
|---|---|
| `quote_revisions` | `quote_id`, `revision_no`, `pricing_policy_id`, `created_by_type`(CUSTOMER/OPERATOR/SYSTEM), `change_reason`, `mesh_analysis_id`, `material_code`, `quantity`, `finish_codes`, `layer_height_mm`, `material_cost`, `machine_cost`, `finish_cost`, `rag_time_factor`, `rag_material_factor`, `unit_price`, `quantity_discount_rate`, `line_total`, `lead_time_business_days`, `dfm_verdict`, `breakdown`(jsonb) |
| `dfm_checks` | `quote_revision_id`, `rule_code`, `verdict`, `measured_value`, `threshold`, `explanation` |
| `rag_matches` | `quote_revision_id`, `print_history_id`, `rank`, `similarity`, `actual_over_predicted` |
| `review_tasks` | `public_id`, `quote_id`, `status`(OPEN/APPROVED/ADJUSTED/REJECTED), `reasons`(jsonb), `assignee_id`, `rejection_reason`, `expected_reply_at`, `resolved_by`, `resolved_at` |

### API

| 메서드 | 경로 | 권한 | 설명 |
|---|---|---|---|
| POST | `/quotes/{quoteNo}/finalize` | 고객 | `{ materialCode, quantity, finishCodes, layerHeightMm? }` → 계산·검토 조건 평가 → `QUOTED` / `IN_REVIEW` |
| GET | `/quotes/{quoteNo}/revisions` | 고객·운영자 | 리비전 목록 |
| GET | `/quotes/{quoteNo}/revisions/{revisionNo}` | 고객·운영자 | 리비전 상세 |
| GET | `/quotes/{quoteNo}/pdf` | 고객·운영자 | 견적서 PDF (P1) |
| GET | `/admin/review-tasks` | 운영자 | 검토 대기 목록 |
| GET | `/admin/review-tasks/{taskId}` | 운영자 | 사유, 견적, DFM, RAG 근거 이력, AI 해석 기록 |
| POST | `/admin/review-tasks/{taskId}/assign` | 운영자 | 담당자 지정 |
| POST | `/admin/review-tasks/{taskId}/approve` | 운영자 | 승인 → `QUOTED` |
| POST | `/admin/review-tasks/{taskId}/adjust` | 운영자 | `{ unitPrice, reason }` → 새 리비전, `QUOTED` |
| POST | `/admin/review-tasks/{taskId}/reject` | 운영자 | 반려(사유 필수) → `REJECTED` |

```json
// 자동 견적 성공
{ "quoteNo": "Q-261020-0007", "status": "QUOTED", "revisionNo": 1, "lineTotal": 448400, "expiresAt": "2026-11-03T15:00:00Z" }

// 검토 큐로 이동
{ "quoteNo": "Q-261020-0007", "status": "IN_REVIEW", "message": "운영자가 확인 중입니다", "expectedReplyAt": "2026-10-21T09:00:00Z" }
```
