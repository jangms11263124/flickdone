import { minFeatureValueSchema, type DfmSource } from './dfm.schema';
import {
  measurementStatusSchema,
  verifiedFeatureProfileSchema,
  type VerifiedFeatureProfile,
} from './measurement-status.schema';

type FeatureValue = number | string | null;
export type IssueCode =
  | 'INVALID_STATUS_JSON'
  | 'INVALID_MEASURED_VALUE'
  | 'STATE_VALUE_CONFLICT'
  | 'MEASUREMENT_FAILED'
  | 'MEASUREMENT_NOT_RUN'
  | 'ABSENCE_EVIDENCE_INCOMPLETE'
  | 'UNAPPROVED_ABSENCE_PROFILE';
export type FeatureMeasurementIssue = {
  field: 'minFeatureMm' | 'wallLocalMinMm';
  code: IssueCode;
  reasonCode: string | null;
};
type Assessment = {
  value: FeatureValue;
  absenceVerified: boolean;
  notRun?: true;
  /** NOT_RUN의 사유(FEATURE_TIMEOUT 등). 시간 상한이면 판정은 그대로 두고 운영자 검토를 더한다 */
  notRunReason?: string | null;
  issue: FeatureMeasurementIssue | null;
};

function incomplete(
  code: IssueCode,
  reasonCode: string | null = null,
): Assessment {
  return {
    value: null,
    absenceVerified: false,
    issue: { field: 'minFeatureMm', code, reasonCode },
  };
}

/** null·미지원 JSON·실패의 잔여 수치를 검증된 부재로 바꾸지 않는다. */
export function assessMinFeature(
  value: FeatureValue,
  metadata: unknown,
  source: DfmSource | null,
  profiles: readonly VerifiedFeatureProfile[],
): Assessment {
  if (metadata === undefined || metadata === null)
    return { value, absenceVerified: false, issue: null };

  const parsed = measurementStatusSchema.safeParse(metadata);
  if (!parsed.success) return incomplete('INVALID_STATUS_JSON');
  const status = parsed.data.minFeatureMm;
  if (status.state === 'MEASURED') {
    const measured = minFeatureValueSchema.safeParse(value);
    if (!measured.success || !measured.data.gt(0))
      return incomplete('INVALID_MEASURED_VALUE');
    return { value, absenceVerified: false, issue: null };
  }
  if (value !== null) return incomplete('STATE_VALUE_CONFLICT');
  if (status.state === 'FAILED')
    return incomplete('MEASUREMENT_FAILED', status.reasonCode);
  // 미완료가 아니라 측정값 없는 WARN으로 판정한다 (S15P31D110-243)
  if (status.state === 'NOT_RUN')
    return {
      value: null,
      absenceVerified: false,
      notRun: true,
      notRunReason: status.reasonCode,
      issue: null,
    };

  const evidence = status.evidence;
  if (
    !evidence.inspectionCompleted ||
    !evidence.scopeSupported ||
    evidence.detectedCount !== 0
  )
    return incomplete('ABSENCE_EVIDENCE_INCOMPLETE');

  const approved = profiles.some((candidate) => {
    const parsedProfile = verifiedFeatureProfileSchema.safeParse(candidate);
    if (!parsedProfile.success) return false;
    const profile = parsedProfile.data;
    return (
      profile.profileId === evidence.profileId &&
      profile.method === status.method &&
      profile.analyzerVersion === source?.analyzerVersion &&
      profile.settingsHash === source?.settingsHash
    );
  });
  return approved
    ? { value: null, absenceVerified: true, issue: null }
    : incomplete('UNAPPROVED_ABSENCE_PROFILE');
}
