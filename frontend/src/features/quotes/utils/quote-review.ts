import { formatKstDateTime } from '@/lib/format';
import type { QuoteSheet } from '../api/quote-sheet-api';
import type { CreateQuoteRequest } from '../api/quotes-api';

/**
 * 검토 대상 품목 번호 (review.reviewItemNos 중 이 견적에 있는 품목만).
 * 비어 있으면 견적 전체가 검토 대상이다. 품목 사유 없이 견적 단위 사유(금액 · 키워드 등)만 있으면 빈 배열로 온다 (docs/api.md 5장)
 */
export function reviewTargetNos(
  quote: Pick<QuoteSheet, 'items' | 'review'>,
): Set<number> {
  const nos = new Set(quote.review?.reviewItemNos);
  return new Set(
    quote.items.map((item) => item.itemNo).filter((itemNo) => nos.has(itemNo)),
  );
}

/** 예상 회신 시점 '2026-10-21 18:00까지'. 응답에 없으면 null */
export function expectedReplyText(review: QuoteSheet['review']) {
  const at = review?.expectedReplyAt;
  return at ? `${formatKstDateTime(at)}까지` : null;
}

/**
 * 반려된 견적의 파일로 새 DRAFT를 만들 본문 (POST /quotes, 06-2 같은 파일로 다시 받기).
 * withOptions면 재질 · 수량 · 후공정 · 레이어 두께도 옮긴다. 요청 글 · 사양서 · 희망 납기는 반려 사유일 수 있어 옮기지 않는다.
 * 원래 견적은 그대로 남는다 (docs/api.md 5장 "같은 파일로 새 견적을 받는다")
 */
export function requoteRequest(
  quote: Pick<QuoteSheet, 'items'>,
  withOptions: boolean,
): CreateQuoteRequest {
  return {
    items: quote.items.map(({ file, options }) =>
      withOptions
        ? {
            fileId: file.fileId,
            materialCode: options.materialCode,
            quantity: options.quantity,
            finishCodes: options.finishCodes,
            layerHeightMm: options.layerHeightMm,
          }
        : { fileId: file.fileId },
    ),
  };
}
