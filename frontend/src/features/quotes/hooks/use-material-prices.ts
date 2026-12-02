'use client';

import { useEffect, useReducer, useRef, useState } from 'react';
import { ApiError } from '@/lib/api/api-error';
import type { Material } from '../api/catalog-api';
import type { DraftQuoteItem } from '../api/quotes-api';
import { patchForMaterial } from '../utils/item-options';
import {
  choicePriceKey,
  fetchChoicePrice,
  type ChoicePrice,
  type ChoicePriceRequest,
} from './use-choice-prices';

/** 조건을 바꾸다 멈추고 이만큼 지나야 재질 금액을 부른다 (합계 미리보기보다 늦게) */
export const MATERIAL_PRICE_DELAY_MS = 1000;
/** 호출 한도(429)에 닿으면 이만큼 재질 금액을 부르지 않는다. 서버 한도는 1분 단위다 */
export const MATERIAL_PRICE_COOLDOWN_MS = 60_000;
/** 금액을 받지 못하면(서버만 아직 분석 중 등) 이만큼 뒤 한 번 더 부른다 */
export const MATERIAL_PRICE_RETRY_MS = 3000;

/** 재질 한 줄의 금액(그 재질일 때 이 모델 금액, 부가세 포함): 받음 · 계산 중 · 없음(못 받음 · 한도 · 부를 수 없음) */
export type MaterialPrice =
  ({ kind: 'price' } & ChoicePrice) | { kind: 'loading' } | { kind: 'none' };

export const NO_PRICE: MaterialPrice = { kind: 'none' };
export const PRICE_LOADING: MaterialPrice = { kind: 'loading' };

/** 받은 재질 금액. 품목을 바꿔 줄이 다시 그려져도 같은 조건은 다시 부르지 않게 화면(견적)에 하나 둔다 */
export type MaterialPriceCache = Map<string, ChoicePrice>;

type Options = {
  quoteNo: string;
  item: DraftQuoteItem;
  materials: Material[];
  /** 부를 재질 (보이는 줄 중 합계 미리보기로 알 수 없는 것) */
  codes: readonly string[];
  /** 부를 수 있을 때만 (휴대폰 · 분석이 끝난 파일 · 합계 미리보기가 실패하지 않음) */
  enabled: boolean;
  cache?: MaterialPriceCache;
};

/** 세는 값을 하나 올린다 (상태 갱신 함수) */
const countUp = (count: number) => count + 1;

/** key를 뺀 새 집합 (상태 갱신 함수) */
const withoutKey = (key: string) => (prev: ReadonlySet<string>) => {
  const next = new Set(prev);
  next.delete(key);
  return next;
};

/**
 * 재질 줄 · 칩마다 그 재질로 이 모델을 만들 때의 금액(부가세 포함)을 미리보기(`estimate`)로 알아본다 (docs/screens.md 5장 60번, 2026-11-13 QA 87번).
 * 미리보기는 사람당 1분 60번까지라(합계 미리보기와 같이 씀) 아래처럼 아낀다.
 * - 조건을 바꾸다 멈추고 1초 뒤에, 보이는 줄만 부른다. 같은 조건(재질 · 수량 · 후처리 · 적층 두께)은 다시 부르지 않는다(cache)
 * - 파일이 하나면 고른 재질은 합계 미리보기의 합계(= 이 모델 금액)를 쓰므로 부르지 않는다(codes에서 뺌)
 * - 한도(429)에 닿으면 1분 동안 재질 금액을 부르지 않고 비워 둔다. 합계 미리보기가 한도를 쓰게 한다
 * - 금액을 받지 못하면(price=null · 그 밖의 실패) 그 줄을 비우고 3초 뒤 한 번만 다시 부른다
 * 재질을 바꾸면 못 쓰는 후처리 · 적층 두께를 빼는 규칙(patchForMaterial)대로 보낸다
 */
