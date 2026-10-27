import type { DfmInput } from '../../src/dfm/evaluate-dfm';
import type {
  DfmMeasurements,
  MeasuredOrientation,
} from '../../src/dfm/dfm.schema';

export type FixtureBbox = { x: number; y: number; z: number };

export function sixOrientations(
  bbox?: FixtureBbox,
  overhangRatio = 0.1,
): MeasuredOrientation[] {
  const { x, y, z } = bbox ?? { x: 40, y: 20, z: 30 };
  return [
    { code: 'ORIGINAL', bboxMm: { x, y, z }, overhangRatio },
    { code: 'ROT_X_180', bboxMm: { x, y, z }, overhangRatio },
    { code: 'ROT_X_90', bboxMm: { x, y: z, z: y }, overhangRatio },
    { code: 'ROT_X_270', bboxMm: { x, y: z, z: y }, overhangRatio },
    { code: 'ROT_Y_90', bboxMm: { x: z, y, z: x }, overhangRatio },
    { code: 'ROT_Y_270', bboxMm: { x: z, y, z: x }, overhangRatio },
  ];
}

/** 독립적으로 완전한 정상 측정을 가정한 테스트 입력. 실제 STL 측정 결과가 아니다. */
export function dfmAnalysis(
  bbox?: FixtureBbox,
  overhangRatio = 0.1,
): DfmMeasurements {
  const dimensions = bbox ?? { x: 40, y: 20, z: 30 };
  return {
    measuredTarget: 'ORIGINAL',
    repairStatus: 'NOT_NEEDED',
    outputStorageKey: null,
    bboxMm: dimensions,
    orientations: sixOrientations(dimensions, overhangRatio),
    volumeMm3: 1000,
    surfaceAreaMm2: 600,
    overhangRatio,
    isWatertight: true,
    isManifold: true,
    hasSelfIntersection: false,
    wallThicknessP01Mm: 1.2,
    minFeatureMm: 1,
    hasEnclosedCavity: false,
  };
}

export function dfmInput(
  analysis: DfmMeasurements | null = dfmAnalysis(),
): DfmInput {
  return {
    itemNo: 1,
    materialCode: 'STD_GREY',
    source: {
      fileId: 'file-1',
      quoteItemId: 'item-1',
      quoteRevisionId: null,
      meshAnalysisId: 'analysis-1',
      analysisKey: 'immutable-analysis-key',
      analyzerVersion: '0.1.0',
      settingsHash: 'settings-1',
      unit: 'MM',
    },
    analysis,
  };
}
