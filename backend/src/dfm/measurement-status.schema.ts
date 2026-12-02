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

// 면 번호는 선택한 정규화·수리 메시 기준이다. 근거는 저장·운영자 확인용이며 판정에 쓰지 않는다.
const faceId = z.int().nonnegative().max(2147483647);
const vector3 = z.tuple([z.number(), z.number(), z.number()]);
const witnessSchema = z.strictObject({
  sourceFaceId: faceId,
  hitFaceIds: z.array(faceId).min(1), // 같은 거리 후보를 모두 보내므로 상한 없음
  pointMm: vector3,
  direction: vector3,
  hitPointMm: vector3,
});
// 키는 필수, 값만 null 허용. 키 누락을 "제외 없음"으로 해석하지 않는다.
const excludedObservationSchema = z
  .strictObject({
    minimumMm: z.number().positive(),
    reasonCode: z.literal('NON_OPPOSING_NORMAL'),
    witness: witnessSchema,
  })
  .nullable();
const wallNotProbed = {
  method: identifier.nullable(),
  reasonCode,
  witness: z.null(),
  excludedObservation: excludedObservationSchema, // 저장만 하고 판정에 쓰지 않는다
};
const wallLocalStatusSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('PROBED'),
    method: identifier,
    reasonCode: z.null(),
    witness: witnessSchema,
    excludedObservation: excludedObservationSchema,
  }),
  z.strictObject({ state: z.literal('NOT_RUN'), ...wallNotProbed }),
  z.strictObject({ state: z.literal('FAILED'), ...wallNotProbed }),
]);

/** v1은 돌출부, v2는 국소 벽 두께를 더한다 (108 BE 회신). 미지원 버전·항목을 조용히 무시하지 않는다. */
export const measurementStatusSchema = z.discriminatedUnion('schemaVersion', [
  z.strictObject({
    schemaVersion: z.literal(1),
    minFeatureMm: minFeatureStatusSchema,
  }),
  z.strictObject({
    schemaVersion: z.literal(2),
    minFeatureMm: minFeatureStatusSchema,
    wallLocalMinMm: wallLocalStatusSchema,
  }),
]);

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
  /** false면 제작 검사 6개를 PASS로 보인다(관리자 마스터 모드 설정). 없으면 켜짐 */
  dfmCheckEnabled?: boolean;
};
