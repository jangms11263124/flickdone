import type { QuoteSheetItem } from '../api/quote-sheet-api';
import { SHIPPING_CONSENT_MESSAGE } from './order-shipping';
import { customerMeasureText, dfmRuleName, itemTitle } from './quote-sheet';

export type OrderWarning = {
  /** 체크 상태를 담는 키 '품목 번호:규칙 순서' */
  key: string;
  rule: string;
  /** '측정 0.5 mm · 기준 0.6 mm'. 없으면 null */
  measure: string | null;
  explanation: string;
};

export type WarnedItem = {
  itemNo: number;
  title: string;
  warnings: OrderWarning[];
};

/**
 * 주문할 때 동의가 필요한 DFM 항목(ackRequired). 동의 대상이 있는 품목은 warned, 없는 품목은 clean에 제목만 둔다.
 * 확인하면 서버가 품목마다 동의한 규칙을 기록하고, 그 경고 때문에 실패한 재제작은 고객 귀책이 된다 (docs/erd.md 6.6 재제작)
 */
export function orderWarnings(items: readonly QuoteSheetItem[]) {
  const warned: WarnedItem[] = [];
  const clean: string[] = [];
  for (const item of items) {
    const warnings = item.dfm.checks.flatMap((check, index) =>
      check.ackRequired
        ? [
            {
              key: `${item.itemNo}:${index}`,
              rule: dfmRuleName(check.ruleCode),
              measure: customerMeasureText(check),
              explanation: check.explanation,
            },
          ]
        : [],
    );
    if (warnings.length > 0) {
      warned.push({ itemNo: item.itemNo, title: itemTitle(item), warnings });
    } else {
      clean.push(itemTitle(item));
    }
  }
  return { warned, clean };
}

/** 주문 확정을 아직 누를 수 없는 이유. 누를 수 있으면 null. 받는 분 · 배송지 칸은 누를 때 검사한다 */
export function confirmBlockedNote({
  remaining,
  agreed,
  shippingAgreed,
}: {
  /** 아직 체크하지 않은 경고 수 */
  remaining: number;
  agreed: boolean;
  /** 배송 정보 수집 · 이용 동의 (배송지를 보내면 필수, docs/api.md 7장 POST /orders) */
  shippingAgreed: boolean;
}) {
  if (remaining > 0) {
    return `경고 ${remaining}개를 더 확인하면 주문을 확정할 수 있어요.`;
  }
  if (!agreed) return '주문 내용을 확인했다고 체크해주세요.';
  if (!shippingAgreed) return SHIPPING_CONSENT_MESSAGE;
  return null;
}
