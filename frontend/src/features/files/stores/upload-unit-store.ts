import { create } from 'zustand';
import { useEffect } from 'react';
import type { LengthUnit } from '../utils/model-file';

/**
 * 올릴 파일의 길이 단위 (docs/screens.md 5장 36번). 파일 단위는 올린 뒤 바꿀 수 없어 올리기 전에 고른다.
 * 첫 방문은 mm, 이후에는 이 브라우저에서 마지막으로 고른 단위를 쓴다.
 */
export const useUploadUnitStore = create<{ unit: LengthUnit }>(() => ({
  unit: 'MM',
}));

export function setUploadUnit(unit: LengthUnit) {
  useUploadUnitStore.setState({ unit });
  try {
    localStorage.setItem('flickdone-upload-unit', unit);
  } catch {
    // 저장소가 차단되어도 현재 화면의 선택은 유지한다.
  }
}

/** 지금 고른 올릴 파일 단위 */
export function useUploadUnit() {
  useEffect(() => {
    try {
      const saved = localStorage.getItem('flickdone-upload-unit');
      if (saved === 'MM' || saved === 'INCH') {
        useUploadUnitStore.setState({ unit: saved });
      }
    } catch {
      // 저장소가 차단되면 메모리에 있는 단위를 쓴다.
    }
  }, []);
  return useUploadUnitStore((state) => state.unit);
}
