import Decimal from 'decimal.js';
import { z } from 'zod';

// PG numeric 문자열도 반올림 없이 비교한다. 빈 문자열·NaN·Infinity는 측정값이 아니다.
const decimal = z
  .union([
    z.number(),
    z
      .string()
      .max(400) // float64 최솟값의 PG numeric 고정소수 문자열도 보존
      .regex(/^\d+(?:\.\d+)?$/),
  ])
  .transform((value) => new Decimal(value));
const nonnegative = decimal.refine(
  (v) => v.isFinite() && v.gte(0),
  '0 이상의 유한한 측정값',
);
const positive = nonnegative.refine((v) => v.gt(0), '0보다 큰 측정값');
const ratio = nonnegative.refine((v) => v.lte(1), '0~1 비율');
export const minFeatureValueSchema = nonnegative;
export const wallLocalValueSchema = positive;
export const bboxSchema = z.object({ x: positive, y: positive, z: positive });
export const orientationCodes = [
  'ORIGINAL',
  'ROT_X_180',
  'ROT_X_90',
  'ROT_X_270',
  'ROT_Y_90',
  'ROT_Y_270',
] as const;
export const orientationCodeSchema = z.enum(orientationCodes);
export const orientationSchema = z.object({
  code: orientationCodeSchema,
  bboxMm: bboxSchema,
  overhangRatio: ratio,
});
export const orientationsSchema = z
  .array(orientationSchema)
  .length(6)
  .refine(
    (rows) => new Set(rows.map((row) => row.code)).size === 6,
    '축 정렬 6방향이 각각 필요합니다',
  );

/** API 12.1의 측정 JSON. 빠진 측정은 null로 전달하며 0·false로 대체하지 않는다. */
export const dfmMeasurementsSchema = z.object({
  measuredTarget: z.enum(['ORIGINAL', 'REPAIRED']),
  repairStatus: z.enum(['NOT_NEEDED', 'SUCCEEDED', 'FAILED']),
  outputStorageKey: z.string().min(1).nullable(),
  bboxMm: bboxSchema.nullable(),
  orientations: orientationsSchema.nullable(),
  volumeMm3: positive.nullable(),
  surfaceAreaMm2: positive.nullable(),
  overhangRatio: ratio.nullable(),
  isWatertight: z.boolean().nullable(),
  isManifold: z.boolean().nullable(),
  hasSelfIntersection: z.boolean().nullable(),
  wallThicknessP01Mm: nonnegative.nullable(),
  wallLocalMinMm: wallLocalValueSchema.nullable().optional(), // 측정 상태 v2에서만 값이 있다
  minFeatureMm: minFeatureValueSchema.nullable(),
  hasEnclosedCavity: z.boolean().nullable(),
  measurementStatus: z.unknown().optional(), // JSONB는 소비 경계에서 별도 검증한다.
  pinSplit: z.unknown().optional(), // 핀 분리 요약 JSONB. 소비 경계(pin-split.ts)에서 검증 (DFM-11)
});

export const dfmSourceSchema = z.object({
  fileId: z.string().min(1),
  quoteItemId: z.string().min(1),
  quoteRevisionId: z.string().min(1).nullable(),
  meshAnalysisId: z.string().min(1),
  analysisKey: z.string().min(1),
  analyzerVersion: z.string().min(1),
  settingsHash: z.string().min(1),
  unit: z.enum(['MM', 'INCH']),
});

export type DfmMeasurements = z.input<typeof dfmMeasurementsSchema>;
export type DfmSource = z.infer<typeof dfmSourceSchema>;
export type MeasuredOrientation = z.input<typeof orientationSchema>;
