import type { Material } from '../api/catalog-api';
import type {
  EstimateRequest,
  ItemOptionsPatch,
  QuoteEstimate,
  ReviseRequest,
} from '../api/quotes-api';
import type { QuoteSheet, QuoteSheetItem } from '../api/quote-sheet-api';
import { copyableOptions, fitToMaterial, sameOptions } from './item-options';
import type { ItemEstimateView, TotalEstimateView } from './live-estimate';

/** 대화상자에서 바꿔 보는 품목 조건. 견적서 품목 옵션과 같은 모양이다 */
export type ConditionOptions = QuoteSheetItem['options'];
/** 품목 번호 → 바꿔 본 조건. 적용하기 전까지 서버에 저장하지 않는다 */
export type ConditionDraft = ReadonlyMap<number, ConditionOptions>;

/** 바꾸기 전: 견적서 조건 그대로 */
export function initialDraft(quote: QuoteSheet): ConditionDraft {
  return new Map(quote.items.map((item) => [item.itemNo, item.options]));
}

/** 보낸 칸만 바꾼다 (값이 undefined인 칸은 그대로) */
function withPatch(
  options: ConditionOptions,
  patch: ItemOptionsPatch,
): ConditionOptions {
  return {
    ...options,
    ...(patch.materialCode !== undefined && {
      materialCode: patch.materialCode,
    }),
    ...(patch.quantity !== undefined && { quantity: patch.quantity }),
    ...(patch.finishCodes !== undefined && { finishCodes: patch.finishCodes }),
    ...(patch.layerHeightMm !== undefined && {
      layerHeightMm: patch.layerHeightMm,
    }),
  };
}

/** 한 품목의 조건을 바꾼다. 바꾼 뒤 재질에서 못 쓰는 후처리 · 적층 두께는 뺀다 (02 제작 조건과 같은 규칙) */
export function changeItem(
  draft: ConditionDraft,
  itemNo: number,
  patch: ItemOptionsPatch,
  materials: Material[],
): ConditionDraft {
  const options = draft.get(itemNo);
  if (!options) return draft;
  return new Map(draft).set(
    itemNo,
    withPatch(options, fitToMaterial(patch, options, materials)),
  );
}

/** 고른 품목의 조건을 모든 품목에 그대로 ('모든 품목에 적용', 02의 모든 파일에 같은 조건과 같다) */
export function applyToAll(
  draft: ConditionDraft,
  fromItemNo: number,
): ConditionDraft {
  const from = draft.get(fromItemNo);
  if (!from) return draft;
  const copied = copyableOptions(from);
  return new Map(
    Array.from(draft, ([itemNo, options]) => [
      itemNo,
      withPatch(options, copied),
    ]),
  );
}

/** 한 품목만 견적서 조건으로 되돌린다 ('이 품목 되돌리기'). 모두 되돌리려면 닫고 다시 연다 */
export function revertItem(
  draft: ConditionDraft,
  quote: QuoteSheet,
  itemNo: number,
): ConditionDraft {
  const original = quote.items.find((item) => item.itemNo === itemNo);
  if (!original || !draft.has(itemNo)) return draft;
  return new Map(draft).set(itemNo, original.options);
}

/** 견적서와 조건이 달라진 품목 번호. 후처리는 고른 순서와 상관없다 */
export function changedItemNos(
  quote: QuoteSheet,
  draft: ConditionDraft,
): ReadonlySet<number> {
  return new Set(
    quote.items
      .filter((item) => {
        const options = draft.get(item.itemNo);
        return options !== undefined && !sameOptions(item.options, options);
      })
      .map((item) => item.itemNo),
  );
}

/** 모든 품목이 이미 같은 조건인지 ('모든 품목에 적용'을 누를 필요가 없음) */
export function allSame(draft: ConditionDraft) {
  const [first, ...rest] = Array.from(draft.values());
  return first !== undefined && rest.every((o) => sameOptions(first, o));
}