export function useMaterialPrices({
  quoteNo,
  item,
  materials,
  codes,
  enabled,
  cache,
}: Options): ReadonlyMap<string, MaterialPrice> {
  const [local] = useState<MaterialPriceCache>(() => new Map());
  const known = cache ?? local;
  // 받지 못한 조건 (다시 부르기 전까지 비워 둔다)
  const [missed, setMissed] = useState<ReadonlySet<string>>(new Set());
  // 받은 금액이 바뀌면 다시 그린다 (cache는 화면이 들고 있는 Map이라 바뀌어도 그리지 않는다)
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  // 1초 동안 그대로인 요청 묶음만 부른다
  const [settled, setSettled] = useState('');
  const [coolingUntil, setCoolingUntil] = useState(0);
  const [retryTick, setRetryTick] = useState(0);
  const asked = useRef(new Set<string>());
  const retried = useRef(new Set<string>());
  // 다시 부르기 타이머. 화면에서 사라지면 모두 끊어, 사라진 컴포넌트에서 상태를 바꾸지 않게 한다
  const retryTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const mounted = useRef(false);
  useEffect(() => {
    const timers = retryTimers.current;
    mounted.current = true;
    return () => {
      mounted.current = false;
      timers.forEach(clearTimeout);
      timers.clear();
    };
  }, []);

  const requests = new Map<string, ChoicePriceRequest>();
  const keyOf = new Map<string, string>();
  const quantity = item.options.quantity;
  if (enabled && quantity) {
    for (const code of codes) {
      const material = materials.find((m) => m.code === code);
      if (!material) continue;
      const options = {
        ...item.options,
        ...patchForMaterial(material, item.options),
      };
      const request: ChoicePriceRequest = {
        itemNo: item.itemNo,
        materialCode: code,
        quantity,
        finishCodes: options.finishCodes,
        layerHeightMm: options.layerHeightMm,
      };
      const key = choicePriceKey(quoteNo, request);
      requests.set(key, request);
      keyOf.set(code, key);
    }
  }
  const pendingKey = [...requests.keys()].join('\n');
  const latest = useRef(requests);
  useEffect(() => {
    latest.current = requests;
  });

  useEffect(() => {
    const timer = setTimeout(
      () => setSettled(pendingKey),
      MATERIAL_PRICE_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [pendingKey]);

  // 한도가 풀리면 다시 그려 남은 줄을 부른다
  useEffect(() => {
    if (coolingUntil === 0) return;
    const timer = setTimeout(
      () => setCoolingUntil(0),
      Math.max(0, coolingUntil - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [coolingUntil]);

  useEffect(() => {
    if (!settled || settled !== pendingKey || coolingUntil !== 0) return;
    const miss = (key: string) => {
      // 응답이 화면이 사라진 뒤에 오면 타이머를 새로 걸지 않는다
      if (!mounted.current) return;
      setMissed((prev) => new Set(prev).add(key));
      if (retried.current.has(key)) return;
      retried.current.add(key);
      const timer = setTimeout(() => {
        retryTimers.current.delete(timer);
        asked.current.delete(key);
        setMissed(withoutKey(key));
        setRetryTick(countUp);
      }, MATERIAL_PRICE_RETRY_MS);
      retryTimers.current.add(timer);
    };
    for (const [key, request] of latest.current) {
      if (known.has(key) || asked.current.has(key)) continue;
      asked.current.add(key);
      fetchChoicePrice(quoteNo, request).then(
        (price) => {
          if (price === null) {
            miss(key);
            return;
          }
          known.set(key, price);
          rerender();
        },
        (error: unknown) => {
          if (error instanceof ApiError && error.status === 429) {
            // 한도: 기록하지 않고 1분 뒤 다시 부른다
            asked.current.delete(key);
            setCoolingUntil(Date.now() + MATERIAL_PRICE_COOLDOWN_MS);
            return;
          }
          miss(key);
        },
      );
    }
  }, [settled, pendingKey, coolingUntil, retryTick, quoteNo, known]);

  const result = new Map<string, MaterialPrice>();
  for (const [code, key] of keyOf) {
    const price = known.get(key);
    if (price !== undefined) result.set(code, { kind: 'price', ...price });
    else if (missed.has(key) || coolingUntil !== 0) result.set(code, NO_PRICE);
    else result.set(code, PRICE_LOADING);
  }
  return result;
}
