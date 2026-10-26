import { z } from 'zod';

const identifier = z.string().trim().min(1).max(128);
const reasonCode = z
  .string()
  .max(64)
  .regex(/^[A-Z][A-Z0-9_]*$/)
  .refine((value) => value === value.trim());
const absenceEvidenceSchema = z.strictObject({
  profileId: identifier,
  inspectionCompleted: z.boolean(),
  scopeSupported: z.boolean(),
  detectedCount: z.int().nonnegative(),
});
const minFeatureStatusSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('MEASURED'),
    method: identifier,
    reasonCode: z.null(),
    evidence: z.null(),
  }),
  z.strictObject({
    state: z.literal('NONE_DETECTED'),
    method: identifier,
    reasonCode: z.null(),
    evidence: absenceEvidenceSchema,
  }),
  z.strictObject({
    state: z.literal('FAILED'),
    method: identifier.nullable(),
    reasonCode,
    evidence: z.null(),
  }),
  z.strictObject({
    state: z.literal('NOT_RUN'),
    method: identifier.nullable(),
    reasonCode,
    evidence: z.null(),
  }),
]);

/** v1은 돌출부 상태만 정의한다. 미지원 버전·항목을 조용히 무시하지 않는다. */
export const measurementStatusSchema = z.strictObject({
  schemaVersion: z.literal(1),
  minFeatureMm: minFeatureStatusSchema,
});

/** 워커 JSON에서 받지 않고 BE 호출자가 공급하는 검토 완료 프로파일. */
export const verifiedFeatureProfileSchema = z.strictObject({
  profileId: identifier,
  method: identifier,
  analyzerVersion: z.string().min(1).max(32),
  settingsHash: z.string().min(1).max(64),
  validationRef: z.string().trim().min(1).max(512),
});

export type MeasurementStatus = z.infer<typeof measurementStatusSchema>;
export type VerifiedFeatureProfile = z.infer<
  typeof verifiedFeatureProfileSchema
>;
export type DfmEvaluationOptions = {
  verifiedFeatureProfiles?: readonly VerifiedFeatureProfile[];
};
