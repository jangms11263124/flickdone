'use client';

import { useCallback, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { isApiError } from '@/lib/api';
import { interpretQuote, type InterpretResult } from '../api/quotes-api';
import { interpretErrorMessage, type AppliedChange } from '../utils/interpret';

/**
 * 제작 조건 화면(02)의 AI 해석 · 되물음 (F1-03 · F1-05, docs/api.md 5장 interpret).
 * - 해석은 한 번에 하나만 보낸다. 부를 때마다 서버 회차가 올라가므로 화면이 알아서 다시 부르지 않는다
 *   (새로고침 때 회차 · 질문 복원은 견적 조회 응답에 붙으면(S15P31D110-161) 그 값으로 한다)
 * - 보낸 요청은 화면을 떠나도 끊지 않는다. 서버는 이미 회차를 셌고, 화면 상태가 남아 있으면(뒤로 가기) 결과를 그대로 보여 준다
 * - 제안은 저장하지 않고 들고만 있다. 적용은 화면이 품목 옵션 수정으로 한다
 * - 서버는 해석하면서 운영자 확인 여부(needsReview)를 저장하므로, 결과를 받으면 onResult로 화면의 견적 값에 맞추게 한다
 * - 해석하는 동안 화면은 조건 · 파일을 잠근다. 그사이 견적이 바뀌면 서버가 결과를 버리고(stale) 회차만 쓴다
 * - edited: 지금 보이는 결과를 받은 뒤 고객이 고친 칸. 이 칸의 제안은 보여 주지 않는다.
 *   새 결과를 받으면 비우고, 요청이 실패하면 보이던 결과의 기록을 그대로 둔다
 */
export function useQuoteInterpret(
  quoteNo: string,
  onResult?: (result: InterpretResult) => void,
) {
  const router = useRouter();
  const [result, setResult] = useState<InterpretResult | null>(null);
  const [interpreting, setInterpreting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [edited, setEdited] = useState<ReadonlySet<string>>(new Set());
  // 지금 결과에서 마지막으로 바꾼 것 ("재질 · 수량을 바꿨어요" · 되돌리기)
  const [applied, setApplied] = useState<AppliedChange | null>(null);
  // 되물음 키 → 고른 선택지 이름
  const [chosen, setChosen] = useState<ReadonlyMap<string, string>>(new Map());
  const inFlight = useRef(false);

  /**
   * 해석을 요청한다. 받은 결과를 돌려주고, 실패하거나 보내는 중이면 null (409 INTERPRET_IN_PROGRESS를 미리 막음).
   * 결과에 제안이 없을 수도 있다(stale · manualInputRequired)
   */
  const request = useCallback(
    async (text: string): Promise<InterpretResult | null> => {
      if (inFlight.current) return null;
      inFlight.current = true;
      setInterpreting(true);
      setError(null);
      try {
        const next = await interpretQuote(quoteNo, text);
        setResult(next);
        setEdited(new Set());
        setApplied(null);
        setChosen(new Map());
        onResult?.(next);
        return next;
      } catch (err) {
        if (isApiError(err, 'QUOTE_NOT_EDITABLE')) {
          router.replace(`/quotes/${encodeURIComponent(quoteNo)}`);
        }
        setError(interpretErrorMessage(err));
        return null;
      } finally {
        inFlight.current = false;
        setInterpreting(false);
      }
    },
    [onResult, quoteNo, router],
  );

  /** 고객이 칸을 고쳤다 (제안대로 바꾸기 · 되돌리기는 고친 칸이 아니다) */
  const markEdited = useCallback((keys: string[]) => {
    if (keys.length === 0) return;
    setEdited((prev) => new Set([...prev, ...keys]));
  }, []);

  /** 제안대로 바꿨다. 되돌리면 null로 비운다 */
  const markApplied = useCallback(
    (change: AppliedChange | null) => setApplied(change),
    [],
  );

  const choose = useCallback((askKey: string, label: string) => {
    setChosen((prev) => new Map(prev).set(askKey, label));
  }, []);

  return {
    result,
    interpreting,
    error,
    edited,
    applied,
    chosen,
    request,
    markEdited,
    markApplied,
    choose,
  };
}

export type QuoteInterpret = ReturnType<typeof useQuoteInterpret>;
