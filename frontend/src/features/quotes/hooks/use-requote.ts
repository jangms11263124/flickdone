'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { isApiError } from '@/lib/api';
import type { QuoteSheet } from '../api/quote-sheet-api';
import { createQuote } from '../api/quotes-api';
import { createQuoteErrorMessage } from '../utils/create-quote-error-message';
import { requoteRequest } from '../utils/quote-review';

/**
 * 06-2 같은 파일로 다시 받기. 반려된 견적의 파일과 조건으로 새 DRAFT를 만들고 02 제작 조건으로 간다.
 * 그사이 재질을 더 쓰지 않거나 조합이 막혀 조건을 받지 않으면(400) 파일만 담아 다시 만든다. 조건은 02에서 고른다
 */
export function useRequote(quote: QuoteSheet) {
  const router = useRouter();
  const [requoting, startRequoting] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // 같은 틱에 두 번 눌려도 견적은 하나만 (버튼이 잠기기 전)
  const sending = useRef(false);
  // 만드는 동안 다른 화면으로 떠났으면 새 견적으로 끌고 가지 않는다(만든 견적은 만들던 견적에 남는다)
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const requote = () => {
    if (sending.current) return;
    sending.current = true;
    startRequoting(async () => {
      setError(null);
      try {
        const created = await createWithFallback(quote);
        // 옮겨 가는 동안에도 버튼을 잠가 둔다
        if (shown.current)
          router.push(`/quotes/${encodeURIComponent(created.quoteNo)}/edit`);
      } catch (failure) {
        setError(createQuoteErrorMessage(failure));
        sending.current = false;
      }
    });
  };

  return { requote, requoting, error };
}

async function createWithFallback(quote: QuoteSheet) {
  try {
    return await createQuote(requoteRequest(quote, true));
  } catch (error) {
    if (
      !isApiError(error, 'VALIDATION_FAILED') &&
      !isApiError(error, 'MATERIAL_FINISH_INCOMPATIBLE')
    ) {
      throw error;
    }
    return createQuote(requoteRequest(quote, false));
  }
}
