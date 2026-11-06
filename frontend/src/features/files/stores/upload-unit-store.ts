import { create } from 'zustand';
import type { LengthUnit } from '../utils/model-file';

/**
 * 올릴 파일의 길이 단위 (docs/screens.md 5장 36번). 파일 단위는 올린 뒤 바꿀 수 없어 올리기 전에 고른다.
 * 첫 화면에서 고른 단위를 제작 조건 화면에서 파일을 더 올릴 때도 그대로 쓴다. 이 탭에서만 기억한다(새로고침하면 mm)
 */
export const useUploadUnitStore = create<{ unit: LengthUnit }>(() => ({
  unit: 'MM',
}));

export function setUploadUnit(unit: LengthUnit) {
  useUploadUnitStore.setState({ unit });
}

/** 지금 고른 올릴 파일 단위 */
export function useUploadUnit() {
  return useUploadUnitStore((state) => state.unit);
}
