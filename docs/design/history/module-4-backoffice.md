# 모듈 4. 운영자 백오피스 — 결정 기록

> **이력 문서 (2026-10-19 `history/`로 이동)**: 본문은 당시 결정 과정이며 지금 설계와 반대인 곳이 많습니다. 구현 기준은 [ERD](../erd.md)·[API](../api.md)·[계산 공식](../pricing-formula.md)만 봅니다.

> 이 문서는 **결정 기록**입니다. 2026-10-15 팀 리뷰 반영 이후의 최신 설계는 [ERD](../erd.md)와 [API](../api.md) 문서를 기준으로 봅니다. 업무 규칙 결정(R1~R4)과 기업 승인 필요 항목은 [ERD 0장](../erd.md#0-결정-사항승인-필요-항목) 참고.

- 범위: F4-01 ~ F4-06
- 이미 다른 모듈에서 처리한 기능
  - F4-01 견적 검토 큐 → [모듈 2](./module-2-quote.md)
  - F4-03 주문 상태 변경·재제작 → [모듈 3](./module-3-order.md)
  - F4-04 역할별 권한 → `users.role` (CUSTOMER / OPERATOR / ADMIN 고정 3개라 별도 테이블 없음)
- 이 문서의 대상: F4-02 재질·후공정·단가 정책, F4-05 현황판·통계(P1), F4-06 검토 조건 설정(P1)

## 결정 사항

1. **편집용 테이블과 기록용 버전을 분리** (2026-10-14)
   - 편집용: `materials`, `finishes`, `material_finishes`, `machine_profiles`, `policy_settings` — 운영자가 화면에서 수정
   - 기록용: `pricing_policies` — 저장할 때마다 편집용 전체를 JSON으로 묶어 새 버전 추가, 이전 버전은 `RETIRED`
   - 견적 엔진은 항상 `ACTIVE` 버전으로 계산. 확정된 견적서는 당시 버전을 가리키므로 가격 유지
2. **저장 버튼 1번 = 버전 1개** (2026-10-14)
   - 저장 한 번에 여러 항목을 담을 수 있음 (예: 재질 7종 단가 일괄 인상 → 버전 1개)
   - 저장 즉시 반영 (F4-02 "수정 즉시 견적 엔진 반영"). 임시 저장 상태는 두지 않음
3. 삭제 없음. 재질·후공정은 `active = false`로 비활성화만
4. 더미 `pricing_policy.json`을 그대로 첫 버전으로 넣을 수 있게 `snapshot` 형식을 맞춤
5. 현황판·통계는 새 테이블 없이 `orders`, `order_items`, `payments`에서 계산
6. **매출 = 결제 완료 금액 − 환불 금액 (VAT 제외)**. 결제일·환불일 기준 집계 (2026-10-15)
7. 정책 수정 요청은 `baseVersion`으로 동시 수정 충돌 검사 (2026-10-15)

## 테이블

| 테이블 | 핵심 컬럼 |
|---|---|
| `materials` | `code`, `name`, `price_per_cm3_krw`, `density_g_cm3`, `sec_per_layer`(jsonb), `support_factor`, `min_wall_mm`, `active`, `sort_order` |
| `finishes` | `code`, `name`, `required`, `pricing_type`(PER_ITEM/PER_SURFACE), `base_krw`, `krw_per_cm2`, `overhang_multiplier`, `lead_time_add_days`, `active` |
| `material_finishes` | `material_id`, `finish_id` |
| `machine_profiles` | `code`, `build_x/y/z_mm`, `setup_seconds`, `hourly_rate_krw`, `layer_heights_mm`, `default_layer_height_mm`, `active` |
| `policy_settings` | `key`(PRICING/RAG/DFM/REVIEW), `value`(jsonb), `updated_by`, `updated_at` |
| `pricing_policies` | `version`, `status`(ACTIVE/RETIRED), `snapshot`(jsonb), `change_note`, `published_by`, `effective_from` |

## API (확정 2026-10-15)

**단가 정책 편집** — 수정은 관리자만, 운영자는 조회만

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET | `/admin/policy` | 현재 정책 전체 (재질, 후공정, 장비, 설정값) |
| PATCH | `/admin/materials` | 재질 여러 개 일괄 수정·비활성화 → 새 버전 1개 |
| POST | `/admin/materials` | 재질 추가 (가능한 후공정 포함) → 새 버전 |
| PATCH | `/admin/finishes` | 후공정 여러 개 일괄 수정·비활성화 → 새 버전 |
| POST | `/admin/finishes` | 후공정 추가 → 새 버전 |
| PATCH | `/admin/machine-profiles/{code}` | 장비 수정 → 새 버전 |
| PATCH | `/admin/settings/{key}` | `PRICING` / `RAG` / `DFM` / `REVIEW` 설정 수정 → 새 버전 (F4-06) |
| GET | `/admin/pricing-policies` | 버전 이력 |
| GET | `/admin/pricing-policies/{version}` | 특정 버전 스냅샷 |

```json
PATCH /admin/materials
{
  "baseVersion": "2026.10-v3",
  "changeNote": "레진 원가 인상 반영",
  "items": [
    { "code": "STD_GREY", "pricePerCm3Krw": 380 },
    { "code": "STD_WHITE", "pricePerCm3Krw": 380 }
  ]
}
→ { "version": "2026.10-v4" }
```

- 모든 수정 요청에 `baseVersion` 필수. 현재 `ACTIVE` 버전과 다르면 `409 POLICY_VERSION_CONFLICT` → 새로고침 후 다시 수정 (동시 수정 덮어쓰기 방지)

**사용자·권한** — 관리자

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET | `/admin/users` | 사용자 목록 |
| POST | `/admin/users/invite` | 운영자 계정 초대 |
| PATCH | `/admin/users/{userId}/role` | 역할 변경 |

**현황판·통계 (P1)** — 운영자·관리자

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET | `/admin/stats/summary` | 상태별 주문 건수, 기간 매출 |
| GET | `/admin/stats/timeseries` | `granularity=DAY\|WEEK\|MONTH`, `metric=ORDERS\|REVENUE` |
| POST | `/admin/stats/ask` | 자연어 → SQL 통계 조회 (P2) |

- **매출 기준** (2026-10-15): 결제 완료 금액 − 환불 금액, VAT 제외. 결제는 결제일, 환불은 환불일 기준으로 집계 → 취소·반려 주문은 환불로 자연스럽게 상쇄
