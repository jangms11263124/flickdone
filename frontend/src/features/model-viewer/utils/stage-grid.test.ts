import { describe, expect, it } from 'vitest';
import { stageGrid } from './stage-grid';

describe('stageGrid', () => {
  it('치수를 모르면 눈금을 깔지 않는다', () => {
    expect(stageGrid(null)).toBeNull();
    expect(stageGrid(undefined)).toBeNull();
    expect(stageGrid({ x: 0, y: 0, z: 0 })).toBeNull();
    expect(stageGrid({ x: Number.NaN, y: 10, z: 10 })).toBeNull();
    expect(stageGrid({ x: -1, y: 10, z: 10 })).toBeNull();
  });

  it('보통 크기는 10mm 칸, 바닥은 가장 긴 변의 1.5배를 칸 단위로 올린다', () => {
    expect(stageGrid({ x: 40, y: 40, z: 20 })).toEqual({
      cellMm: 10,
      extentMm: 60,
      longestMm: 40,
    });
  });

  it('모델이 한 칸보다 작아도 바닥은 두 칸 깐다 (inch 파일을 mm로 고른 경우)', () => {
    expect(stageGrid({ x: 1.6, y: 1.6, z: 0.8 })).toEqual({
      cellMm: 10,
      extentMm: 20,
      longestMm: 1.6,
    });
  });

  it('한 변에 10mm 칸이 40개를 넘으면 100mm 칸으로 키운다', () => {
    // 266mm × 1.5 = 399 → 400mm, 10mm 칸 40개라 그대로
    expect(stageGrid({ x: 266, y: 100, z: 100 })?.cellMm).toBe(10);
    // 300mm × 1.5 = 450 → 10mm 칸 45개라 100mm 칸 5개
    expect(stageGrid({ x: 300, y: 100, z: 100 })).toEqual({
      cellMm: 100,
      extentMm: 500,
      longestMm: 300,
    });
  });
});