/**
 * 희망 수령일을 바꿨을 때만 요청에 싣는다. 빼면 서버가 저장된 값을, null을 보내면 희망 수령일 없이 계산한다
 * (estimate · revisions 같은 규칙, docs/api.md 5장)
 */
function dueDatePatch(quote: QuoteSheet, dueDate: string | null) {
  return dueDate === quote.requestedDueDate
    ? {}
    : { requestedDueDate: dueDate };
}

/**
 * 미리보기(estimate)에 보낼 값: 바꾼 품목만 보낸다. 안 보낸 품목은 서버가 견적서 조건으로 계산한다(docs/api.md 5장 estimate).
 * 적층 두께는 null(기본 두께)도 그대로 보낸다. 재질 · 수량이 빈 품목(운영자가 금액을 정한 품목 등)은 보낼 수 없어 뺀다.
 * 희망 수령일은 바꿨을 때만 보낸다(빼면 서버가 저장된 값으로 계산한다)
 */
export function estimateBody(
  quote: QuoteSheet,
  draft: ConditionDraft,
  dueDate: string | null = quote.requestedDueDate,
): Required<Pick<EstimateRequest, 'items'>> &
  Pick<EstimateRequest, 'requestedDueDate'> {
  const changed = changedItemNos(quote, draft);
  return {
    ...dueDatePatch(quote, dueDate),
    items: quote.items.flatMap(({ itemNo }) => {
      const options = draft.get(itemNo);
      return changed.has(itemNo) && options?.materialCode && options.quantity
        ? [
            {
              itemNo,
              materialCode: options.materialCode,
              quantity: options.quantity,
              finishCodes: options.finishCodes,
              layerHeightMm: options.layerHeightMm,
            },
          ]
        : [];
    }),
  };
}

/**
 * 다음 차수 견적 받기(POST /revisions)에 보낼 값: 견적서의 **모든** 품목과 화면에 보이던 차수.
 * 목록에 없는 품목은 견적서에서 빠지므로 바꾸지 않은 품목도 지금 조건 그대로 넣는다. 적층 두께는 빼거나 null이면
 * 기본 두께가 되므로(저장된 두께를 이어받지 않음) 지금 값을 그대로 보낸다. 희망 수령일은 바꿨을 때만 보내고, 빼면 저장된 값으로 둔다.
 * 재질 · 수량이 빈 품목이 있으면 보낼 수 없어 null (docs/api.md 5장 revisions)
 */
export function revisionBody(
  quote: QuoteSheet,
  draft: ConditionDraft,
  dueDate: string | null = quote.requestedDueDate,
): Omit<ReviseRequest, 'acceptReview'> | null {
  const items: ReviseRequest['items'] = [];
  for (const { itemNo } of quote.items) {
    const options = draft.get(itemNo);
    if (!options?.materialCode || !options.quantity) return null;
    items.push({
      itemNo,
      materialCode: options.materialCode,
      quantity: options.quantity,
      finishCodes: options.finishCodes,
      layerHeightMm: options.layerHeightMm,
    });
  }
  return {
    baseRevisionNo: quote.revisionNo,
    ...dueDatePatch(quote, dueDate),
    items,
  };
}

/** 대화상자 금액 계산 상태 (useConditionEstimate) */
export type ConditionEstimate = {
  /** 마지막으로 받은 미리보기. 지금 조건의 결과가 아닐 수 있다(current로 구분) */
  estimate: QuoteEstimate | null;
  /** estimate가 지금 조건의 결과인지 */
  current: boolean;
  /** 지금 조건을 계산하려고 기다리거나 요청하는 중 */
  pending: boolean;
  /** 지금 조건을 계산하지 못했다 */
  failed: boolean;
};

/**
 * 보일 금액의 출처: 바꾸기 전에는 견적서, 바꾸면 미리보기.
 * 적용하면 바꾸지 않은 품목도 지금 단가 정책으로 다시 계산하므로(docs/api.md 5장 revisions) 바꾼 뒤에는 모든 품목을 미리보기 금액으로 보인다.
 * 다시 계산하는 동안은 앞 미리보기(처음이면 견적서) 금액을 흐리게 둔다. 계산하지 못했으면 null
 */
