import { z } from 'zod';
import { isResourceLimit } from '../dfm/complex-model';
import type { WallExcludedObservation } from '../dfm/wall-local-measurement';
import { measurementStatusSchema } from '../dfm/measurement-status.schema';
import { pinSplitLimit } from '../dfm/pin-split';

/**
 * 운영자 검토 상세의 형상 근거 (S15P31D110-435). 판정 · 측정 로직은 바꾸지 않고, 저장된 값으로 사유를 한 줄로 풀어 쓴다.
 * 문구는 운영자 화면용이라 규칙 코드(MIN_WALL 등)를 그대로 쓴다.
 */

const count = z.int().nonnegative();
const meshErrorsSchema = z.object({
  boundaryEdgeCount: count,
  holeCount: count,
  nonManifoldEdgeCount: count,
  nonManifoldVertexCount: count,
  selfIntersection: z.enum(['FOUND', 'NONE', 'NOT_CHECKED']),
  selfIntersectionPointMm: z
    .tuple([z.number(), z.number(), z.number()])
    .nullable(),
});
export type MeshErrors = z.infer<typeof meshErrorsSchema>;

/** 워커가 저장한 메시 오류 개수(docs/ai/422). 저장 전 분석이거나 모양이 다르면 null */
export function readMeshErrors(value: unknown): MeshErrors | null {
  if (value == null) return null;
  const parsed = meshErrorsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export type ItemEvidence = {
  checks: readonly {
    ruleCode: string;
    verdict: string;
    measured: number | null;
    threshold: number | null;
  }[];
  wallExcluded: WallExcludedObservation | null;
  meshErrors: MeshErrors | null;
  /**
   * 대상 리비전 품목에 계산에 쓴 분석 결과가 있었는지. 근거는 접수 당시 리비전 값만 써서
   * 재분석 뒤에도 사유 한 줄이 바뀌지 않게 한다(지금 파일의 분석 작업은 쓰지 않음)
   */
  hasAnalysis: boolean;
  /** 계산에 쓴 분석 결과의 수리 상태 · 측정 상태 */
  repairStatus: string | null;
  measurementStatus: unknown;
  /** COMPLEX_MODEL 근거: 끝까지 재지 못한 자기 교차 · 내부 빈 공간, 핀 분리 요약. 옛 시험 값은 생략 가능 */
  hasSelfIntersection?: boolean | null;
  hasEnclosedCavity?: boolean | null;
  pinSplit?: unknown;
};

const mm = (value: number) => `${Number(value.toFixed(3))} mm`;
const percent = (value: number) => `${Number((value * 100).toFixed(1))}%`;

/** 규칙별 측정 · 기준 단위. 있다 · 없다로 보는 규칙(BUILD_VOLUME · MESH_ERROR)은 값을 쓰지 않는다 */
function valueText(ruleCode: string, value: number) {
  if (ruleCode === 'OVERHANG') return percent(value);
  if (ruleCode === 'ENCLOSED_CAVITY') return `${value}개`;
  if (ruleCode === 'MIN_WALL' || ruleCode === 'MIN_FEATURE') return mm(value);
  return null;
}

/**
 * 개수로 잡히는 문제가 하나도 없는지. MESH_ERROR는 면 방향 불일치 · 찌그러진 면 · 겹친 면 · 부피 음수로도 수리를 시도하는데
 * 이것들은 개수에 없어, 모두 0이면 '문제 없음'이 아니라 '개수로 잡히지 않는 문제'다 (!436 리뷰 P4)
 */
export function meshErrorsUncounted(errors: MeshErrors) {
  return (
    errors.holeCount === 0 &&
    errors.boundaryEdgeCount === 0 &&
    errors.nonManifoldEdgeCount === 0 &&
    errors.nonManifoldVertexCount === 0 &&
    errors.selfIntersection !== 'FOUND'
  );
}

export const MESH_ERRORS_UNCOUNTED =
  '개수로 잡히지 않는 형상 문제(면 방향 · 찌그러진 면 · 겹친 면 · 부피 등)';

/** 열린 구멍 2개 · 잘못 이어진 모서리 3개 · 교차 면 있음 */
export function meshErrorsText(errors: MeshErrors) {
  if (meshErrorsUncounted(errors)) return MESH_ERRORS_UNCOUNTED;
  const parts = [
    `열린 구멍 ${errors.holeCount}개`,
    `잘못 이어진 모서리 ${errors.nonManifoldEdgeCount}개`,
    `잘못 이어진 꼭짓점 ${errors.nonManifoldVertexCount}개`,
  ];
  const crossing = {
    FOUND: '교차 면 있음',
    NONE: '교차 면 없음',
    NOT_CHECKED: '교차 면 확인 못 함',
  }[errors.selfIntersection];
  return [...parts, crossing].join(' · ');
}

function failText(
  check: ItemEvidence['checks'][number],
  meshErrors: MeshErrors | null,
) {
  // FAIL 규칙에만 부르므로 개수는 수리에 실패한 원본 메시 기준이다
  if (check.ruleCode === 'MESH_ERROR' && meshErrors)
    return `MESH_ERROR(${meshErrorsText(meshErrors)})`;
  const measured =
    check.measured === null ? null : valueText(check.ruleCode, check.measured);
  const threshold =
    check.threshold === null
      ? null
      : valueText(check.ruleCode, check.threshold);
  const values = [
    measured && `측정 ${measured}`,
    threshold && `기준 ${threshold}`,
  ].filter(Boolean);
  return values.length > 0
    ? `${check.ruleCode}(${values.join(' · ')})`
    : check.ruleCode;
}

/** 측정하지 못한 국소 벽 · 미세 피처 상태 (v2 측정 상태만). limitOnly면 시간 · 메모리 상한 사유만 */
function unmeasured(measurementStatus: unknown, limitOnly = false) {
  const parsed = measurementStatusSchema.safeParse(measurementStatus);
  if (!parsed.success || parsed.data.schemaVersion !== 2) return [];
  const entries = [
    ['국소 벽 두께', parsed.data.wallLocalMinMm],
    ['미세 피처', parsed.data.minFeatureMm],
  ] as const;
  return entries.flatMap(([name, entry]) => {
    const reason = entry.reasonCode ? `(${entry.reasonCode})` : '';
    return (entry.state === 'NOT_RUN' || entry.state === 'FAILED') &&
      (!limitOnly || isResourceLimit(entry.reasonCode))
      ? [`${name} ${entry.state}${reason}`]
      : [];
  });
}

/**
 * 형상 사유의 근거 한 줄 (`reasons[].detail`). 품목 사유만, 근거가 없으면 undefined.
 * MIN_WALL_UNCERTAIN · DFM_FAIL · ANALYSIS_FAILED · COMPLEX_MODEL만 채운다(수량 · 금액 · 납기 사유는 정책 값이 필요해 이번 범위 밖).
 * 대상 리비전 값(DFM 결과 · 계산에 쓴 분석 결과)만 써서 재분석 · 조정 중에도 접수 당시 근거가 그대로다
 */
export function reasonDetail(
  code: string,
  item: ItemEvidence | undefined,
): string | undefined {
  if (!item) return undefined;
  if (code === 'MIN_WALL_UNCERTAIN') return minWallUncertainDetail(item);
  if (code === 'DFM_FAIL') {
    const fails = item.checks.filter((c) => c.verdict === 'FAIL');
    if (fails.length === 0) return undefined;
    return `FAIL ${fails.map((c) => failText(c, item.meshErrors)).join(', ')}`;
  }
  if (code === 'ANALYSIS_FAILED') return analysisFailedDetail(item);
  if (code === 'COMPLEX_MODEL') return complexDetail(item);
  return undefined;
}

/** 판정에서 뺀 짧은 벽 관측과 기준 (MIN_WALL_UNCERTAIN) */
function minWallUncertainDetail(item: ItemEvidence): string | undefined {
  const wall = item.checks.find((c) => c.ruleCode === 'MIN_WALL');
  if (!item.wallExcluded || wall?.threshold == null) return undefined;
  const measured = wall.measured === null ? '' : `(측정 ${mm(wall.measured)})`;
  return `제외 관측 ${mm(item.wallExcluded.minimumMm)}가 기준 ${mm(wall.threshold)}보다 짧아요${measured}. 마주 보지 않는 면까지의 거리라 판정에 넣지 않았어요`;
}

/** 분석 결과 없음 → 수리 실패 → 측정하지 못한 항목 순서 (ANALYSIS_FAILED) */
function analysisFailedDetail(item: ItemEvidence): string | undefined {
  if (!item.hasAnalysis) return '계산에 쓸 형상 분석 결과가 없었어요';
  if (item.repairStatus === 'FAILED')
    return '메시를 자동으로 수리하지 못해 측정을 끝내지 못했어요';
  const missing = unmeasured(item.measurementStatus);
  return missing.length > 0
    ? `측정하지 못한 항목: ${missing.join(', ')}`
    : undefined;
}

/** 어느 측정이 시간 · 메모리 상한으로 빠졌는지 (COMPLEX_MODEL, docs/ai/complex-model-review.md) */
function complexDetail(item: ItemEvidence): string | undefined {
  if (!item.hasAnalysis)
    return '형상 분석이 시간 · 메모리 상한 안에 끝나지 않아 계산에 쓸 결과가 없었어요';
  const parts = unmeasured(item.measurementStatus, true);
  if (item.hasSelfIntersection === null) parts.push('자기 교차 확인 못 함');
  if (item.hasEnclosedCavity === null) parts.push('내부 빈 공간 확인 못 함');
  const pin = pinSplitLimit(item.pinSplit);
  if (pin) parts.push(`핀 분리 중단(${pin})`);
  return parts.length > 0
    ? `시간 · 메모리 상한으로 끝까지 재지 못한 항목: ${parts.join(', ')}`
    : undefined;
}
