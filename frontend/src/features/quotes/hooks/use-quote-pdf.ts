'use client';

import { useCallback, useRef, useState } from 'react';
import { saveFile } from '@/lib/save-file';
import { fetchQuotePdf, type QuoteSheet } from '../api/quote-sheet-api';
import { quotePdfError, type QuotePdfError } from '../utils/quote-pdf';

/**
 * 05 견적서 PDF 받기. 받는 동안(downloading)은 다시 받지 않고, 실패하면 까닭(error)을 남긴다.
 * 다시 누르면 안내를 지우고 처음부터 받는다
 */
export function useQuotePdf(quote: Pick<QuoteSheet, 'quoteNo' | 'revisionNo'>) {
  const { quoteNo, revisionNo } = quote;
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<QuotePdfError | null>(null);
  // 버튼이 꺼지기 전에 두 번 눌러도 한 번만 받는다
  const running = useRef(false);

  const download = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setDownloading(true);
    setError(null);
    try {
      const file = await fetchQuotePdf({ quoteNo, revisionNo });
      saveFile(file.blob, file.fileName);
    } catch (cause) {
      setError(quotePdfError(cause));
    } finally {
      running.current = false;
      setDownloading(false);
    }
  }, [quoteNo, revisionNo]);

  return { downloading, error, download };
}
