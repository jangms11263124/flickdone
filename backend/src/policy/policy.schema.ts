import { z } from 'zod';
import { finishPricingType, policySettingKey } from '../db/schema';

/**
 * 정책 스냅샷 형식 (docs/erd.md 8장). `pricing_policies.snapshot`에 저장하고, 관리 화면 조회·수정도 이 형식을 쓴다.
 * 범위(max)는 DB 컬럼 정밀도에 맞춰 저장 전에 400으로 막는다.
 */
const code = z.string().regex(/^[A-Z0-9_]{1,32}$/, '대문자·숫자·_ 32자 이내');
const name = z.string().trim().min(1).max(100);
const krw = z.int().min(0);

/**
 * 관리 화면에서 저장할 수 있는 금액·장비 값의 상한. 읽기 형식은 옛 스냅샷도 읽게 넓게 두고 저장만 막는다.
 * DB `integer` 한계(2,147,483,647) 대신 운영에서 말이 되는 범위로 정했다. 화면(frontend/src/features/masters/utils/number-input.ts)과 같다
 */
export const POLICY_LIMITS = {
  materialPricePerCm3Krw: 100_000,
  finishBaseKrw: 1_000_000,
  finishKrwPerCm2: 10_000,
  machineHourlyRateKrw: 1_000_000,
  machineBuildMm: 10_000,
  machineSetupSeconds: 86_400, // 24시간
  minimumOrderKrw: 10_000_000,
  roundingUnitKrw: 10_000,
  reviewQuoteTotalKrw: 100_000_000,
} as const;
const krwUpTo = (max: number) => krw.max(max);
const layerMm = z.number().positive().max(9.99).multipleOf(0.01); // numeric(4,2)
// 중복 값은 400 (재질별 허용 후공정은 DB PK라 그대로 두면 500)
const unique = <T>(items: T[], key: (item: T) => unknown = (v) => v) =>
  new Set(items.map(key)).size === items.length;
const noDuplicates = { message: '중복된 값이 있음' };
// 레이어 두께 키: '0.1'도 받아 DB numeric(4,2) 문자열 형식('0.10')으로 맞춘다 (이전 시드 데이터도 그대로 읽힘)
const secPerLayer = z
  .record(
    z.string().regex(/^\d(\.\d{1,2})?$/, '레이어 두께(mm), 소수 2자리까지'),
    z.number().positive(),
  )
  .transform((v) =>
    Object.fromEntries(
      Object.entries(v).map(([k, sec]) => [Number(k).toFixed(2), sec]),
    ),
  )
  .pipe(
    z
      .record(z.string(), z.number())
      .refine((v) => Object.keys(v).length > 0, '레이어 두께가 1개 이상 필요'),
  );

export const machineProfileSchema = z.strictObject({
  code,
  name,
  buildXMm: z.int().positive(),
  buildYMm: z.int().positive(),
  buildZMm: z.int().positive(),
  setupSeconds: z.int().min(0),
  hourlyRateKrw: krw,
  layerHeightsMm: z
    .array(layerMm)
    .min(1)
    .refine((v) => unique(v), noDuplicates),
  defaultLayerHeightMm: layerMm,
  active: z.boolean(),
});

export const materialSchema = z.strictObject({
  code,
  name,
  pricePerCm3Krw: krw,
  densityGCm3: z.number().positive().max(999.999),
  supportFactor: z.number().min(0).max(99.999),
  minWallMm: z.number().positive().max(99.99),
  secPerLayer,
  finishesAllowed: z.array(code).refine((v) => unique(v), noDuplicates),
  active: z.boolean(),
});

export const finishSchema = z.strictObject({
  code,
  name,
  required: z.boolean(),
  pricingType: z.enum(finishPricingType.enumValues),
  baseKrw: krw,
  krwPerCm2: krw,
  overhangMultiplier: z.number().min(0).max(99.99),
  leadTimeAddDays: z.int().min(0).max(365),
  active: z.boolean(),
});

