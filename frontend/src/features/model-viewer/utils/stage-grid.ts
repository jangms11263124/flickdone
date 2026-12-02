import type { ModelDimensionsMm } from '../types';

/** 3D 미리보기 바닥 눈금. 길이는 모두 실제 mm다 */
export type StageGrid = {
  /** 눈금 한 칸 (10mm, 큰 모델은 100mm) */
  cellMm: number;
  /** 바닥 한 변의 길이. 칸 크기의 배수다 */
  extentMm: number;
  /** 모델의 가장 긴 변. 미리보기는 이 길이를 3으로 맞춰 그리므로(parse-model) 바닥도 같은 비율로 줄인다 */
  longestMm: number;
};

const SMALL_CELL_MM = 10;
const LARGE_CELL_MM = 100;
/** 한 변에 칸이 이보다 많으면 선이 빽빽해 칸을 100mm로 키운다 (docs/ui-rules.md 3.13) */
const MAX_CELLS = 40;
/** 바닥은 모델의 가장 긴 변보다 이만큼 넓게 깔아 모델 둘레에 여유를 둔다 */
const MARGIN = 1.5;
/** 모델이 한 칸보다 작아도(단위를 잘못 고른 inch 파일 등) 칸이 보이게 바닥은 적어도 이만큼 깐다 */
const MIN_CELLS = 2;

function extentFor(longestMm: number, cellMm: number) {
  return Math.max(
    MIN_CELLS * cellMm,
    Math.ceil((longestMm * MARGIN) / cellMm) * cellMm,
  );
}

/**
 * 서버가 잰 치수(`analysis.bboxMm`)로 바닥 눈금을 정한다.
 * 치수를 모르거나 0이면 짐작한 눈금을 깔지 않고 null을 돌려준다 (docs/ui-rules.md 3.13)
 */
export function stageGrid(
  sizeMm: ModelDimensionsMm | null | undefined,
): StageGrid | null {
  if (!sizeMm) return null;
  const axes = [sizeMm.x, sizeMm.y, sizeMm.z];
  if (!axes.every((axis) => Number.isFinite(axis) && axis >= 0)) return null;
  const longestMm = Math.max(...axes);
  if (longestMm <= 0) return null;
  const small = extentFor(longestMm, SMALL_CELL_MM);
  if (small / SMALL_CELL_MM <= MAX_CELLS) {
    return { cellMm: SMALL_CELL_MM, extentMm: small, longestMm };
  }
  return {
    cellMm: LARGE_CELL_MM,
    extentMm: extentFor(longestMm, LARGE_CELL_MM),
    longestMm,
  };
}
