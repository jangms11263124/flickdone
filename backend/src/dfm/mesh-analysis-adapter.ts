import type { meshAnalyses } from '../db/schema';
import type { PolicySnapshot } from '../policy/policy.schema';
import { orientationCodeSchema } from './dfm.schema';
import { evaluateDfm, type DfmInput } from './evaluate-dfm';
import type { DfmEvaluationOptions } from './measurement-status.schema';

type Row = typeof meshAnalyses.$inferSelect;
export type DfmAnalysisRecord = Pick<
  Row,
  | 'id'
  | 'analysisKey'
  | 'analyzerVersion'
  | 'settingsHash'
  | 'unit'
  | 'measuredTarget'
  | 'repairStatus'
  | 'outputStorageKey'
  | 'bboxXMm'
  | 'bboxYMm'
  | 'bboxZMm'
  | 'orientations'
  | 'volumeMm3'
  | 'surfaceAreaMm2'
  | 'overhangRatio'
  | 'isWatertight'
  | 'isManifold'
  | 'hasSelfIntersection'
  | 'wallThicknessP01Mm'
  | 'wallLocalMinMm' // 빠뜨리면 v2 PROBED가 모두 미완료가 되므로 필수
  | 'minFeatureMm'
  | 'hasEnclosedCavity'
> &
  Partial<Pick<Row, 'measurementStatus' | 'pinSplit'>>;
export type DfmItemContext = Pick<DfmInput, 'itemNo' | 'materialCode'> & {
  fileId: string;
  quoteItemId: string;
  quoteRevisionId: string | null;
};

/** 소유·작업 관계를 확인한 DB 행을 소비한다. numeric 문자열을 먼저 Number로 바꾸지 않는다. */
export function evaluateMeshAnalysis(
  policy: PolicySnapshot,
  item: DfmItemContext,
  row: DfmAnalysisRecord | null,
  options?: DfmEvaluationOptions,
) {
  const { itemNo, materialCode, fileId, quoteItemId, quoteRevisionId } = item;
  const result = evaluateDfm(
    policy,
    {
      itemNo,
      materialCode,
      source: row
        ? {
            fileId,
            quoteItemId,
            quoteRevisionId,
            meshAnalysisId: row.id,
            analysisKey: row.analysisKey,
            analyzerVersion: row.analyzerVersion,
            settingsHash: row.settingsHash,
            unit: row.unit,
          }
        : null,
      analysis: row
        ? {
            measuredTarget: row.measuredTarget,
            repairStatus: row.repairStatus,
            outputStorageKey: row.outputStorageKey,
            bboxMm:
              row.bboxXMm !== null &&
              row.bboxYMm !== null &&
              row.bboxZMm !== null
                ? { x: row.bboxXMm, y: row.bboxYMm, z: row.bboxZMm }
                : null,
            orientations:
              row.orientations?.map((o) => ({
                ...o,
                code: orientationCodeSchema.parse(o.code),
              })) ?? null,
            volumeMm3: row.volumeMm3,
            surfaceAreaMm2: row.surfaceAreaMm2,
            overhangRatio: row.overhangRatio,
            isWatertight: row.isWatertight,
            isManifold: row.isManifold,
            hasSelfIntersection: row.hasSelfIntersection,
            wallThicknessP01Mm: row.wallThicknessP01Mm,
            wallLocalMinMm: row.wallLocalMinMm,
            minFeatureMm: row.minFeatureMm,
            measurementStatus: row.measurementStatus,
            pinSplit: row.pinSplit,
            hasEnclosedCavity: row.hasEnclosedCavity,
          }
        : null,
    },
    options,
  );
  return { ...result, context: { fileId, quoteItemId, quoteRevisionId } };
}