const ratio = z.number().min(0).max(1);
export const settingSchemas = {
  PRICING: z.strictObject({
    margin_rate: z.number().min(0).max(10),
    minimum_order_krw: krw,
    rounding_unit_krw: z.int().positive(),
    quantity_discounts: z
      .array(z.strictObject({ min_qty: z.int().positive(), rate: ratio }))
      .refine((v) => unique(v, (d) => d.min_qty), noDuplicates),
    quote_validity_days: z.int().positive(),
    standard_lead_time_business_days: z.int().positive(),
    vat_rate: ratio,
    nesting_gap_mm: z.number().min(0),
    default_machine_code: code,
  }),
  RAG: z
    .strictObject({
      top_k: z.int().positive(),
      clamp_min: z.number().positive(),
      clamp_max: z.number().positive(),
      default_when_no_match: z.number().positive(),
    })
    .refine((v) => v.clamp_min <= v.clamp_max, {
      path: ['clamp_max'],
      message: 'clamp_min 이상이어야 함',
    }),
  DFM: z.strictObject({
    min_wall_fail_mm: z.number().positive(),
    min_feature_warn_mm: z.number().positive(),
    overhang_warn_ratio: ratio,
  }),
  REVIEW: z.strictObject({
    quote_total_krw_gte: krw,
    item_quantity_gte: z.int().positive(),
    ai_clarification_max_rounds: z.int().min(0), // 옛 스냅샷도 읽게 넓게 둔다. 저장은 settingWriteSchemas
    resin_tank_mm3: z.number().positive(),
    keywords: z.array(z.string().trim().min(1)),
    prohibited_keywords: z.array(z.string().trim().min(1)),
    reply_target_business_hours: z.number().positive(),
    dimension_tolerance: ratio,
  }),
  CALENDAR: z.strictObject({ holidays: z.array(z.iso.date()) }),
  ORDER: z.strictObject({ auto_queue_on_paid: z.boolean() }),
} satisfies Record<(typeof policySettingKey.enumValues)[number], z.ZodType>;

/** 자연어 견적 해석(quote-intake)이 읽는 되물음 최대 횟수. 저장·시드·AI가 이 범위 하나를 쓴다 */
export const clarificationMaxRounds = z.int().min(1).max(10);

/** 저장 요청의 설정 형식. 읽기 형식(settingSchemas)보다 좁은 항목만 바꾼다 */
export const settingWriteSchemas = {
  ...settingSchemas,
  PRICING: settingSchemas.PRICING.extend({
    minimum_order_krw: krwUpTo(POLICY_LIMITS.minimumOrderKrw),
    rounding_unit_krw: z.int().positive().max(POLICY_LIMITS.roundingUnitKrw),
  }),
  REVIEW: settingSchemas.REVIEW.extend({
    quote_total_krw_gte: krwUpTo(POLICY_LIMITS.reviewQuoteTotalKrw),
    ai_clarification_max_rounds: clarificationMaxRounds,
  }),
};

// 저장 요청의 재질·후공정·장비 형식. 읽기 형식(스냅샷)보다 금액·크기 상한만 좁다
const materialWriteSchema = materialSchema.extend({
  pricePerCm3Krw: krwUpTo(POLICY_LIMITS.materialPricePerCm3Krw),
});
const finishWriteSchema = finishSchema.extend({
  baseKrw: krwUpTo(POLICY_LIMITS.finishBaseKrw),
  krwPerCm2: krwUpTo(POLICY_LIMITS.finishKrwPerCm2),
});
const buildMm = z.int().positive().max(POLICY_LIMITS.machineBuildMm);
const machineWriteSchema = machineProfileSchema.extend({
  buildXMm: buildMm,
  buildYMm: buildMm,
  buildZMm: buildMm,
  setupSeconds: z.int().min(0).max(POLICY_LIMITS.machineSetupSeconds),
  hourlyRateKrw: krwUpTo(POLICY_LIMITS.machineHourlyRateKrw),
});

