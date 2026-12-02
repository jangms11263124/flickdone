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

/**
 * 받은 금액: 그 모델(품목) 하나를 그 조건으로 만들 때의 금액(부가세 포함, 미리보기 items[].itemTotalWithVat).
 * 미리보기는 안 보낸 품목도 저장된 조건으로 더해 summary가 견적 전체라, 서버가 그 품목만의 합계를 따로 준다.
 * 화면에서 부가세를 곱하지 않는다(서버는 100원 단위로 반올림한 뒤 부가세를 붙인다).
 * 견적 전체 합계는 파일이 여럿이면 이 모델 금액으로 읽혀 모델 금액으로 바꿨다 (2026-11-13 QA 87번, 전에는 S15P31D110-330 견적 합계).
 * 최소 주문 금액은 합계에 더하지 않아(서버 shortfallKrw로 따로 알림) 작은 모델도 그 모델 금액 그대로다
 */
export type ChoicePrice = { amount: number };

/**
 * 품목이 금액을 낼 수 있는지: 'ready' 분석이 끝나 계산할 수 있음 · 'waiting' 아직 분석 중(불러오는 중 포함) ·
 * 'off' 분석이 끝났지만 계산할 수 없음(분석 실패 · 운영자가 정함)
 */
export type ItemPriceState = 'ready' | 'waiting' | 'off';

function requestKey(request: ChoicePriceRequest) {
  return [
    request.itemNo,
    request.materialCode,
    request.quantity,
    [...request.finishCodes].sort((a, b) => a.localeCompare(b)),
    request.layerHeightMm,
  ];
}

/** 같은 견적 · 같은 품목 · 같은 조건이면 같은 금액이다 */
export function choicePriceKey(quoteNo: string, request: ChoicePriceRequest) {
  return JSON.stringify([quoteNo, requestKey(request)]);
}

/** 그 모델을 그 조건으로 만들 때의 금액. 그 품목 금액을 정하지 못하면 null */
export async function fetchChoicePrice(
  quoteNo: string,
  request: ChoicePriceRequest,
): Promise<ChoicePrice | null> {
  const estimate = await estimateQuote(quoteNo, { items: [request] });
  const line = estimate.items.find((item) => item.itemNo === request.itemNo);
  // 필드가 없는 서버(배포 순서상 FE가 먼저 나간 때)도 금액을 비울 뿐 NaN을 보이지 않게 숫자인지 본다
  if (!line?.price || typeof line.itemTotalWithVat !== 'number') return null;
  return { amount: line.itemTotalWithVat };
}

/** 재질 금액 아래 기준 한 줄 (화면 읽기 · AI 대화 선택지) */
export const CHOICE_PRICE_BASIS = '재질마다 이 모델 예상 금액 · 부가세 포함';

/**
 * 되물음 선택지(재질)마다 그 조건으로 만들 때의 모델 금액을 미리보기(`estimate`)로 알아본다 (docs/screens.md 5장 47번).
 * 선택지마다 한 번씩 부르고, 받은 금액은 화면에 있는 동안 기억해 다시 부르지 않는다.
 * 계산하지 못하면(분석 중 · 오류 · 호출 한도) 금액 없이 선택지만 보인다. 화면을 떠나도 요청을 끊지 않는다(돌아오면 받은 금액을 쓴다)
 */
export function useChoicePrices(
  quoteNo: string,
  calls: readonly ChoicePriceRequest[],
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
