import { HttpStatus } from '@nestjs/common';
import { ApiError } from '../common/api-error';
import { unitConversionRequired } from '../orders/production-file';
import type { QuoteItem } from '../quotes/quote-analysis';
import type { CalculationItem, ManualPrice } from '../quotes/quote-calculation';
import type { AdjustInput } from './review-task.schema';

/** 운영자 조정의 품목별 규칙 (docs/erd.md 4.15). DB를 읽지 않는 순수 함수 */
type AdjustItem = AdjustInput['items'][number];

const invalid = (message: string, itemNo?: number) =>
  new ApiError(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_FAILED',
    message,
    itemNo === undefined ? undefined : { itemNo },
  );

/**
 * 지금 품목에 운영자 옵션을 덮어쓴다. 옵션을 정하면 요청 원문은 해소된 것으로 지운다 (옵션 변경 4.16과 같음).
 * 요청 원문이 남은 품목을 옵션 없이 두면 원문을 말없이 버리게 되므로 400
 */
export function adjustedItems(
  items: readonly QuoteItem[],
  adjust: readonly AdjustItem[],
): QuoteItem[] {
  const numbers = adjust.map((a) => a.itemNo);
  if (
    new Set(numbers).size !== numbers.length ||
    numbers.some((n) => !items.some((i) => i.itemNo === n))
  )
    throw invalid('이 견적의 품목을 중복 없이 지정해 주세요');
  return items.map((item) => {
    const options = adjust.find((a) => a.itemNo === item.itemNo)?.options;
    if (options)
      return {
        ...item,
        ...options,
        layerHeightMm: options.layerHeightMm?.toString() ?? null,
        requestedMaterialText: null,
        requestedFinishText: null,
      };
    if (item.requestedMaterialText?.trim() || item.requestedFinishText?.trim())
      throw invalid('요청 원문이 있는 품목은 옵션을 정해 주세요', item.itemNo);
    return item;
  });
}

/**
 * 품목별 수동 단가. 계산한 품목의 납기·방향은 엔진이 정하고(가격·출력과 어긋나지 않게),
 * 계산하지 못한 품목은 옵션·단가·납기·방향이 모두 있어야 한다.
 * INCH 파일은 출력 파일을 정하는 결과(계산에 쓴 결과, 없으면 수리 실패 결과 — ERD 4.10)에 mm 파일이 있어야 한다
 */
export function manualPrices(
  entries: readonly CalculationItem[],
  adjust: readonly AdjustItem[],
): ManualPrice[] {
  return entries.flatMap(({ item, file, analysis, analysisComplete }) => {
    const a = adjust.find((x) => x.itemNo === item.itemNo);
    if (analysisComplete) {
      if (a?.leadTimeBusinessDays !== undefined || a?.orientation !== undefined)
        throw invalid(
          '계산한 품목의 납기·출력 방향은 엔진이 정합니다',
          item.itemNo,
        );
    } else if (
      !a?.options ||
      a.unitPrice === undefined ||
      a.leadTimeBusinessDays === undefined ||
      a.orientation === undefined
    )
      throw invalid(
        '계산하지 못한 품목은 옵션·단가·납기·출력 방향을 모두 정해 주세요',
        item.itemNo,
      );
    const output =
      analysisComplete || analysis?.repairStatus === 'FAILED' ? analysis : null;
    if (file.unit === 'INCH' && !output?.outputStorageKey)
      throw unitConversionRequired({ itemNo: item.itemNo });
    return a?.unitPrice === undefined
      ? []
      : [
          {
            itemNo: item.itemNo,
            unitPrice: a.unitPrice,
            leadTimeBusinessDays: a.leadTimeBusinessDays,
            orientation: a.orientation,
          },
        ];
  });
}
