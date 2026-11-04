import type {
  DraftQuoteItem,
  QuoteEstimate,
  QuoteEstimateItem,
} from '../api/quotes-api';
import type { EstimatePreviewState } from '../hooks/use-estimate-preview';
import type { ItemReadiness } from './item-readiness';

/** 품목 금액을 정하는 조건. 같으면 다른 파일 · 희망 수령일이 바뀌어도 그 품목 금액은 같다 */
export function itemSignature(item: DraftQuoteItem) {
  return JSON.stringify([item.itemNo, item.file.fileId, item.options]);
}

export type EstimatePrice = NonNullable<QuoteEstimateItem['price']>;

/** 서버가 아직 분석 중이라 계산하지 않은 품목 (price=null, docs/api.md 5장 estimate) */
export function isServerAnalyzing(item: QuoteEstimateItem) {
  return (
    item.analysis.status === 'QUEUED' || item.analysis.status === 'RUNNING'
  );
}

/** 조건 칸 아래 '이 파일 예상 금액' */
export type ItemEstimateView =
  | {
      kind: 'price';
      price: EstimatePrice;
      quantity: number | null;
      /** 조건이 바뀌어 다시 계산하는 중. 앞 금액을 흐리게 둔다 */
      updating: boolean;
    }
  /** 분석이 끝났는데 금액을 정하지 못한 품목(price=null): 운영자가 정한다. 0원으로 보이지 않는다 */
  | { kind: 'undecided' }
  | { kind: 'text'; text: string };

/** 고객이 할 일 · 기다릴 일이 있어 계산할 수 없는 품목 (서버도 price=null로 준다) */
const WAITING: Partial<Record<ItemReadiness, string>> = {
  replace: '파일을 바꾸면 계산해요',
  needsMaterial: '재질을 고르면 계산해요',
  needsQuantity: '수량을 정하면 계산해요',
  analyzing: '분석 중',
};

/**
 * 고른 파일의 예상 금액. 미리보기는 견적서 전체를 한 번에 계산하고, 분석 중 · 재질 · 수량이 빈 품목은 빼고 계산한다(docs/api.md 5장 estimate).
 * 바꿔야 할 파일이 있으면 견적서 전체가 계산되지 않아 부를 수 없다. 그래도 조건이 그대로인 품목은 앞서 받은 금액을 그대로 보인다
 */
export function itemEstimateView(
  state: EstimatePreviewState,
  item: DraftQuoteItem,
  readiness: ItemReadiness,
): ItemEstimateView {
  const waiting = WAITING[readiness];
  if (waiting) return { kind: 'text', text: waiting };
  if (state.analyzingItemNos.has(item.itemNo)) {
    return { kind: 'text', text: '분석 중' };
  }
  const line = state.result?.estimate.items.find(
    (i) => i.itemNo === item.itemNo,
  );
  const same =
    state.result?.signatures.get(item.itemNo) === itemSignature(item);
  if (line && same) {
    return line.price
      ? {
          kind: 'price',
          price: line.price,
          quantity: line.options.quantity,
          updating: false,
        }
      : { kind: 'undecided' };
  }
  if (state.failed) return { kind: 'text', text: '계산하지 못했어요' };
  if (state.pending) {
    return line?.price
      ? {
          kind: 'price',
          price: line.price,
          quantity: line.options.quantity,
          updating: true,
        }
      : { kind: 'text', text: '계산하는 중' };
  }
  return { kind: 'text', text: '다른 파일을 바꾸면 계산해요' };
}

/** 아래 바 '예상 금액 합계'. null이면 보이지 않는다(부르지 않았거나 금액이 있는 파일이 없음) */
export type TotalEstimateView =
  | {
      kind: 'total';
      summary: QuoteEstimate['summary'];
      /** 금액을 정하지 못해 합계에서 빠진 품목 수 */
      undecided: number;
      /**
       * 금액 자세히: 파일별 금액(공급가). 정하지 못한 파일은 null.
       * change는 05-2 조건 바꾸기에서 지금 견적서보다 바뀐 금액(모르거나 그대로면 없음)
       */
      lines: {
        itemNo: number;
        name: string;
        lineTotal: number | null;
        change?: number | null;
      }[];
      updating: boolean;
    }
  | { kind: 'text'; text: string }
  | { kind: 'failed' }
  | null;

/**
 * 금액을 정하지 못한 품목(분석 중 · 재질 · 수량이 빔 · 운영자가 정함)은 빼고 합한다(summary.partial).
 * 금액이 있는 품목이 하나도 없으면 0원 합계 대신 감춘다. 품목마다의 까닭은 조건 칸 아래와 준비 상태 줄이 알린다
 */
export function totalEstimateView(
  state: EstimatePreviewState,
): TotalEstimateView {
  const estimate = state.result?.estimate;
  const total = (updating: boolean): TotalEstimateView => {
    if (!estimate) return { kind: 'text', text: '계산하는 중' };
    if (estimate.items.every((i) => i.price === null)) return null;
    return {
      kind: 'total',
      summary: estimate.summary,
      undecided: estimate.items.filter((i) => i.price === null).length,
      lines: estimate.items.map((i) => ({
        itemNo: i.itemNo,
        name: i.file.name ?? '이름 없는 파일',
        lineTotal: i.price?.lineTotal ?? null,
      })),
      updating,
    };
  };
  if (state.known) return total(false);
  if (state.failed) return { kind: 'failed' };
  if (state.pending) return total(true);
  return null;
}
