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
