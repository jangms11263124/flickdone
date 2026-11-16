import { wallLocalValueSchema } from './dfm.schema';
import { measurementStatusSchema } from './measurement-status.schema';
import type {
  FeatureMeasurementIssue,
  IssueCode,
} from './min-feature-measurement';

type WallValue = number | string | null;
export type WallLocalAssessment = {
  /** 판정에 넣을 국소 최솟값. 상태 없는 기존 행·v1이면 null이고 P01만으로 판정한다 */
  value: WallValue;
  /** PROBED의 제외 관측 최솟값. 제외 때문에 판정이 좋아졌는지 비교할 때만 쓴다 */
  excludedMm: number | null;
  /** false면 P01로 완료 판정을 대신하지 않고 확인한 FAIL만 남긴다 */
  complete: boolean;
  issue: FeatureMeasurementIssue | null;
};

const LEGACY: WallLocalAssessment = {
  value: null,
  excludedMm: null,
  complete: true,
  issue: null,
};

function incomplete(
  code: IssueCode | null,
  reasonCode: string | null = null,
): WallLocalAssessment {
  return {
    value: null,
    excludedMm: null,
    complete: false,
    issue: code && { field: 'wallLocalMinMm', code, reasonCode },
  };
}

/** 측정 상태 v2의 국소 벽 두께 (108 BE 회신). 미측정·잔여 수치를 안전한 값으로 바꾸지 않는다 */
export function assessWallLocal(
  value: WallValue,
  metadata: unknown,
): WallLocalAssessment {
  const parsed =
    metadata == null ? null : measurementStatusSchema.safeParse(metadata);
  // 상태 JSON 오류는 돌출부 쪽 INVALID_STATUS_JSON 하나로 알린다
  if (parsed && !parsed.success) return incomplete(null);
  const status =
    parsed?.data.schemaVersion === 2 ? parsed.data.wallLocalMinMm : null;
  if (!status)
    return value === null ? LEGACY : incomplete('STATE_VALUE_CONFLICT');
  if (status.state !== 'PROBED') {
    if (value !== null) return incomplete('STATE_VALUE_CONFLICT');
    return incomplete(
      status.state === 'FAILED' ? 'MEASUREMENT_FAILED' : 'MEASUREMENT_NOT_RUN',
      status.reasonCode,
    );
  }
  if (!wallLocalValueSchema.safeParse(value).success)
    return incomplete('INVALID_MEASURED_VALUE');
  return {
    value,
    excludedMm: status.excludedObservation?.minimumMm ?? null,
    complete: true,
    issue: null,
  };
}

export type WallExcludedObservation = {
  minimumMm: number;
  pointMm: [number, number, number];
  hitPointMm: [number, number, number];
};

/**
 * 측정에서 제외한 짧은 거리(마주 보지 않는 면까지)와 그 위치. 운영자 확인용 표시이며 판정에 쓰지 않는다 (S15P31D110-427).
 * 좌표는 분석 메시 mm 기준이다(원본 × 단위, 이동·회전 없음). 상태가 없거나 형식이 맞지 않으면 null.
 */
export function readWallExcludedObservation(
  metadata: unknown,
): WallExcludedObservation | null {
  if (metadata == null) return null;
  const parsed = measurementStatusSchema.safeParse(metadata);
  if (!parsed.success || parsed.data.schemaVersion !== 2) return null;
  const observation = parsed.data.wallLocalMinMm.excludedObservation;
  if (!observation) return null;
  return {
    minimumMm: observation.minimumMm,
    pointMm: observation.witness.pointMm,
    hitPointMm: observation.witness.hitPointMm,
  };
}