function shownSource(
  state: ConditionEstimate,
  quote: QuoteSheet,
  anyChanged: boolean,
) {
  if (!anyChanged) return { from: quote, updating: false };
  if (state.failed) return null;
  // 바꾼 품목이 미리보기에 보낼 수 없는 것뿐이면(재질 · 수량이 빔) 부르지 않으니 계산하는 중으로 두지 않는다
  return { from: state.estimate ?? quote, updating: state.pending };
}

/** 대화상자 '이 품목 금액' */
export function itemPriceView(
  state: ConditionEstimate,
  quote: QuoteSheet,
  itemNo: number,
  anyChanged: boolean,
): ItemEstimateView {
  const source = shownSource(state, quote, anyChanged);
  if (!source) return { kind: 'text', text: '계산하지 못했어요' };
  const line = source.from.items.find((i) => i.itemNo === itemNo);
  if (!line) return { kind: 'text', text: '계산하는 중' };
  return line.price
    ? {
        kind: 'price',
        price: line.price,
        quantity: line.options.quantity,
        updating: source.updating,
      }
    : { kind: 'undecided' };
}

/** 대화상자 아래 줄 합계 · 금액 자세히 */
export function totalView(
  state: ConditionEstimate,
  quote: QuoteSheet,
  anyChanged: boolean,
): TotalEstimateView {
  const source = shownSource(state, quote, anyChanged);
  if (!source) return { kind: 'failed' };
  const { items, summary } = source.from;
  // 품목별 차이는 지금 조건의 계산을 받았을 때만 (자세히 안에만 보인다)
  const compared = anyChanged && state.current;
  return {
    kind: 'total',
    summary,
    undecided: items.filter((i) => i.price === null).length,
    lines: items.map((i) => {
      const lineTotal = i.price?.lineTotal ?? null;
      const before = quote.items.find((item) => item.itemNo === i.itemNo)?.price
        ?.lineTotal;
      return {
        itemNo: i.itemNo,
        name: i.file.name ?? '이름 없는 파일',
        lineTotal,
        change:
          compared && lineTotal !== null && before !== undefined
            ? lineTotal - before
            : null,
      };
    }),
    updating: source.updating,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 지금 견적서보다 예상 납기가 며칠 바뀌는지(달력 날짜 차이, 늦어지면 +). 화면에 보이는 납기 날짜와 같은 기준이다.
 * 다시 계산하는 중 · 그대로 · 금액을 정하지 못한 품목이 있어 납기를 확정하지 않을 때(partial)는 null
 */
export function dueChange(
  state: ConditionEstimate,
  quote: QuoteSheet,
  anyChanged: boolean,
): number | null {
  if (!anyChanged || !state.current || !state.estimate) return null;
  const before = quote.summary;
  const after = state.estimate.summary;
  if (before.partial || after.partial) return null;
  if (!before.expectedDueDate || !after.expectedDueDate) return null;
  const days = Math.round(
    (Date.parse(after.expectedDueDate) - Date.parse(before.expectedDueDate)) /
      DAY_MS,
  );
  return Number.isNaN(days) ? null : days;
}

/** 지금 견적서보다 합계(부가세 포함)가 얼마나 바뀌는지. 다시 계산하는 중이거나 그대로면 null */
export function totalChange(
  state: ConditionEstimate,
  quote: QuoteSheet,
  anyChanged: boolean,
): number | null {
  if (!anyChanged || !state.current || !state.estimate) return null;
  // 금액을 정하지 못한 품목을 빼고 더한 합계(partial)는 견적서 합계와 견줄 수 없다 (그 품목 금액만큼 내린 것처럼 보인다)
  if (state.estimate.summary.partial || quote.summary.partial) return null;
  return state.estimate.summary.totalWithVat - quote.summary.totalWithVat;
}
