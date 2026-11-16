import type { exhibits } from '../db/schema';

export type Exhibit = typeof exhibits.$inferSelect;

/** 공개 작품의 제작·가격 조회에 함께 쓰는 기준 */
export function orderable(row: Exhibit): boolean {
  return (
    row.hiddenAt === null &&
    row.modelKey !== null &&
    row.defaultMaterialCode !== null &&
    row.rightsConfirmedAt !== null
  );
}

export function quoteDefaults(row: Exhibit) {
  if (row.defaultMaterialCode === null) return null;
  return {
    materialCode: row.defaultMaterialCode,
    finishCodes: row.defaultFinishCodes,
    layerHeightMm:
      row.defaultLayerHeightMm === null
        ? null
        : Number(row.defaultLayerHeightMm),
  };
}
