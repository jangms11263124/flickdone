import { formatKstDeadline } from '@/lib/format-date';
import type { DfmCheck, ItemDfm, QuoteSheet } from '../api/quote-sheet-api';
import type { CreateQuoteRequest } from '../api/quotes-api';
import { DFM_FAIL_UNLISTED } from './quote-sheet';

const VERDICT_ORDER: Record<DfmCheck['verdict'], number> = {
  FAIL: 0,
  WARN: 1,
  PASS: 2,
};

export type ReviewDfm = {
  /** 펼쳐 보일 규칙: 제작 어려움 먼저, 그다음 경고. 같은 판정끼리는 응답 순서 그대로 */
  issues: DfmCheck[];
  /** 펼칠 것과 따로 줄에 바로 보일 한 줄. 없으면 null */
  note: string | null;
};

/**
 * 06 검토 대상 품목에 보일 DFM 이유 (docs/ui-rules.md 5.12).
 * - 걸린 규칙(제작 어려움 · 경고)은 '검토 이유 보기'로 펼친다. 통과한 규칙은 보이지 않는다
 * - 판정이 없고(자동 검사를 끝내지 못함) 걸린 규칙도 없으면 '자동으로 검사하지 못했어요.'
 * - 판정이 제작 어려움인데 제작 어려움 규칙이 없으면 '제작이 어려운 부분이 있어요.'
 */
export function reviewDfm(dfm: ItemDfm): ReviewDfm {
  // filter가 새 배열을 만들어 sort가 응답을 바꾸지 않는다. sort는 안정 정렬이라 같은 판정은 응답 순서(규칙 코드 순)
  const issues = dfm.checks
    .filter((check) => check.verdict !== 'PASS')
    .sort((a, b) => VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict]);
  let note: string | null = null;
  if (dfm.verdict === null && issues.length === 0)
    note = '자동으로 검사하지 못했어요.';
  if (
    dfm.verdict === 'FAIL' &&
    !issues.some((check) => check.verdict === 'FAIL')
  )
    note = DFM_FAIL_UNLISTED;
  return { issues, note };
}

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

/** 예상 회신 시점 '10월 21일 (수) 18:00까지'. 응답에 없으면 null */
export function expectedReplyText(review: QuoteSheet['review']) {
  const at = review?.expectedReplyAt;
  return at ? `${formatKstDeadline(at)}까지` : null;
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
