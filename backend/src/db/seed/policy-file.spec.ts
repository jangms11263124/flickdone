import { buildPolicySettings, policyFileSchema } from './policy-file';
import { toSnapshot } from './import-policy';

/** 더미 정책 파일과 같은 모양의 최소 입력 */
const sample = policyFileSchema.parse({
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

describe('더미 정책 파일 → 테이블 형식', () => {
  it('장비 셋업은 분→초, 후공정 가격 형식은 대문자 enum으로 바꾼다', () => {
    const snap = toSnapshot(sample);
    expect(snap.machineProfiles[0]?.setupSeconds).toBe(600);
    expect(snap.finishes.map((f) => f.pricingType)).toEqual([
      'PER_ITEM',
      'PER_SURFACE',
    ]);
    expect(snap.finishes[1]?.overhangMultiplier).toBe(2.0);
    expect(snap.finishes[0]?.krwPerCm2).toBe(0);
  });

  it('레이어당 시간 키는 DB 레이어 두께 형식(소수 2자리)으로 바꾼다', () => {
    const snap = toSnapshot(sample);
    expect(snap.materials[0]?.secPerLayer).toEqual({
      '0.05': 3.5,
      '0.10': 4.0,
    });
  });

  it('정책 설정 6개 키를 만들고 설계 기본값(적재 간격·레진 탱크·검토 기준)을 채운다', () => {
    const settings = buildPolicySettings(sample);
    expect(Object.keys(settings).sort((a, b) => a.localeCompare(b))).toEqual([
      'CALENDAR',
      'DFM',
      'ORDER',
      'PRICING',
      'RAG',
      'REVIEW',
    ]);
    expect(settings.PRICING).toMatchObject({
      nesting_gap_mm: 5,
      default_machine_code: 'SLA_F4',
      vat_rate: 0.1,
    });
    expect(settings.REVIEW).toMatchObject({
      quote_total_krw_gte: 3000000,
      resin_tank_mm3: 5_000_000,
    });
    expect(settings.REVIEW).not.toHaveProperty('lead_time_business_days_lt');
    expect(settings.DFM).toMatchObject({ min_wall_fail_mm: 0.4 });
    expect(settings.ORDER).toEqual({ auto_queue_on_paid: false });
  });

  it('형식이 어긋난 파일은 거부한다', () => {
    expect(() => policyFileSchema.parse({ policy_version: 'x' })).toThrow();
  });
});
