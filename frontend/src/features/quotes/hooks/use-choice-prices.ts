'use client';

import { useEffect, useRef, useState } from 'react';
import { estimateQuote, type DraftQuoteItem } from '../api/quotes-api';

/** 금액을 알아볼 선택지 하나: 그 품목을 이 조건으로 만들면 */
export type ChoicePriceRequest = {
  itemNo: number;
  materialCode: string;
  quantity: number;
  finishCodes: string[];
  layerHeightMm: number | null;
};

/**
 * 받은 금액: 그 조건으로 만들 때의 견적 합계(부가세 포함, 서버의 summary.totalWithVat).
 * 고객 화면 금액은 부가세 포함으로 맞추는데, 품목별 부가세 포함 금액은 응답에 없어(합계에서 100원 단위로 반올림한 뒤 부가세를 붙인다)
 * 화면에서 곱하지 않고 견적 합계를 쓴다 (docs/ui-rules.md 3.15, S15P31D110-330).
 * partial이면 금액을 정하지 못한 다른 품목이 빠진 합계다(아래 바 '지금까지 예상 금액'과 같은 기준)
 */
export type ChoicePrice = { amount: number; partial: boolean };

/**
 * 견적 합계를 알아볼 때 함께 보낼 다른 품목. 합계 미리보기(use-estimate-preview)처럼 화면 조건 그대로 보내고,
 * 재질 · 수량이 빈 품목은 보낼 수 없어 뺀다(서버가 저장된 값으로 보고 금액 없이 둔다).
 * key는 다른 품목의 조건과 금액을 낼 수 있는지(분석이 끝났는지)다. 바뀌면 합계도 바뀌어 다시 부른다
 */
export type ChoicePriceContext = {
  others: readonly ChoicePriceRequest[];
  key: string;
};

/** 금액을 알아볼 호출 하나: 이 품목 조건 + 함께 보낼 다른 품목 */
export type ChoicePriceCall = {
  request: ChoicePriceRequest;
  context: ChoicePriceContext;
};

export function choicePriceContext(
  items: readonly DraftQuoteItem[],
  itemNo: number,
  ready: (itemNo: number) => boolean,
): ChoicePriceContext {
  const others: ChoicePriceRequest[] = [];
  const state: unknown[] = [];
  for (const item of items) {
    if (item.itemNo === itemNo) continue;
    const { materialCode, quantity, finishCodes, layerHeightMm } = item.options;
    state.push([item.itemNo, ready(item.itemNo)]);
    if (!materialCode || !quantity) continue;
    const request = {
      itemNo: item.itemNo,
      materialCode,
      quantity,
      finishCodes,
      layerHeightMm,
    };
    others.push(request);
    state.push(requestKey(request));
  }
  return { others, key: JSON.stringify(state) };
}

function requestKey(request: ChoicePriceRequest) {
  return [
    request.itemNo,
    request.materialCode,
    request.quantity,
    [...request.finishCodes].sort((a, b) => a.localeCompare(b)),
    request.layerHeightMm,
  ];
}

/** 같은 견적 · 같은 품목 · 같은 조건 · 같은 다른 품목이면 같은 합계다 */
export function choicePriceKey(quoteNo: string, call: ChoicePriceCall) {
  return JSON.stringify([quoteNo, requestKey(call.request), call.context.key]);
}

/** 그 조건으로 만들 때의 견적 합계. 그 품목 금액을 정하지 못하면 null */
export async function fetchChoicePrice(
  quoteNo: string,
  { request, context }: ChoicePriceCall,
): Promise<ChoicePrice | null> {
  const estimate = await estimateQuote(quoteNo, {
    items: [request, ...context.others],
  });
  const line = estimate.items.find((item) => item.itemNo === request.itemNo);
  if (!line?.price) return null;
  return {
    amount: estimate.summary.totalWithVat,
    partial: estimate.summary.partial,
  };
}

/** 재질 금액 아래 기준 한 줄. 아래 바 합계와 같은 말('예상 금액 합계' · '지금까지 예상 금액')로 같은 금액임을 알린다 */
export function choicePriceBasis(partial: boolean) {
  return partial
    ? '재질마다 지금까지 예상 금액 · 부가세 포함'
    : '재질마다 예상 금액 합계 · 부가세 포함';
}

/**
 * 되물음 선택지(재질)마다 그 조건으로 만들 때의 견적 합계를 미리보기(`estimate`)로 알아본다 (docs/screens.md 5장 47번).
 * 선택지마다 한 번씩 부르고, 받은 금액은 화면에 있는 동안 기억해 다시 부르지 않는다.
 * 계산하지 못하면(분석 중 · 오류 · 호출 한도) 금액 없이 선택지만 보인다. 화면을 떠나도 요청을 끊지 않는다(돌아오면 받은 금액을 쓴다)
 */
export function useChoicePrices(
  quoteNo: string,
  calls: readonly ChoicePriceCall[],
): ReadonlyMap<string, ChoicePrice | null> {
  const [prices, setPrices] = useState<ReadonlyMap<string, ChoicePrice | null>>(
    new Map(),
  );
  // 보낸 요청 (받기 전 포함). 요청 목록은 그릴 때마다 새로 만들어져 effect가 자주 돌지만, 같은 선택지는 두 번 부르지 않는다
  const asked = useRef(new Set<string>());

  useEffect(() => {
    for (const call of calls) {
      const key = choicePriceKey(quoteNo, call);
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      fetchChoicePrice(quoteNo, call)
        .catch(() => null)
        .then((price) => setPrices((prev) => new Map(prev).set(key, price)));
    }
  }, [quoteNo, calls]);

  return prices;
}
