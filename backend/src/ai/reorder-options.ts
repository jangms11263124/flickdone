import type { IntakeInput, Options } from './intake.types';

/** 주문 품목에 실제로 쓴 옵션 (다시 견적의 draft_options, ERD 6.10) */
export type OrderedOptions = {
  materialCode: string;
  quantity: number;
  finishCodes: string[];
  layerHeightMm: number;
};

/**
 * 다시 견적 품목의 작업 옵션: 원래 옵션 중 지금 정책에서 고를 수 있는 값만 남긴다.
 * `materials`는 활성 재질과 그 재질의 고를 수 있는 후공정(활성·필수 아님)·두께(기본 장비 지원)다.
 * 필수 후공정은 계산 때 서버가 넣으므로 빠진다. 재질을 못 쓰면 재질에 딸린 후공정·두께도 비운다
 */
export function reorderOptions(
  ordered: OrderedOptions,
  materials: IntakeInput['materials'],
): Options {
  const material = materials.find((m) => m.code === ordered.materialCode);
  if (!material)
    return {
      materialCode: null,
      quantity: ordered.quantity,
      finishCodes: [],
      layerHeightMm: null,
    };
  return {
    materialCode: material.code,
    quantity: ordered.quantity,
    finishCodes: ordered.finishCodes.filter((code) =>
      material.allowedFinishCodes.includes(code),
    ),
    layerHeightMm: material.layerHeightsMm.includes(ordered.layerHeightMm)
      ? ordered.layerHeightMm
      : null,
  };
}
