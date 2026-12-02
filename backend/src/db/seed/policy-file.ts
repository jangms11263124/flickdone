import { z } from 'zod';
import { clarificationMaxRounds } from '../../policy/policy.schema';

/**
 * 더미 정책 파일(`pricing_policy.json`, 회사 제공) 형식. 단위·이름이 테이블과 달라(분·소문자 enum·중첩 객체)
 * 여기서 검증한 뒤 `import-policy.ts`가 테이블 형식(초·대문자 enum)으로 바꾼다 (ERD 8장 스냅샷 형식).
 */
export const policyFileSchema = z.object({
  policy_version: z.string().min(1),
  effective_from: z.string().optional(),
  currency: z.literal('KRW').optional(),
  machine_profiles: z
    .array(
      z.object({
        code: z.string(),
        name: z.string(),
        build_volume_mm: z.object({
          x: z.number(),
          y: z.number(),
          z: z.number(),
        }),
        setup_minutes: z.number(),
        hourly_rate_krw: z.number().int(),
        layer_heights_mm: z.array(z.number()).min(1),
        default_layer_height_mm: z.number(),
      }),
    )
    .min(1),
  materials: z
    .array(
      z.object({
        code: z.string(),
        name: z.string(),
        price_per_cm3_krw: z.number().int(),
        density_g_cm3: z.number(),
        sec_per_layer: z.record(z.string().regex(/^\d+(\.\d+)?$/), z.number()), // 키 = 레이어 두께(mm)
        support_factor: z.number(),
        min_wall_mm: z.number(),
        finishes_allowed: z.array(z.string()),
        active: z.boolean().default(true),
      }),
    )
    .min(1),
  finishes: z
    .array(
      z.object({
        code: z.string(),
        name: z.string(),
        required: z.boolean().default(false),
        pricing: z.discriminatedUnion('type', [
          z.object({ type: z.literal('per_item'), base_krw: z.number().int() }),
          z.object({
            type: z.literal('per_surface'),
            krw_per_cm2: z.number().int(),
            overhang_multiplier: z.number().optional(),
          }),
        ]),
        lead_time_add_days: z.number().int().optional(),
      }),
    )
    .min(1),
  pricing: z.object({
    margin_rate: z.number(),
    minimum_order_krw: z.number().int(),
    rounding_unit_krw: z.number().int(),
    quantity_discounts: z.array(
      z.object({ min_qty: z.number().int(), rate: z.number() }),
    ),
    quote_validity_days: z.number().int(),
    standard_lead_time_business_days: z.number().int(),
    vat_rate: z.number(),
  }),
  rag_correction: z.object({
    top_k: z.number().int(),
    clamp_min: z.number(),
    clamp_max: z.number(),
    default_when_no_match: z.number(),
  }),
  dfm_rules: z.object({
    min_wall_mm: z.object({ fail_below: z.number(), warn_below: z.number() }),
    min_feature_mm: z.object({ warn_below: z.number() }),
    overhang_ratio: z.object({ warn_above: z.number() }),
  }),
  review_rules: z.object({
    order_amount_krw_gte: z.number().int(),
    item_quantity_gte: z.number().int(),
    ai_clarification_max_rounds: clarificationMaxRounds,
    keywords: z.array(z.string()),
    prohibited_keywords: z.array(z.string()),
  }),
});

export type PolicyFile = z.infer<typeof policyFileSchema>;

/** 더미 파일에 없어 설계에서 정한 값 (ERD 8장 정책 설정 키, pricing-formula 0장) */
export const DESIGN_DEFAULTS = {
  nestingGapMm: 5, // 회사 피드백 B1 "여유 간격" 해석 (변마다 5mm)
  resinTankMm3: 5_000_000, // 레진 탱크 5L (A4)
  reviewReplyTargetBusinessHours: 8,
  dimensionTolerance: 0.1, // 사양서 치수 비교 허용 비율 ±10%
  // CALENDAR. 2027년은 2027년 월력요항(우주항공청 2026-06-29 발표)의 공휴일·대체공휴일
  holidays: [
    '2026-10-03',
    '2026-10-05',
    '2026-10-09',
    '2026-12-25',
    '2027-01-01',
    '2027-02-06',
    '2027-02-07',
    '2027-02-08',
    '2027-02-09',
    '2027-03-01',
    '2027-05-01',
    '2027-05-03',
    '2027-05-05',
    '2027-05-13',
    '2027-06-06',
    '2027-07-17',
    '2027-07-19',
    '2027-08-15',
    '2027-08-16',
    '2027-09-14',
    '2027-09-15',
    '2027-09-16',
    '2027-10-03',
    '2027-10-04',
    '2027-10-09',
    '2027-10-11',
    '2027-12-25',
    '2027-12-27',
  ],
  autoQueueOnPaid: false, // ORDER.auto_queue_on_paid (회사 답변 C1, P1)
} as const;

/** policy_settings 6개 키의 값을 더미 파일에서 만든다 (ERD 8장) */
export function buildPolicySettings(
  file: PolicyFile,
): Record<
  'PRICING' | 'RAG' | 'DFM' | 'REVIEW' | 'CALENDAR' | 'ORDER',
  Record<string, unknown>
> {
  const [defaultMachine] = file.machine_profiles;
  if (!defaultMachine) throw new Error('machine_profiles가 비어 있음'); // 스키마의 min(1)로 이미 막힘
  return {
    PRICING: {
      margin_rate: file.pricing.margin_rate,
      minimum_order_krw: file.pricing.minimum_order_krw,
      rounding_unit_krw: file.pricing.rounding_unit_krw,
      quantity_discounts: file.pricing.quantity_discounts,
      quote_validity_days: file.pricing.quote_validity_days,
      standard_lead_time_business_days:
        file.pricing.standard_lead_time_business_days,
      vat_rate: file.pricing.vat_rate,
      nesting_gap_mm: DESIGN_DEFAULTS.nestingGapMm,
      default_machine_code: defaultMachine.code,
    },
    RAG: { ...file.rag_correction },
    DFM: {
      min_wall_fail_mm: file.dfm_rules.min_wall_mm.fail_below, // 전역 FAIL (A1). WARN은 재질별 min_wall_mm
      min_feature_warn_mm: file.dfm_rules.min_feature_mm.warn_below,
      overhang_warn_ratio: file.dfm_rules.overhang_ratio.warn_above,
    },
    REVIEW: {
      quote_total_krw_gte: file.review_rules.order_amount_krw_gte, // 견적서 합계 기준 (C9)
      item_quantity_gte: file.review_rules.item_quantity_gte,
      ai_clarification_max_rounds:
        file.review_rules.ai_clarification_max_rounds,
      resin_tank_mm3: DESIGN_DEFAULTS.resinTankMm3,
      keywords: file.review_rules.keywords,
      prohibited_keywords: file.review_rules.prohibited_keywords,
      reply_target_business_hours:
        DESIGN_DEFAULTS.reviewReplyTargetBusinessHours,
      dimension_tolerance: DESIGN_DEFAULTS.dimensionTolerance,
    },
    CALENDAR: { holidays: [...DESIGN_DEFAULTS.holidays] },
    ORDER: { auto_queue_on_paid: DESIGN_DEFAULTS.autoQueueOnPaid },
  };
}
