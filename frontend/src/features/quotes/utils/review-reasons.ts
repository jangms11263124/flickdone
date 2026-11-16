import type { QuoteEstimateItem } from '../api/quotes-api';
import { dfmRuleName } from './quote-sheet';

/** 품목 사유인데 제작 검사로 이유를 알 수 없을 때 (수량 · 금액 · 벽 두께 판정 불확실 등은 서버 사유 코드가 필요하다) */
export const ITEM_REVIEW_FALLBACK = '제작 조건 확인';

/**
 * 검토 대상 품목의 제작 검사(DFM)에서 고객에게 보일 운영자 확인 사유 (4차 QA 3번, S15P31D110-423).
 * - 제작 어려움(FAIL) 규칙은 고객 이름 + ' 확인' ('파일 형상 확인', '최소 벽 두께 확인')
 * - 판정이 없으면(자동 검사를 끝내지 못함) '파일 분석 확인'
 * 같은 이름은 한 번만, 규칙이 나온 순서대로. 아무것도 없으면 빈 배열이고 화면은 ITEM_REVIEW_FALLBACK을 쓴다
 */
export function itemReviewReasons(
  items: readonly Pick<QuoteEstimateItem, 'itemNo' | 'dfm'>[],
  reviewItemNos: ReadonlySet<number>,
): string[] {
  const reasons = new Set<string>();
  for (const item of items) {
    if (!reviewItemNos.has(item.itemNo)) continue;
    const failed = item.dfm.checks.filter((check) => check.verdict === 'FAIL');
    for (const check of failed)
      reasons.add(`${dfmRuleName(check.ruleCode)} 확인`);
    if (failed.length === 0 && item.dfm.verdict === null)
      reasons.add('파일 분석 확인');
  }
  return [...reasons];
}
