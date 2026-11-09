'use client';

import { useCallback, useRef, useState } from 'react';
import { startDownload } from '@/lib/save-file';
import { fetchProductionFile } from '../api/production-file-api';
import {
  productionFileFailure,
  type ProductionFileFailure,
} from '../utils/production-file';

/**
 * 10 운영자 주문 상세의 품목별 출력용 파일 받기. 받는 동안(downloading)은 다시 받지 않고, 실패하면 까닭(failure)을 남긴다.
 * 서명 URL은 5분만 열려 있어 누를 때마다 새로 받아 바로 쓴다. 받자마자 이미 만료로 보이면(시계 차이 등) 한 번 더 받는다.
 * 실패 뒤 주문 상태가 서버와 달랐다면 onOutdated로 주문을 다시 받게 한다
 */
export function useProductionFile(
  orderNo: string,
  itemNo: string,
  onOutdated: () => void,
) {
  const [downloading, setDownloading] = useState(false);
  const [failure, setFailure] = useState<ProductionFileFailure | null>(null);
  // 버튼이 꺼지기 전에 두 번 눌러도 한 번만 받는다
  const running = useRef(false);

  const download = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setDownloading(true);
    setFailure(null);
    try {
      let file = await fetchProductionFile(orderNo, itemNo);
      if (Date.parse(file.expiresAt) <= Date.now()) {
        file = await fetchProductionFile(orderNo, itemNo);
      }
      startDownload(file.url);
    } catch (cause) {
      const next = productionFileFailure(cause);
      setFailure(next);
      if (next.outdated) onOutdated();
    } finally {
      running.current = false;
      setDownloading(false);
    }
  }, [orderNo, itemNo, onOutdated]);

  return { downloading, failure, download };
}
