import { policyFileSchema } from '../../src/db/seed/policy-file';

/** 더미 정책 파일과 같은 모양의 최소 입력 */
export const samplePolicyFile = policyFileSchema.parse({
  policy_version: 'test-v1',
  machine_profiles: [
    {
      code: 'SLA_F4',
      name: 'SLA',
      build_volume_mm: { x: 200, y: 125, z: 210 },
      setup_minutes: 10,
      hourly_rate_krw: 12000,
      layer_heights_mm: [0.05, 0.1],
      default_layer_height_mm: 0.1,
    },
  ],
  materials: [
    {
      code: 'STD_GREY',
      name: '스탠다드 그레이',
      price_per_cm3_krw: 350,
      density_g_cm3: 1.18,
      sec_per_layer: { '0.05': 3.5, '0.1': 4.0 },
      support_factor: 0.15,
      min_wall_mm: 0.6,
      finishes_allowed: ['BASIC', 'SUPPORT_REMOVAL'],
    },
  ],
  finishes: [
    {
      code: 'BASIC',
      name: '기본',
      required: true,
      pricing: { type: 'per_item', base_krw: 2000 },
    },
    {
      code: 'SUPPORT_REMOVAL',
      name: '서포트 제거',
      required: true,
      pricing: {
        type: 'per_surface',
        krw_per_cm2: 15,
        overhang_multiplier: 2.0,
      },
    },
  ],
  pricing: {
    margin_rate: 0.35,
    minimum_order_krw: 20000,
    rounding_unit_krw: 100,
    quantity_discounts: [{ min_qty: 1, rate: 1.0 }],
    quote_validity_days: 14,
    standard_lead_time_business_days: 5,
    vat_rate: 0.1,
  },
  rag_correction: {
    top_k: 5,
    clamp_min: 0.8,
    clamp_max: 1.5,
    default_when_no_match: 1.0,
  },
  dfm_rules: {
    min_wall_mm: { fail_below: 0.4, warn_below: 0.6 },
    min_feature_mm: { warn_below: 0.3 },
    overhang_ratio: { warn_above: 0.3 },
  },
  review_rules: {
    order_amount_krw_gte: 3000000,
    item_quantity_gte: 100,
    ai_clarification_max_rounds: 2,
    keywords: ['의료'],
    prohibited_keywords: ['총기'],
  },
});
