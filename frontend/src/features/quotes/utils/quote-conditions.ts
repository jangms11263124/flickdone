import { formatQuantity } from '@/lib/format';
import type { CatalogNames, QuoteSheetItem } from '../api/quote-sheet-api';
import { finishLabels, UNKNOWN_MATERIAL_LABEL } from './catalog-label';

export function quoteConditionRows(
  options: QuoteSheetItem['options'],
  names: CatalogNames | null,
) {
  const finishes = finishLabels(
    options.finishCodes
      .filter((code) => !names?.finishes.get(code)?.required)
      .map((code) => names?.finishes.get(code)?.name),
  );
  return [
    {
      label: '재질',
      value: options.materialCode
        ? (names?.materials.get(options.materialCode) ?? UNKNOWN_MATERIAL_LABEL)
        : '미정',
    },
    {
      label: '수량',
      value:
        options.quantity === null ? '미정' : formatQuantity(options.quantity),
    },
    { label: '후처리', value: finishes.join(' · ') || '기본 후처리' },
    {
      label: '출력 정밀도',
      value:
        options.layerHeightMm === null
          ? '기본 출력'
          : `${options.layerHeightMm}mm 적층`,
    },
  ];
}