export type SettingKey = keyof typeof settingSchemas;
export const settingKeySchema = z.enum(policySettingKey.enumValues);

export const policySnapshotSchema = z.strictObject({
  version: z.string(),
  machineProfiles: z.array(machineProfileSchema),
  materials: z.array(materialSchema),
  finishes: z.array(finishSchema),
  settings: z.strictObject(settingSchemas),
});
export type PolicySnapshot = z.infer<typeof policySnapshotSchema>;
export type MachineProfile = z.infer<typeof machineProfileSchema>;
export type Material = z.infer<typeof materialSchema>;
export type Finish = z.infer<typeof finishSchema>;

// ── 요청 본문 (docs/api.md 9장). 모든 수정은 baseVersion 필수 ──
const base = {
  baseVersion: z.string().min(1).max(40),
  changeNote: z.string().trim().min(1).max(500).optional(),
};
// PATCH: code + 바꿀 필드만, POST: 전체 필드 (active 생략 시 true)
const materialPatch = materialWriteSchema.partial().extend({ code });
const finishPatch = finishWriteSchema.partial().extend({ code });
const machinePatch = machineWriteSchema.partial().extend({ code });
const newMaterial = materialWriteSchema.extend({
  active: z.boolean().default(true),
});
const newFinish = finishWriteSchema.extend({
  active: z.boolean().default(true),
});
const newMachine = machineWriteSchema.extend({
  active: z.boolean().default(true),
});

export const policyPatchSchema = z.strictObject({
  ...base,
  materials: z.array(materialPatch).optional(),
  finishes: z.array(finishPatch).optional(),
  machineProfiles: z.array(machinePatch).optional(),
  settings: z
    .strictObject({
      PRICING: settingWriteSchemas.PRICING.optional(),
      RAG: settingWriteSchemas.RAG.optional(),
      DFM: settingWriteSchemas.DFM.optional(),
      REVIEW: settingWriteSchemas.REVIEW.optional(),
      CALENDAR: settingWriteSchemas.CALENDAR.optional(),
      ORDER: settingWriteSchemas.ORDER.optional(),
    })
    .optional(),
});
export const materialsPatchSchema = z.strictObject({
  ...base,
  materials: z.array(materialPatch).min(1),
});
export const materialsCreateSchema = z.strictObject({
  ...base,
  materials: z.array(newMaterial).min(1),
});
export const finishesPatchSchema = z.strictObject({
  ...base,
  finishes: z.array(finishPatch).min(1),
});
export const finishesCreateSchema = z.strictObject({
  ...base,
  finishes: z.array(newFinish).min(1),
});
export const machineCreateSchema = z.strictObject({
  ...base,
  machineProfile: newMachine,
});
export const machinePatchSchema = z.strictObject({
  ...base,
  ...machineWriteSchema.omit({ code: true }).partial().shape,
});
export const settingPatchSchema = z.strictObject({
  ...base,
  value: z.unknown(), // 키별 형식은 경로의 key를 보고 검사 (settingWriteSchemas)
});

/** 저장 1번에 반영할 변경. 모든 수정 API가 이 형식으로 바꿔 같은 저장 함수를 쓴다 */
type Rows<T> = T[] | undefined;
export type PolicyChanges = {
  add?: {
    materials?: Rows<Material>;
    finishes?: Rows<Finish>;
    machineProfiles?: Rows<MachineProfile>;
  };
  update?: {
    materials?: Rows<z.infer<typeof materialPatch>>;
    finishes?: Rows<z.infer<typeof finishPatch>>;
    machineProfiles?: Rows<z.infer<typeof machinePatch>>;
  };
  settings?: z.infer<typeof policyPatchSchema>['settings'];
};
