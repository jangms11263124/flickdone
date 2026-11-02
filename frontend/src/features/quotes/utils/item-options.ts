import type { Material } from '../api/catalog-api';
import type {
  DraftQuote,
  DraftQuoteItem,
  ItemOptionsPatch,
} from '../api/quotes-api';

/** 고정밀 적층 두께. 그 재질이 지원할 때만 고를 수 있다 (정의서 6.1). 비우면 기본 0.1mm */
export const HIGH_PRECISION_MM = 0.05;

type Options = DraftQuoteItem['options'];

/** 그 재질에서 쓸 수 있는 후처리 · 적층 두께만 남긴다 */
function usableOn(
  material: Material,
  finishCodes: string[],
  layerHeightMm: number | null,
) {
  return {
    finishCodes: finishCodes.filter((code) => material.finishes.includes(code)),
    layerHeightMm:
      layerHeightMm !== null && material.layerHeightsMm.includes(layerHeightMm)
        ? layerHeightMm
        : null,
  };
}

/** 재질을 바꿀 때 보낼 값: 새 재질에서 못 쓰는 후처리 · 적층 두께는 뺀다 */
export function patchForMaterial(
  material: Material,
  options: Options,
): ItemOptionsPatch {
  return {
    materialCode: material.code,
    ...usableOn(material, options.finishCodes, options.layerHeightMm),
  };
}

/**
 * 보낼 수정을 재질에 맞춘다: 수정 뒤 재질에서 못 쓰는 후처리 · 적층 두께는 뺀다 (patchForMaterial과 같은 규칙).
 * 보내지 않던 칸은 빠질 때만 넣는다. 재질을 모르면(목록에 없음 · 고르지 않음) 그대로 둔다
 */
export function fitToMaterial(
  patch: ItemOptionsPatch,
  options: Options,
  materials: Material[],
): ItemOptionsPatch {
  const code =
    patch.materialCode === undefined
      ? options.materialCode
      : patch.materialCode;
  const material = materials.find((m) => m.code === code);
  if (!material) return patch;
  const finishes = patch.finishCodes ?? options.finishCodes;
  const layer =
    patch.layerHeightMm === undefined
      ? options.layerHeightMm
      : patch.layerHeightMm;
  const usable = usableOn(material, finishes, layer);
  const fitted: ItemOptionsPatch = { ...patch };
  if (
    patch.finishCodes !== undefined ||
    usable.finishCodes.length !== finishes.length
  ) {
    fitted.finishCodes = usable.finishCodes;
  }
  if (usable.layerHeightMm !== layer) fitted.layerHeightMm = null;
  return fitted;
}

/** 다른 파일에 그대로 옮길 조건 ("모든 파일에 같은 조건") */
export function copyableOptions(options: Options): ItemOptionsPatch {
  return {
    materialCode: options.materialCode,
    quantity: options.quantity,
    finishCodes: options.finishCodes,
    layerHeightMm: options.layerHeightMm,
  };
}

/** 보낸 칸만 바꾼 품목 옵션 (저장 전에 화면에 먼저 보여 줄 때) */
export function applyOptionsPatch(
  quote: DraftQuote,
  itemNo: number,
  patch: ItemOptionsPatch,
): DraftQuote {
  const changed: Partial<Options> = {};
  if (patch.materialCode !== undefined)
    changed.materialCode = patch.materialCode;
  if (patch.quantity !== undefined) changed.quantity = patch.quantity;
  if (patch.finishCodes !== undefined) changed.finishCodes = patch.finishCodes;
  if (patch.layerHeightMm !== undefined) {
    changed.layerHeightMm = patch.layerHeightMm;
  }
  return replaceItem(quote, itemNo, (item) => ({
    ...item,
    options: { ...item.options, ...changed },
  }));
}

export function replaceItem(
  quote: DraftQuote,
  itemNo: number,
  update: (item: DraftQuoteItem) => DraftQuoteItem,
): DraftQuote {
  return {
    ...quote,
    items: quote.items.map((item) =>
      item.itemNo === itemNo ? update(item) : item,
    ),
  };
}
