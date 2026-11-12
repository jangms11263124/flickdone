import { formatQuantity } from '@/lib/format';
import type { CatalogNames, QuoteSheetItem } from '../api/quote-sheet-api';
import { finishLabels, UNKNOWN_MATERIAL_LABEL } from './catalog-label';
import { precisionLabel } from './item-options';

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
      // 고르는 칸과 같은 말. 기본 두께 숫자는 고객에게 보이지 않는다 (docs/ui-rules.md 8장, S15P31D110-389)
      value: precisionLabel(options.layerHeightMm) ?? '기본 출력',
    },
  ];
}
