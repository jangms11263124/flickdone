import type { QuoteEstimateItem } from '../api/quotes-api';
import { dfmRuleName } from './quote-sheet';

/** 품목 사유인데 제작 검사로 이유를 알 수 없을 때(그 품목 몫으로 하나) (수량 · 금액 · 벽 두께 판정 불확실 등은 서버 사유 코드가 필요하다) */
export const ITEM_REVIEW_FALLBACK = '제작 조건 확인';

/**
 * 제작 어려움(FAIL) 규칙을 고객이 바로 알아듣는 문장으로 (검사 이름 대신 무엇이 문제인지).
 * 메시 오류는 구멍 · 겹친 면 · 잘못 이어진 면을 모두 포함해 '고칠 곳'으로 넓게 말한다
 */
const FAIL_TAGS: Record<string, string> = {
  BUILD_VOLUME: '출력하기엔 너무 커요',
  MESH_ERROR: '파일에 고칠 곳이 있어요',
  MIN_WALL: '너무 얇은 부분이 있어요',
  MIN_FEATURE: '너무 가는 부분이 있어요',
  OVERHANG: '아래로 기울어진 면이 많아요',
  ENCLOSED_CAVITY: '속이 막힌 빈 공간이 있어요',
};

/** 판정이 없을 때(자동 검사를 끝내지 못함) */
export const ANALYSIS_UNFINISHED_TAG = '파일을 자동으로 검사하지 못했어요';

/**
 * 검토 대상 품목의 제작 검사(DFM)에서 고객에게 보일 운영자 확인 사유 (4차 QA 3번, S15P31D110-423).
 * - 제작 어려움(FAIL) 규칙은 무엇이 문제인지 문장으로 ('파일에 고칠 곳이 있어요', '너무 얇은 부분이 있어요')
 * - 재질을 골랐고 분석도 끝났는데 판정이 없으면 '파일을 자동으로 검사하지 못했어요'.
 *   재질이 없거나 분석 중이면 서버가 판정을 보내지 않으므로 이 경우가 아니다 (!421 리뷰 P3)
 * - 그 밖의 품목(수량 · 금액 · 재질 · 벽 두께 판정 불확실 등)은 그 품목 몫으로 ITEM_REVIEW_FALLBACK을 둔다 (!421 리뷰 P4)
 * 같은 문구는 한 번만, 품목 · 규칙이 나온 순서대로. 검토 대상 품목이 있으면 늘 하나 이상이다
 */
export function itemReviewReasons(
  items: readonly Pick<
    QuoteEstimateItem,
    'itemNo' | 'dfm' | 'options' | 'analysis'
  >[],
  reviewItemNos: ReadonlySet<number>,
): string[] {
  const reasons = new Set<string>();
  for (const item of items) {
    if (!reviewItemNos.has(item.itemNo)) continue;
    const own = item.dfm.checks
      .filter((check) => check.verdict === 'FAIL')
      .map(
        (check) =>
          FAIL_TAGS[check.ruleCode] ?? `${dfmRuleName(check.ruleCode)} 확인`,
      );
    if (own.length === 0 && analysisUnfinished(item))
      own.push(ANALYSIS_UNFINISHED_TAG);
    for (const reason of own.length > 0 ? own : [ITEM_REVIEW_FALLBACK])
      reasons.add(reason);
  }
  return [...reasons];
}

/** 재질을 골랐고 분석이 끝났는데(대기 · 진행 중이 아님) 판정이 없다 = 자동 검사를 끝내지 못했다 */
function analysisUnfinished(
  item: Pick<QuoteEstimateItem, 'dfm' | 'options' | 'analysis'>,
) {
  const status = item.analysis.status;
  return (
    item.dfm.verdict === null &&
    item.options.materialCode !== null &&
    status !== 'QUEUED' &&
    status !== 'RUNNING'
  );
}
