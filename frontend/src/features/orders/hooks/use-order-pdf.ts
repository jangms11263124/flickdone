'use client';

import { useCallback, useRef, useState } from 'react';
import { saveFile } from '@/lib/save-file';
import { fetchOrderPdf } from '../api/order-detail-api';
import { orderPdfError, type OrderPdfError } from '../utils/order-pdf';

/**
 * 07 주문서 PDF 받기. 받는 동안(downloading)은 다시 받지 않고, 실패하면 까닭(error)을 남긴다.
 * 다시 누르면 안내를 지우고 처음부터 받는다
 */
export function useOrderPdf(orderNo: string) {
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<OrderPdfError | null>(null);
  // 버튼이 꺼지기 전에 두 번 눌러도 한 번만 받는다
  const running = useRef(false);

  const download = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setDownloading(true);
    setError(null);
    try {
      const file = await fetchOrderPdf(orderNo);
      saveFile(file.blob, file.fileName);
    } catch (cause) {
      setError(orderPdfError(cause));
    } finally {
      running.current = false;
      setDownloading(false);
    }
  }, [orderNo]);

  return { downloading, error, download };
}
