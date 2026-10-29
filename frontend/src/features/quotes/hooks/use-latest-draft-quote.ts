import { useEffect, useState } from 'react';
import { fetchQuotes } from '../api/quote-list-api';

export type LatestDraftQuote = {
  quoteNo: string;
  /** 품목 수 (뺀 품목 제외) */
  itemsCount: number;
};

type Loaded = { owner: string; key: string; quote: LatestDraftQuote | null };

/**
 * 가장 최근에 만든 DRAFT 견적과 그 품목 수 (GET /quotes?status=DRAFT&size=1). 고객 헤더의 "만들던 견적"에서 쓴다.
 * owner(로그인한 고객 id)가 없으면 부르지 않는다. refreshKey(주소)가 바뀌면 다시 부르고, 새 응답이 올 때까지 앞의 값은 보이지 않는다
 * (02에서 확정하고 05로 오면 앞의 값은 이미 DRAFT가 아닌 견적이다).
 * DRAFT가 없거나, 불러오기 전이거나, 실패하면 null (헤더에서 숨긴다)
 */
export function useLatestDraftQuote(
  owner: string | null,
  refreshKey: string,
): LatestDraftQuote | null {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // 주소 · 계정이 바뀌면 받은 값을 버린다. 같은 주소로 돌아왔을 때 예전 응답을 다시 보이지 않게
  // (05 → 02 → 확정 → 같은 05로 오면 예전 응답의 견적은 이미 확정됐다). 렌더 중에 앞 값과 비교해 맞춘다
  const [requested, setRequested] = useState({ owner, refreshKey });
  if (requested.owner !== owner || requested.refreshKey !== refreshKey) {
    setRequested({ owner, refreshKey });
    setLoaded(null);
  }

  useEffect(() => {
    if (!owner) return;
    const controller = new AbortController();
    fetchQuotes({ status: 'DRAFT', size: 1 }, controller.signal)
      .then((page) => {
        const latest = page.items[0];
        setLoaded({
          owner,
          key: refreshKey,
          quote: latest
            ? { quoteNo: latest.quoteNo, itemsCount: latest.itemsCount }
            : null,
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded(null);
      });
    return () => controller.abort();
  }, [owner, refreshKey]);

  // 취소가 늦어 앞 주소 · 계정의 응답이 들어와도 보여 주지 않는다
  return loaded?.owner === owner && loaded.key === refreshKey
    ? loaded.quote
    : null;
}
