import type {
  DfmEvaluationOptions,
  MeasurementStatus,
  VerifiedFeatureProfile,
} from '../../src/dfm/measurement-status.schema';

/** 소비 로직 시험 전용. 실제 AI 알고리즘의 검토·승인 기록이 아니다. */
export const featureProfile: VerifiedFeatureProfile = {
  profileId: 'fixture-profile',
  method: 'fixture-protrusion',
  analyzerVersion: '0.1.0',
  settingsHash: 'settings-1',
  validationRef: 'test-fixture/absence-and-protrusion-cases',
};
export const verifiedFeatureOptions: DfmEvaluationOptions = {
  verifiedFeatureProfiles: [featureProfile],
};

type Vector3 = [number, number, number];
const witness = () => ({
  sourceFaceId: 12,
  hitFaceIds: [34],
  pointMm: [0, 0, 1] as Vector3,
  direction: [0, 0, -1] as Vector3,
  hitPointMm: [0, 0, 0.8] as Vector3,
});

/** 측정 상태 v2. 면 번호·좌표는 형식 예시이며 실제 측정값이 아니다. */
export function wallStatus(
  state: 'PROBED' | 'NOT_RUN' | 'FAILED',
  excludedMm: number | null = null,
  /** 미측정 사유를 바꿀 때(LOCAL_WALL_TIME_LIMIT 등) */
  reasonCode?: string,
): MeasurementStatus {
  const excludedObservation =
    excludedMm === null
      ? null
      : {
          minimumMm: excludedMm,
          reasonCode: 'NON_OPPOSING_NORMAL' as const,
          witness: witness(),
        };
  return {
    schemaVersion: 2,
    minFeatureMm: featureStatus('MEASURED').minFeatureMm,
    wallLocalMinMm:
      state === 'PROBED'
        ? {
            state,
            method: 'fixture-opposing-wall',
            reasonCode: null,
            witness: witness(),
            excludedObservation,
          }
        : {
            state,
            method: null,
            reasonCode:
              reasonCode ??
              (state === 'FAILED'
                ? 'FLOAT32_GEOMETRY_COLLAPSE'
                : 'LOCAL_WALL_FACE_LIMIT'),
            witness: null,
            excludedObservation,
          },
  };
}

export function featureStatus(
  state: MeasurementStatus['minFeatureMm']['state'],
): MeasurementStatus {
  const common = { method: featureProfile.method };
  switch (state) {
    case 'MEASURED':
      return {
        schemaVersion: 1,
        minFeatureMm: { ...common, state, reasonCode: null, evidence: null },
      };
    case 'NONE_DETECTED':
      return {
        schemaVersion: 1,
        minFeatureMm: {
          ...common,
          state,
          reasonCode: null,
          evidence: {
            profileId: featureProfile.profileId,
            inspectionCompleted: true,
            scopeSupported: true,
            detectedCount: 0,
          },
        },
      };
    case 'FAILED':
    case 'NOT_RUN':
      return {
        schemaVersion: 1,
        minFeatureMm: {
          state,
          method: state === 'NOT_RUN' ? null : common.method,
          reasonCode:
            state === 'FAILED' ? 'ALGORITHM_ERROR' : 'NOT_IMPLEMENTED',
          evidence: null,
        },
      };
  }
}
