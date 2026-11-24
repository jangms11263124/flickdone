/**
 * 시험 전용: 통합 분석기 결과(result.json)를 DB 행(DfmAnalysisRecord)과 같은 모양으로 옮긴다.
 * 핀 경계(pin-boundary)·미세 핀(pin-wall-split) 시험이 함께 쓴다.
 * 이름이 spec.ts로 끝나 빌드에서 빠지고, '.spec.ts'가 아니라 jest가 시험 파일로 돌리지 않는다.
 */
import type { DfmAnalysisRecord } from './mesh-analysis-adapter';

/** 워커 결과 중 DB 행으로 옮기는 측정 칸 */
export type WorkerMeasurement = {
  analyzerVersion: string;
  measuredTarget: DfmAnalysisRecord['measuredTarget'];
  repairStatus: DfmAnalysisRecord['repairStatus'];
  bboxMm: { x: number; y: number; z: number };
  orientations: DfmAnalysisRecord['orientations'];
  volumeMm3: number;
  surfaceAreaMm2: number;
  overhangRatio: number;
  isWatertight: boolean;
  isManifold: boolean;
  hasSelfIntersection: boolean;
  hasEnclosedCavity: boolean;
  wallThicknessP01Mm: number | null;
  wallLocalMinMm: number | null;
  minFeatureMm: number | null;
  measurementStatus: Record<string, unknown>;
};

const text = (value: number | null) => (value === null ? null : String(value));

/** 행마다 다른 칸(id·키·설정 해시·출력 경로)은 시험이 정한다. pinSplit 같은 나머지 칸은 결과에 덧붙인다 */
export function workerResultRow(
  result: WorkerMeasurement,
  row: Pick<
    DfmAnalysisRecord,
    'id' | 'analysisKey' | 'settingsHash' | 'outputStorageKey'
  >,
): DfmAnalysisRecord {
  return {
    id: row.id,
    analysisKey: row.analysisKey,
    analyzerVersion: result.analyzerVersion,
    settingsHash: row.settingsHash,
    unit: 'MM',
    measuredTarget: result.measuredTarget,
    repairStatus: result.repairStatus,
    outputStorageKey: row.outputStorageKey,
    bboxXMm: String(result.bboxMm.x),
    bboxYMm: String(result.bboxMm.y),
    bboxZMm: String(result.bboxMm.z),
    volumeMm3: String(result.volumeMm3),
    surfaceAreaMm2: String(result.surfaceAreaMm2),
    orientations: result.orientations,
    overhangRatio: String(result.overhangRatio),
    isWatertight: result.isWatertight,
    isManifold: result.isManifold,
    hasSelfIntersection: result.hasSelfIntersection,
    wallThicknessP01Mm: text(result.wallThicknessP01Mm),
    wallLocalMinMm: text(result.wallLocalMinMm),
    minFeatureMm: text(result.minFeatureMm),
    hasEnclosedCavity: result.hasEnclosedCavity,
    measurementStatus: result.measurementStatus,
  };
}
