'use client';

import { useEffect, useRef, useState } from 'react';
import { estimateQuote } from '../api/quotes-api';

/** 금액을 알아볼 선택지 하나: 그 품목을 이 조건으로 만들면 */
export type ChoicePriceRequest = {
  itemNo: number;
  materialCode: string;
  quantity: number;
  finishCodes: string[];
  layerHeightMm: number | null;
};

/** 같은 견적 · 같은 품목 · 같은 조건이면 같은 금액이다 */
export function choicePriceKey(quoteNo: string, request: ChoicePriceRequest) {
  return JSON.stringify([
    quoteNo,
    request.itemNo,
    request.materialCode,
    request.quantity,
    [...request.finishCodes].sort((a, b) => a.localeCompare(b)),
    request.layerHeightMm,
  ]);
}

/**
 * 되물음 선택지(재질)마다 그 조건으로 만들 때의 품목 금액(공급가)을 미리보기(`estimate`)로 알아본다 (docs/screens.md 5장 47번).
 * 선택지마다 한 번씩 부르고, 받은 금액은 화면에 있는 동안 기억해 다시 부르지 않는다.
 * 계산하지 못하면(분석 중 · 오류 · 호출 한도) 금액 없이 선택지만 보인다. 화면을 떠나도 요청을 끊지 않는다(돌아오면 받은 금액을 쓴다)
 */
export function useChoicePrices(
  quoteNo: string,
  requests: readonly ChoicePriceRequest[],
): ReadonlyMap<string, number | null> {
  const [prices, setPrices] = useState<ReadonlyMap<string, number | null>>(
    new Map(),
  );
  // 보낸 요청 (받기 전 포함). 요청 목록은 그릴 때마다 새로 만들어져 effect가 자주 돌지만, 같은 선택지는 두 번 부르지 않는다
  const asked = useRef(new Set<string>());

  useEffect(() => {
    for (const request of requests) {
      const key = choicePriceKey(quoteNo, request);
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      const { itemNo, ...options } = request;
      estimateQuote(quoteNo, { items: [{ itemNo, ...options }] })
        .then(
          (estimate) =>
            estimate.items.find((item) => item.itemNo === itemNo)?.price
              ?.lineTotal ?? null,
          () => null,
        )
        .then((price) => setPrices((prev) => new Map(prev).set(key, price)));
    }
  }, [quoteNo, requests]);

  return prices;
}
